// MCP front door. An agent connects to this gateway as an ordinary MCP
// server. The gateway owns the rail, and the rail's connector holds the only
// credential for the downstream system, so the agent cannot reach the
// downstream except through these tools.
//
// A tool marked read-only passes through to its handler. Every other tool is
// gated: the call becomes an ActionProposal v0.3 for a registered action
// class, and runs only after a signed authorization, reserved recourse and a
// single-use permit. The outcome is verified, a breached postcondition runs
// the reserved remedy, and the call returns the settlement outcome and the
// receipt digest. MCP tool annotations are hints in the MCP specification;
// here a missing read-only hint means the tool is gated.
//
// The gateway serves both MCP eras. A request that names its protocol version
// in _meta is answered statelessly as revision 2026-07-28 defines; a client
// that opens with initialize gets a handshake revision.

import { digest } from "./canonical.js";
import { isSignedAuthorizationDecision } from "./authorization.js";
import { isExpired } from "./clock.js";
import { RailError } from "./errors.js";
import { completeAction, finishAction } from "./run-action.js";
import { VERSION } from "./version.js";

/** Stateless revisions: the version travels in every request's _meta. */
export const MCP_MODERN_VERSIONS = Object.freeze(["2026-07-28"]);
/** Revisions that open with the initialize handshake, newest first. */
export const MCP_HANDSHAKE_VERSIONS = Object.freeze(["2025-11-25", "2025-06-18"]);
export const MCP_PROTOCOL_VERSIONS = Object.freeze([...MCP_MODERN_VERSIONS, ...MCP_HANDSHAKE_VERSIONS]);
export const MCP_META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
export const MCP_META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
export const MCP_META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";
export const MCP_META_AUTHORIZATION = "consequence-rail/authorization";
export const MCP_META_IDEMPOTENCY_KEY = "consequence-rail/idempotency_key";

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const TOOL_FIELDS = new Set(["name", "title", "description", "inputSchema", "annotations", "call", "gate"]);
const GATE_FIELDS = new Set(["action_type", "buildProposal", "buildReservation"]);
const MAX_PENDING = 1_000;
// No later call can change an action in one of these states.
const FINISHED_STATES = new Set(["CLOSED", "FAILED", "DENIED", "REVOKED", "EXPIRED"]);
const MAX_REMEMBERED_RUNS = 1_000;
const SERVER_INFO = Object.freeze({ name: "consequence-rail-mcp-gateway", version: VERSION });
// The tool list is fixed for the life of a gateway, so a client may cache it.
// "private" keeps a shared proxy from serving one operator's catalog to others.
const CACHE_HINT = Object.freeze({ ttlMs: 300_000, cacheScope: "private" });

const JSON_RPC = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  HEADER_MISMATCH: -32020,
  UNSUPPORTED_PROTOCOL_VERSION: -32022,
});

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype;
}

function rpcError(code, message, data) {
  return Object.assign(new Error(message), { jsonRpcCode: code, jsonRpcData: data });
}

/** True when a message follows a stateless revision rather than the handshake. */
export function isModernMcpRequest(message) {
  const meta = message?.params?._meta;
  return message?.method === "server/discover" ||
    (isPlainObject(meta) && Object.hasOwn(meta, MCP_META_PROTOCOL_VERSION));
}

function assertModernMeta(params) {
  const meta = isPlainObject(params._meta) ? params._meta : {};
  const requested = meta[MCP_META_PROTOCOL_VERSION];
  if (typeof requested !== "string") {
    throw rpcError(JSON_RPC.INVALID_PARAMS, `_meta["${MCP_META_PROTOCOL_VERSION}"] is required.`);
  }
  if (!MCP_MODERN_VERSIONS.includes(requested)) {
    throw rpcError(JSON_RPC.UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", {
      supported: [...MCP_PROTOCOL_VERSIONS],
      requested,
    });
  }
  if (!isPlainObject(meta[MCP_META_CLIENT_CAPABILITIES])) {
    throw rpcError(JSON_RPC.INVALID_PARAMS, `_meta["${MCP_META_CLIENT_CAPABILITIES}"] is required.`);
  }
}

function configError(message) {
  return new RailError("CONFIG_INVALID", message);
}

