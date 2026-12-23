// The connector kit. A ConsequenceRail connector signs commitments, tracks
// reservations, binds idempotency keys, leases permits and shapes evidence.
// That part is the same for every tool, so defineConnector does it, and an
// integration supplies only what is specific to its target: how to perform
// the effect, find it again, observe it and remedy it.

import { defineActionClass } from "./action-classes.js";
import { deepClone, digest } from "./canonical.js";
import { addMilliseconds, isExpired, SystemClock } from "./clock.js";
import { RailError, UnknownExecutionError, UnknownRemedyError } from "./errors.js";
import { evaluatePostcondition } from "./postconditions.js";
import { normalizeSigner, signArtifact } from "./signing.js";

const DEFINITION_FIELDS = new Set([
  "name",
  "resource_type",
  "action",
  "remedy_capability",
  "remedy_limit",
  "postcondition",
  "unwind_postcondition",
  "perform",
  "find",
  "observe",
  "remedy",
  "predict",
]);
const REQUIRED_FUNCTIONS = ["postcondition", "perform", "find", "observe", "remedy"];
const OPTIONAL_FUNCTIONS = ["unwind_postcondition", "predict"];
const NAME = /^[a-z][a-z0-9-]{0,63}$/;
const RESOURCE_TYPE = /^[a-z][a-z0-9_-]{0,63}$/;
const FIND_RESULTS = new Set(["present", "absent", "unknown"]);
/** Faults that the kit can inject itself, for checkConnector. */
export const KIT_FAULTS = Object.freeze([
  "none",
  "duplicate",
  "lost-response-before-commit",
  "lost-response-after-commit",
  "remedy-lost-response-after-commit",
]);

/**
 * Throw this from perform or remedy when the target refused before anything
 * changed. Any other error is treated as an unknown result, because a
 * timeout or a crash does not show that nothing happened.
 */
export class NoEffectError extends Error {
  constructor(message) {
    super(message);
    this.name = "NoEffectError";
  }
}

function invalid(message) {
  return new RailError("CONNECTOR_DEFINITION_INVALID", message);
}

function checkDefinition(definition) {
  if (definition === null || typeof definition !== "object") throw invalid("A connector definition must be an object.");
  for (const key of Object.keys(definition)) {
    if (!DEFINITION_FIELDS.has(key)) throw invalid(`Connector definition has an unsupported field ${key}.`);
  }
  if (typeof definition.name !== "string" || !NAME.test(definition.name)) {
    throw invalid("name must be 1 to 64 lower-case letters, digits or hyphens.");
  }
  if (typeof definition.resource_type !== "string" || !RESOURCE_TYPE.test(definition.resource_type)) {
    throw invalid("resource_type must be 1 to 64 lower-case letters, digits, hyphens or underscores.");
  }
  if (typeof definition.remedy_capability !== "string" || !NAME.test(definition.remedy_capability)) {
    throw invalid("remedy_capability must name the remedy, for example remove-extra-lines.");
  }
  for (const name of REQUIRED_FUNCTIONS) {
    if (typeof definition[name] !== "function") throw invalid(`${name} must be a function.`);
  }
  for (const name of OPTIONAL_FUNCTIONS) {
    if (definition[name] !== undefined && typeof definition[name] !== "function") {
      throw invalid(`${name} must be a function when present.`);
    }
  }
  if (Object.hasOwn(definition.action?.parameters ?? {}, "resource_id")) {
    throw invalid("An action parameter cannot be named resource_id. That name carries the target of every call.");
  }
  const covers = definition.action?.recourse?.covers_parameter;
  if (definition.remedy_limit === undefined ? covers === null || covers === undefined : !Number.isSafeInteger(definition.remedy_limit) || definition.remedy_limit < 1) {
    throw invalid("remedy_limit must be a positive integer. It may be left out only when the action class covers a parameter.");
  }
}

/** What the target functions receive for one action. */
function contextFor(proposal, key, extra = {}) {
  return Object.freeze({
    resource_id: proposal.target.resource_id,
    parameters: deepClone(proposal.parameters),
    key,
    ...extra,
  });
}