function checkTool(tool, rail) {
  if (!isPlainObject(tool)) throw configError("Each MCP tool must be an object.");
  for (const key of Object.keys(tool)) {
    if (!TOOL_FIELDS.has(key)) throw configError(`MCP tool field ${key} is not supported.`);
  }
  if (typeof tool.name !== "string" || !TOOL_NAME.test(tool.name)) {
    throw configError("MCP tool name must be 1 to 64 letters, digits, dot, dash or underscore.");
  }
  if (!isPlainObject(tool.inputSchema) || tool.inputSchema.type !== "object") {
    throw configError(`MCP tool ${tool.name} needs an object inputSchema.`);
  }
  const readOnly = tool.annotations?.readOnlyHint === true;
  if (readOnly) {
    if (typeof tool.call !== "function" || tool.gate !== undefined) {
      throw configError(`Read-only MCP tool ${tool.name} needs call and no gate.`);
    }
    return { ...tool, readOnly };
  }
  // Without readOnlyHint the MCP default is a destructive tool, so the
  // gateway requires a gate and refuses a direct handler.
  if (tool.call !== undefined || !isPlainObject(tool.gate)) {
    throw configError(`MCP tool ${tool.name} is not read-only, so it needs a gate and no call.`);
  }
  for (const key of Object.keys(tool.gate)) {
    if (!GATE_FIELDS.has(key)) throw configError(`MCP gate field ${key} is not supported.`);
  }
  if (
    typeof tool.gate.buildProposal !== "function" ||
    typeof tool.gate.buildReservation !== "function" ||
    rail.actionClasses.get(tool.gate.action_type) === null
  ) {
    throw configError(`MCP tool ${tool.name} must gate a registered action class with proposal and reservation builders.`);
  }
  return { ...tool, readOnly };
}

function textResult(text, structuredContent, isError) {
  return { content: [{ type: "text", text }], structuredContent, isError };
}

function railFailure(error, extra = {}) {
  const code = error instanceof RailError ? error.code : "GATEWAY_FAILED";
  const message = error instanceof RailError ? error.message : "The gated call failed.";
  return textResult(`Refused: ${code}. ${message}`, { status: "refused", code, ...extra }, true);
}

export class McpGateway {
  /**
   * @param {object} options
   * @param {import("./rail-class.js").ConsequenceRail} options.rail The rail.
   *   Its connector is the only holder of the downstream credential.
   * @param {object[]} options.tools Read-only tools with call(args), and gated
   *   tools with gate { action_type, buildProposal, buildReservation }.
   * @param {Function} [options.authorizer] Operator policy hook: receives
   *   { tool, proposal, action_digest } and returns an authorization decision
   *   or null. Without it, the caller must attach a signed decision.
   * @param {object} [options.executeOptions] Passed to rail.execute (tests).
   */
  constructor({ rail, tools, authorizer = null, executeOptions = {} } = {}) {
    if (!rail || typeof rail.propose !== "function" || !rail.actionClasses) {
      throw configError("McpGateway needs a ConsequenceRail.");
    }
    if (!Array.isArray(tools) || tools.length === 0) throw configError("McpGateway needs at least one tool.");
    if (authorizer !== null && typeof authorizer !== "function") {
      throw configError("McpGateway authorizer must be a function.");
    }
    this.rail = rail;
    this.authorizer = authorizer;
    this.executeOptions = { ...executeOptions };
    this.tools = new Map();
    for (const tool of tools) {
      const checked = checkTool(tool, rail);
      if (this.tools.has(checked.name)) throw configError(`MCP tool ${checked.name} is listed twice.`);
      this.tools.set(checked.name, checked);
    }
    this.pending = new Map();
    // Calls that reached the connector, by call key, so a client that lost a
    // response and repeats the call gets the recorded result.
    this.runs = new Map();
    this.initialized = false;
  }

  /** The tools a client is allowed to see, with gated ones marked. */
  listTools() {
    return [...this.tools.values()].map((tool) => ({
      name: tool.name,
      ...(tool.title ? { title: tool.title } : {}),
      description: tool.description ?? "",
      inputSchema: tool.inputSchema,
      annotations: tool.readOnly
        ? { ...tool.annotations, readOnlyHint: true, destructiveHint: false }
        : { ...tool.annotations, readOnlyHint: false, destructiveHint: true },
      ...(tool.readOnly ? {} : { _meta: { "consequence-rail/action_type": tool.gate.action_type } }),
    }));
  }

  /** True when the named tool goes through the rail. */
  isGated(name) {
    const tool = this.tools.get(name);
    return tool !== undefined && !tool.readOnly;
  }

  /**
   * Handle one JSON-RPC message. Returns the response object, or null for a
   * notification.
   */
  async handleMessage(message) {
    if (!isPlainObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return this.error(message?.id ?? null, JSON_RPC.INVALID_REQUEST, "Invalid JSON-RPC request.");
    }
    const isNotification = !Object.hasOwn(message, "id");
    if (!isNotification && typeof message.id !== "string" && !Number.isSafeInteger(message.id)) {
      return this.error(null, JSON_RPC.INVALID_REQUEST, "JSON-RPC id must be a string or integer.");
    }
    if (isNotification) {
      if (message.method === "notifications/initialized") this.initialized = true;
      return null;
    }
    const params = message.params ?? {};
    if (!isPlainObject(params)) return this.error(message.id, JSON_RPC.INVALID_PARAMS, "params must be an object.");
    const modern = isModernMcpRequest(message);
    try {
      if (modern) {
        assertModernMeta(params);
        return this.result(message.id, {
          resultType: "complete",
          ...await this.dispatchModern(message.method, params),
          _meta: { [MCP_META_SERVER_INFO]: { ...SERVER_INFO } },
        });
      }
      return this.result(message.id, await this.dispatchHandshake(message.method, params));
    } catch (error) {
      if (error?.jsonRpcCode) return this.error(message.id, error.jsonRpcCode, error.message, error.jsonRpcData);
      return this.error(message.id, JSON_RPC.INTERNAL_ERROR, "Internal gateway error.");
    }
  }

  async dispatchModern(method, params) {
    switch (method) {
      case "server/discover":
        return {
          supportedVersions: [...MCP_PROTOCOL_VERSIONS],
          capabilities: { tools: {} },
          instructions: this.instructions(),
          ...CACHE_HINT,
        };
      case "tools/list":
        return { tools: this.listTools(), ...CACHE_HINT };
      case "tools/call":
        return this.callTool(params);
      default:
        throw rpcError(JSON_RPC.METHOD_NOT_FOUND, `Method ${method} is not supported.`);
    }
  }

  async dispatchHandshake(method, params) {
    switch (method) {
      case "initialize":
        return this.initialize(params);
      case "ping":
        return {};
      case "tools/list":
        return { tools: this.listTools() };
      case "tools/call":
        return this.callTool(params);
      default:
        throw rpcError(JSON_RPC.METHOD_NOT_FOUND, `Method ${method} is not supported.`);
    }
  }

  instructions() {
    return "Read-only tools run directly. Every other tool is gated by Consequence Rail: the first call returns " +
      "authorization_required with an action_digest unless the operator's policy decides it. Attach a " +
      `decision signed by a trusted authorizer under _meta["${MCP_META_AUTHORIZATION}"] and call again with ` +
      "the same arguments. A gated call returns the settlement outcome and receipt digest. Repeating a " +
      `finished call returns its recorded result; to run it again, set _meta["${MCP_META_IDEMPOTENCY_KEY}"] ` +
      "to a new value.";
  }

  initialize(params) {
    const requested = params.protocolVersion;
    return {
      // A stateless revision has no handshake, so initialize never selects one.
      protocolVersion: MCP_HANDSHAKE_VERSIONS.includes(requested) ? requested : MCP_HANDSHAKE_VERSIONS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { ...SERVER_INFO },
      instructions: this.instructions(),
    };
  }

  async callTool(params) {
    const tool = typeof params.name === "string" ? this.tools.get(params.name) : undefined;
    if (!tool) throw rpcError(JSON_RPC.INVALID_PARAMS, `Unknown tool: ${params.name}`);
    const args = params.arguments ?? {};
    if (!isPlainObject(args)) {
      throw rpcError(JSON_RPC.INVALID_PARAMS, "Tool arguments must be an object.");
    }
    const meta = isPlainObject(params._meta) ? params._meta : {};
    if (tool.readOnly) {
      try {
        const output = await tool.call(structuredClone(args));
        // Handshake revisions allow only an object here, so any other output
        // travels as text alone.
        return isPlainObject(output)
          ? textResult(JSON.stringify(output), output, false)
          : { content: [{ type: "text", text: JSON.stringify(output) ?? "null" }], isError: false };
      } catch (error) {
        return railFailure(error);
      }
    }
    return this.callGated(tool, args, meta);
  }