class KitConnector {
  constructor(definition, { signer, clock, exclusiveCustody, syntheticFaults }) {
    this.definition = definition;
    this.name = definition.name;
    this.actionClass = defineActionClass(definition.action);
    // An escalate reservation never runs a remedy, and the kit always has one.
    this.remedyKind = this.actionClass.recourse.kinds.find((kind) => kind !== "escalate");
    if (!this.remedyKind) throw invalid("recourse.kinds must include reverse or compensate, because the definition has a remedy.");
    this.signer = signer;
    this.clock = clock;
    this.exclusiveCustody = exclusiveCustody;
    this.syntheticFaults = syntheticFaults;
    this.reservations = new Map();
    this.permits = new Set();
    // Both maps hold { action_digest, result } by idempotency key; an
    // execution also keeps its context, so status can look at the target.
    this.executions = new Map();
    this.remedies = new Map();
    this.performCalls = 0;
    // A rail refuses simulation unless the connector has this method, so it
    // exists only when the definition can predict.
    if (definition.predict) this.simulate = this.predictOutcome;
  }

  capabilities() {
    return {
      connector: this.name,
      exclusive_credential_custody: this.exclusiveCustody,
      actions: [this.actionClass.action_type],
      remedies: [this.definition.remedy_capability],
      connector_signing_key_id: this.signer.kid,
    };
  }

  trustedKeys() {
    return new Map([[this.signer.kid, this.signer.publicKey]]);
  }

  // ---- Building artifacts ----

  /**
   * Build the ActionProposal for one call. idempotency_key identifies the
   * intent: reuse it when you repeat a request, change it to act again.
   */
  proposal({
    resource_id: resourceId,
    parameters,
    subject,
    idempotency_key: idempotencyKey,
    ttl_seconds: ttlSeconds = 120,
    evidence_max_age_seconds: maxAgeSeconds = 60,
    assurance_mode: assuranceMode = this.exclusiveCustody ? "enforced" : "cooperative",
    plan,
  }) {
    const requestedAt = this.clock.now();
    const { action_type: actionType, evidence_bindings: bindings, recourse } = this.actionClass;
    if (plan && !this.definition.unwind_postcondition) {
      throw new RailError("CONNECTOR_DEFINITION_INVALID", "A plan step needs unwind_postcondition in the connector definition.");
    }
    return {
      schema_version: "consequence-rail/action-proposal/v0.3",
      action_type: actionType,
      subject,
      target: { connector: this.name, resource_type: this.definition.resource_type, resource_id: resourceId },
      parameters,
      idempotency_key: idempotencyKey,
      requested_at: requestedAt,
      expires_at: addMilliseconds(requestedAt, ttlSeconds * 1_000),
      assurance_mode: assuranceMode,
      postcondition: this.clauses(this.definition.postcondition, parameters),
      evidence_plan: {
        source: this.name,
        max_age_seconds: maxAgeSeconds,
        parameter_bindings: deepClone(bindings),
      },
      recourse_scope: { field: recourse.scope_field, covers_parameter: recourse.covers_parameter },
      ...(plan
        ? { plan: { ...plan, unwind_postcondition: this.clauses(this.definition.unwind_postcondition, parameters) } }
        : {}),
    };
  }

  /** Turn { fact: value } into an all-of equality postcondition. */
  clauses(build, parameters) {
    const facts = build(deepClone(parameters));
    return { op: "all", clauses: Object.entries(facts).map(([path, value]) => ({ path, op: "eq", value })) };
  }

  /** Build the recourse reservation request for one proposal. */
  reservation(proposal, actionDigest, { remedy_window_seconds: windowSeconds = 300 } = {}) {
    const { scope_field: scopeField, covers_parameter: covers } = this.actionClass.recourse;
    return {
      action_digest: actionDigest,
      kind: this.remedyKind,
      connector: this.name,
      capability: this.definition.remedy_capability,
      capability_reference: `${this.name}:${this.definition.remedy_capability}`,
      expires_at: addMilliseconds(proposal.expires_at, windowSeconds * 1_000),
      remedy_window_seconds: windowSeconds,
      max_attempts: 1,
      // The author's limit wins. If the covered parameter is larger, the rail
      // refuses the reservation, because the remedy could not undo it all.
      [scopeField]: this.definition.remedy_limit ?? proposal.parameters[covers],
      idempotency_key: `remedy:${proposal.idempotency_key}`,
    };
  }

  /** Everything runAction needs for one call, except the authorizer. */
  action(request) {
    return {
      proposal: this.proposal(request),
      reservation: (proposal, actionDigest) => this.reservation(proposal, actionDigest),
    };
  }

  /**
   * A gated tool for McpGateway. Its input schema is the action class's
   * closed parameter schema plus resource_id.
   */
  tool({ name, description, subject = { type: "agent", id: "mcp-client" } }) {
    const properties = { resource_id: { type: "string", minLength: 1, maxLength: 200 } };
    for (const [key, spec] of Object.entries(this.actionClass.parameters)) properties[key] = jsonSchemaFor(spec);
    return {
      name,
      description,
      inputSchema: { type: "object", additionalProperties: false, required: Object.keys(properties), properties },
      gate: {
        action_type: this.actionClass.action_type,
        buildProposal: ({ resource_id: resourceId, ...parameters }, { idempotencyKey }) =>
          this.proposal({ resource_id: resourceId, parameters, subject, idempotency_key: idempotencyKey }),
        buildReservation: (proposal, actionDigest) => this.reservation(proposal, actionDigest),
      },
    };
  }

  // ---- The connector contract that ConsequenceRail calls ----

  reserveRecourse(proposal, request) {
    if (proposal.action_type !== this.actionClass.action_type || request.capability !== this.definition.remedy_capability) {
      throw new RailError("RECOURSE_UNAVAILABLE", "The connector cannot reserve this remedy for this action.");
    }
    const scopeField = this.actionClass.recourse.scope_field;
    const token = `rsv_${digest({ connector: this.name, request }).slice(0, 24)}`;
    const commitment = signArtifact({
      schema_version: "consequence-rail/connector-recourse-commitment/v0.1",
      reservation_token: token,
      action_digest: request.action_digest,
      connector: this.name,
      capability: request.capability,
      kind: request.kind,
      expires_at: request.expires_at,
      max_attempts: request.max_attempts,
      [scopeField]: request[scopeField],
      reserved_at: this.clock.now(),
      status: "active",
    }, this.signer);
    this.reservations.set(token, { expires_at: request.expires_at, limit: request[scopeField], status: "active" });
    return commitment;
  }

  recourseStatus(token) {
    const reservation = this.reservations.get(token);
    if (reservation?.status === "active" && isExpired(reservation.expires_at, this.clock.now())) {
      reservation.status = "expired";
    }
    return { reservation_token: token, status: reservation?.status ?? "unknown" };
  }

  releaseRecourse(token) {
    const reservation = this.reservations.get(token);
    if (reservation?.status === "active") reservation.status = "released";
    return this.recourseStatus(token);
  }

  consumePermit({ jti }) {
    if (this.permits.has(jti)) return false;
    this.permits.add(jti);
    return true;
  }

  async predictOutcome(proposal, { actionDigest }) {
    return signArtifact({
      schema_version: "consequence-rail/simulation-result/v0.1",
      action_digest: actionDigest,
      connector: this.name,
      simulated_at: this.clock.now(),
      predicted_facts: await this.definition.predict(contextFor(proposal, proposal.idempotency_key)),
    }, this.signer);
  }