  async callGated(tool, args, meta) {
    const rail = this.rail;
    const supplied = meta[MCP_META_IDEMPOTENCY_KEY];
    if (supplied !== undefined && (typeof supplied !== "string" || supplied.length === 0 || supplied.length > 200)) {
      return railFailure(new RailError("SCHEMA_INVALID", "The idempotency key must be a string of 1 to 200 characters."));
    }
    // The same tool, arguments and key resume one pending action, so the
    // agent can come back with a signed decision for the digest it was shown.
    const callKey = digest({ tool: tool.name, arguments: args, idempotency_key: supplied ?? null });
    const finished = this.runs.get(callKey);
    if (finished) return this.replay(finished);
    let pending = this.pending.get(callKey);
    if (pending && isExpired(pending.proposal.expires_at, rail.clock.now())) {
      // A decision for an expired action could never execute. Propose afresh
      // instead of asking an authorizer to sign a dead digest.
      this.dropPending(callKey, pending);
      pending = undefined;
    }
    if (!pending) {
      // Finished actions count against the rail's capacity as well, so the rail
      // can fill up while this map still has room.
      if (this.pending.size >= MAX_PENDING || rail.actions.size >= rail.maxActions) this.dropExpiredPending();
      if (this.pending.size >= MAX_PENDING) {
        return railFailure(new RailError("ACTION_CAPACITY_REACHED", "Too many gated calls await authorization."));
      }
      let proposal;
      let proposed;
      try {
        proposal = tool.gate.buildProposal(structuredClone(args), {
          clock: rail.clock,
          idempotencyKey: supplied ?? `mcp:${tool.name}:${callKey.slice(0, 22)}`,
        });
        if (proposal?.action_type !== tool.gate.action_type) {
          throw new RailError("CONFIG_INVALID", "The gate built a proposal for a different action type.");
        }
        proposed = rail.propose(proposal);
      } catch (error) {
        return railFailure(error);
      }
      pending = { action_id: proposed.action_id, action_digest: proposed.action_digest, proposal };
      this.pending.set(callKey, pending);
    }
    const reference = { action_id: pending.action_id, action_digest: pending.action_digest };

    const attached = meta[MCP_META_AUTHORIZATION];
    let decision = null;
    if (attached !== undefined) {
      // The caller is the agent. An unsigned claim from it would be
      // self-approval, so the front door takes only a signed decision.
      if (!isSignedAuthorizationDecision(attached)) {
        return railFailure(
          new RailError("AUTHORIZATION_SIGNATURE_REQUIRED", "The gateway accepts only a signed AuthorizationDecision from the caller."),
          reference,
        );
      }
      decision = attached;
    } else if (this.authorizer) {
      try {
        decision = await this.authorizer({
          tool: tool.name,
          proposal: structuredClone(pending.proposal),
          action_digest: pending.action_digest,
        });
      } catch (error) {
        return railFailure(error, reference);
      }
    }
    // The authorizer hook is awaited. The same call may have started meanwhile.
    const started = this.runs.get(callKey);
    if (started) return this.replay(started);
    if (decision === null || decision === undefined) {
      return textResult(
        `Authorization required for ${tool.gate.action_type}. Have a trusted authorizer sign action_digest ` +
          `${pending.action_digest}, then call ${tool.name} again with the same arguments and the decision.`,
        { status: "authorization_required", ...reference, action_type: tool.gate.action_type, expires_at: pending.proposal.expires_at },
        true,
      );
    }

    try {
      const authorized = rail.authorize(pending.action_id, decision);
      this.pending.delete(callKey);
      if (authorized.state === "DENIED") {
        return textResult("The authorizer denied this action. Nothing was executed.", { status: "denied", ...reference }, true);
      }
    } catch (error) {
      // A refused decision leaves the action PROPOSED, so a correct decision
      // can still be attached on the next call.
      return railFailure(error, reference);
    }
    const run = { action_id: pending.action_id, result: this.runPermitted(tool, pending, reference) };
    if (this.runs.size >= MAX_REMEMBERED_RUNS) this.forgetOldestFinishedRun();
    this.runs.set(callKey, run);
    const result = await run.result;
    // Refused before the connector was called: nothing happened and the
    // connector has not seen the idempotency key, so the call may be repeated.
    if (rail.inspect(pending.action_id).permit_uses === 0) this.runs.delete(callKey);
    return result;
  }