  async execute(proposal, key, fault = "none") {
    this.assertFault(fault);
    const actionDigest = digest(proposal);
    const earlier = this.executions.get(key);
    // A call that is confirmed to have had no effect frees its key, so the
    // same request can be made again as a new action.
    if (earlier && (earlier.action_digest === actionDigest || earlier.result.status !== "no_effect")) {
      if (earlier.action_digest !== actionDigest) {
        throw new RailError("IDEMPOTENCY_CONFLICT", "Idempotency key is already bound to a different action.");
      }
      return earlier.result;
    }
    // Claim the key before the first await, so a second call cannot pass.
    const context = contextFor(proposal, key);
    const entry = {
      action_digest: actionDigest,
      context,
      performed: false,
      result: { status: "unknown", idempotency_key: key },
    };
    this.executions.set(key, entry);
    const settle = (result) => {
      entry.result = { ...result, idempotency_key: key };
      return entry.result;
    };

    // The maps above are empty after a restart. An effect that already
    // carries this key came from an earlier run, so refuse.
    let before;
    try {
      before = await this.lookUp(context);
    } catch {
      before = { effect: "unknown" };
    }
    if (before.effect === "present") {
      this.executions.delete(key);
      throw new RailError("IDEMPOTENCY_CONFLICT", "The target already holds an effect under this idempotency key.");
    }
    if (before.effect === "unknown" || fault === "lost-response-before-commit") {
      // Not performed. The result stays unknown until status can look again.
      throw new UnknownExecutionError("The connector did not start, because it could not rule out an earlier effect.");
    }

    entry.performed = true;
    try {
      this.performCalls += 1;
      const externalId = await this.definition.perform(context);
      settle({ status: "executed", external_id: externalReference(externalId, key) });
      if (fault === "duplicate") await this.performAgain(context);
    } catch (error) {
      if (error instanceof NoEffectError) settle({ status: "no_effect" });
      throw new UnknownExecutionError("The target did not confirm the effect.");
    }
    if (fault === "lost-response-after-commit") {
      entry.result = { status: "unknown", idempotency_key: key };
      throw new UnknownExecutionError("The response was lost after the effect.");
    }
    return entry.result;
  }

  /** The injected duplicate. A target that refuses it keeps the first effect. */
  async performAgain(context) {
    try {
      await this.definition.perform(context);
    } catch (error) {
      if (!(error instanceof NoEffectError)) throw error;
    }
  }

  async status(key) {
    const entry = this.executions.get(key);
    if (!entry) return { status: "unknown", idempotency_key: key };
    if (entry.result.status !== "unknown") return entry.result;
    // An unresolved call is settled by looking at the target, never by
    // calling perform again.
    const found = await this.lookUp(entry.context);
    // An effect that this call did not perform came from an earlier run. It is
    // neither this action's effect nor proof of none, so a person decides.
    if (found.effect === "present" && entry.performed) {
      return { status: "executed", external_id: externalReference(found.external_id, key), idempotency_key: key };
    }
    if (found.effect === "absent") entry.result = { status: "no_effect", idempotency_key: key };
    return entry.result;
  }

  async lookUp(context) {
    const found = await this.definition.find(context);
    if (!FIND_RESULTS.has(found?.effect)) {
      throw new RailError("CONNECTOR_RESULT_INVALID", "find must return { effect: present, absent or unknown }.");
    }
    return found;
  }

  async observe(proposal, { actionDigest, fault = "none" } = {}) {
    this.assertFault(fault);
    // Stamp before reading: evidence may look older than it is, never newer.
    const observedAt = this.clock.now();
    return {
      schema_version: "consequence-rail/outcome-evidence/v0.1",
      action_digest: actionDigest,
      source: this.name,
      resource: { type: proposal.target.resource_type, id: proposal.target.resource_id },
      observed_at: observedAt,
      facts: await this.definition.observe(contextFor(proposal, proposal.idempotency_key)),
    };
  }