  /** An open action is never forgotten: a repeat is the only way to finish it. */
  forgetOldestFinishedRun() {
    for (const [callKey, { action_id: id }] of this.runs) {
      if (FINISHED_STATES.has(this.rail.inspect(id).state)) {
        this.runs.delete(callKey);
        return;
      }
    }
  }

  dropPending(callKey, pending) {
    this.pending.delete(callKey);
    this.rail.discardExpiredProposal(pending.action_id);
  }

  dropExpiredPending() {
    const now = this.rail.clock.now();
    for (const [key, pending] of this.pending) {
      if (isExpired(pending.proposal.expires_at, now)) this.dropPending(key, pending);
    }
  }

  /**
   * The recorded result of a call that already ran. Nothing executes again.
   * If the first run left the action open, try once more to finish it before
   * answering: ask the target what happened, or run the remedy that is due.
   */
  async replay(run) {
    const recorded = run.result;
    let result = await recorded;
    const { action_id: id, action_digest: actionDigest, state } = result.structuredContent;
    if (!FINISHED_STATES.has(state)) {
      // Repeats that arrive together share one attempt.
      if (run.result === recorded) {
        run.result = finishAction(this.rail, id).then(
          (view) => this.outcomeResult(view, { action_id: id, action_digest: actionDigest }),
          (error) => this.openResult(error, { action_id: id, action_digest: actionDigest }),
        );
      }
      result = await run.result;
    }
    // While the action is open, a new key could repeat an effect that exists.
    const again = FINISHED_STATES.has(result.structuredContent.state)
      ? ` To run it again on purpose, send a new _meta["${MCP_META_IDEMPOTENCY_KEY}"].`
      : "";
    return textResult(
      `This call already ran, so nothing ran again. ${result.content[0].text}${again}`,
      { ...result.structuredContent, replayed: true },
      result.isError,
    );
  }

  async runPermitted(tool, pending, reference) {
    const rail = this.rail;
    const id = pending.action_id;
    try {
      const view = await completeAction(rail, id, {
        reservation: tool.gate.buildReservation,
        executeOptions: this.executeOptions,
      });
      return this.outcomeResult(view, reference);
    } catch (error) {
      const { state, permit_uses: uses } = rail.inspect(id);
      if (uses > 0 && !FINISHED_STATES.has(state)) return this.openResult(error, reference);
      return railFailure(error, { ...reference, state });
    }
  }

  /** The connector was called, and then something failed before the action could close. */
  openResult(error, reference) {
    const { state, outcome, event_chain_head: head } = this.rail.inspect(reference.action_id);
    // The rail records an unknown recourse status for good, so no receipt can follow.
    const next = error?.code === "RECEIPT_UNSUPPORTED"
      ? "The connector cannot say what became of the reserved remedy, so there is no receipt. A person must review it. Do not run it again."
      : "Repeat this same call to finish it; it will not run twice.";
    return textResult(
      `The action reached the connector and is still open in state ${state}. ${next}`,
      {
        status: "open",
        ...reference,
        state,
        outcome,
        code: error instanceof RailError ? error.code : "GATEWAY_FAILED",
        event_chain_head: head,
      },
      true,
    );
  }

  outcomeResult(view, reference) {
    const structured = {
      status: view.outcome ? "closed" : "open",
      ...reference,
      state: view.state,
      outcome: view.outcome,
      receipt_digest: view.receipt_digest,
      ...(view.simulation_digest ? { simulation_digest: view.simulation_digest } : {}),
      event_chain_head: view.event_chain_head,
    };
    const text = view.outcome === "settled"
      ? `Done: the postcondition held. Outcome settled, receipt ${view.receipt_digest}.`
      : view.outcome
        ? `The action closed as ${view.outcome}. Receipt ${view.receipt_digest}.`
        : view.state === "FAILED"
          ? "The connector confirmed that nothing took effect."
          : view.state === "UNKNOWN" || view.state === "REMEDY_UNKNOWN"
            ? "The connector did not confirm what happened. Repeat this same call to check again; it will not run twice."
            : `The action ended in state ${view.state} with no settlement.`;
    return textResult(text, structured, view.outcome !== "settled");
  }

  result(id, result) {
    return { jsonrpc: "2.0", id, result };
  }

  error(id, code, message, data) {
    return { jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } };
  }
}

export { JSON_RPC };