  async remediate(proposal, reservation, key, fault = "none", { purpose = "repair" } = {}) {
    this.assertFault(fault);
    const actionDigest = digest(proposal);
    const earlier = this.remedies.get(key);
    if (earlier) {
      if (earlier.action_digest !== actionDigest) {
        throw new RailError("IDEMPOTENCY_CONFLICT", "Remedy idempotency key is already bound to a different action.");
      }
      return earlier.result;
    }
    const token = reservation.connector_commitment?.reservation_token;
    if (this.recourseStatus(token).status !== "active") {
      throw new RailError("RECOURSE_NOT_ACTIVE", "The connector-backed recourse is not active.");
    }
    const held = this.reservations.get(token);
    const entry = {
      action_digest: actionDigest,
      proposal,
      purpose,
      reservation: held,
      result: { status: "unknown", idempotency_key: key },
    };
    this.remedies.set(key, entry);
    try {
      const externalId = await this.definition.remedy(
        contextFor(proposal, proposal.idempotency_key, { purpose, limit: held.limit }),
      );
      entry.result = externalId === null || externalId === undefined || externalId === false
        ? { status: "failed", idempotency_key: key }
        : { status: "remediated", external_id: externalReference(externalId, key), idempotency_key: key };
    } catch (error) {
      if (error instanceof NoEffectError) entry.result = { status: "no_effect", idempotency_key: key };
      throw new UnknownRemedyError("The target did not confirm the remedy.");
    }
    if (fault === "remedy-lost-response-after-commit") {
      entry.result = { status: "unknown", idempotency_key: key };
      throw new UnknownRemedyError("The response was lost after the remedy.");
    }
    if (entry.result.status === "remediated") held.status = "consumed";
    return entry.result;
  }

  async remedyStatus(key) {
    const entry = this.remedies.get(key);
    if (!entry) return { status: "unknown", idempotency_key: key };
    if (entry.result.status !== "unknown") return entry.result;
    // The remedy is never called again. It worked if the target now meets the
    // condition that it was meant to bring about.
    const { proposal, purpose } = entry;
    const facts = await this.definition.observe(contextFor(proposal, proposal.idempotency_key));
    const wanted = purpose === "unwind" ? proposal.plan.unwind_postcondition : proposal.postcondition;
    if (!evaluatePostcondition(wanted, { facts }).satisfied) return entry.result;
    entry.reservation.status = "consumed";
    entry.result = { status: "remediated", external_id: key, idempotency_key: key };
    return entry.result;
  }

  assertFault(fault) {
    if (fault === "none") return;
    if (!this.syntheticFaults || !KIT_FAULTS.includes(fault)) {
      throw new RailError("SCHEMA_INVALID", "This connector does not accept synthetic faults.");
    }
  }
}

function externalReference(value, key) {
  return typeof value === "string" && value.length > 0 ? value : key;
}

function jsonSchemaFor(spec) {
  if (spec.type === "string") {
    return {
      type: "string",
      minLength: spec.min_length ?? 1,
      ...(spec.max_length === undefined ? {} : { maxLength: spec.max_length }),
      ...(spec.pattern === undefined ? {} : { pattern: spec.pattern }),
      ...(spec.enum === undefined ? {} : { enum: [...spec.enum] }),
    };
  }
  if (spec.type === "integer") {
    return {
      type: "integer",
      ...(spec.minimum === undefined ? {} : { minimum: spec.minimum }),
      ...(spec.maximum === undefined ? {} : { maximum: spec.maximum }),
    };
  }
  return { type: "boolean" };
}

/**
 * Build a connector for one action type on one target.
 *
 * @param {object} definition See docs/connector-guide.md.
 * @param {object} options
 * @param {object} options.signer The connector's own Ed25519 signer.
 * @param {object} [options.clock]
 * @param {boolean} [options.exclusiveCustody] True only when this connector
 *   holds the sole credential that can change the target. Enforced assurance
 *   mode depends on it, so it defaults to false.
 * @param {boolean} [options.syntheticFaults] Test use only.
 */
export function defineConnector(definition, {
  signer,
  clock = new SystemClock(),
  exclusiveCustody = false,
  syntheticFaults = false,
} = {}) {
  checkDefinition(definition);
  for (const [name, value] of Object.entries({ exclusiveCustody, syntheticFaults })) {
    if (typeof value !== "boolean") throw invalid(`${name} must be boolean.`);
  }
  return new KitConnector(Object.freeze({ ...definition }), {
    signer: normalizeSigner(signer, "CONNECTOR_DEFINITION_INVALID"),
    clock,
    exclusiveCustody,
    syntheticFaults,
  });
}
