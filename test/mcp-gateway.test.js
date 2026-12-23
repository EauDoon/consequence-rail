import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { createAuthorizationDecision } from "../src/authorization.js";
import { digest } from "../src/canonical.js";
import { addMilliseconds, ManualClock } from "../src/clock.js";
import { createTicketMcpGateway, demoTicketAuthorizer } from "../src/mcp-demo.js";
import {
  McpGateway,
  MCP_META_AUTHORIZATION,
  MCP_META_CLIENT_CAPABILITIES,
  MCP_META_IDEMPOTENCY_KEY,
  MCP_META_PROTOCOL_VERSION,
  MCP_META_SERVER_INFO,
} from "../src/mcp-gateway.js";
import { createMcpHttpServer, SCOPE_GATED, SCOPE_READ } from "../src/mcp-http.js";
import { repoPath } from "../src/rail-test-helpers.js";
import { createDemoAuthorizerSigner, createDemoSigner, demoConnectorTrustedKeys, demoTrustedKeys } from "../src/signing.js";
import { verifyBundle } from "../src/verify.js";

const ARGS = Object.freeze({ ticket_id: "tkt_7", body: "Refund sent, see ledger.", visibility: "internal" });
let nextId = 1;

function call(gateway, name, args, meta) {
  return gateway.handleMessage({
    jsonrpc: "2.0",
    id: nextId++,
    method: "tools/call",
    params: { name, arguments: args, ...(meta ? { _meta: meta } : {}) },
  });
}

function sign(clock, actionDigest, { allow = true, signer = createDemoAuthorizerSigner() } = {}) {
  const decidedAt = clock.now();
  return createAuthorizationDecision({
    actionDigest,
    allow,
    policyId: "test-policy/v1",
    policyDigest: digest({ test: true }),
    decidedAt,
    expiresAt: addMilliseconds(decidedAt, 60_000),
  }, signer);
}

test("tool configuration refuses an ungated write and an unregistered class", () => {
  const { rail } = createTicketMcpGateway();
  const schema = { type: "object" };
  for (const tools of [
    [{ name: "write_thing", inputSchema: schema, call: () => ({}) }],
    [{ name: "write_thing", inputSchema: schema, annotations: { destructiveHint: false }, call: () => ({}) }],
    [{ name: "read_thing", inputSchema: schema, annotations: { readOnlyHint: true }, call: () => ({}), gate: {} }],
    [{
      name: "write_thing",
      inputSchema: schema,
      gate: { action_type: "other.thing.do/v1", buildProposal: () => ({}), buildReservation: () => ({}) },
    }],
    [
      { name: "same", inputSchema: schema, annotations: { readOnlyHint: true }, call: () => ({}) },
      { name: "same", inputSchema: schema, annotations: { readOnlyHint: true }, call: () => ({}) },
    ],
    [],
  ]) {
    assert.throws(() => new McpGateway({ rail, tools }), { code: "CONFIG_INVALID" });
  }
});

test("the gateway speaks MCP and marks gated tools as destructive", async () => {
  const { gateway } = createTicketMcpGateway();
  const init = await gateway.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  // 2026-07-28 removed the handshake, so initialize must not select it.
  const modern = await gateway.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2026-07-28" } });
  assert.equal(modern.result.protocolVersion, "2025-11-25");
  const fallback = await gateway.handleMessage({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
  assert.equal(fallback.result.protocolVersion, "2025-11-25");
  assert.equal(await gateway.handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  const listed = (await gateway.handleMessage({ jsonrpc: "2.0", id: 3, method: "tools/list" })).result.tools;
  assert.deepEqual(listed.map((tool) => [tool.name, tool.annotations.readOnlyHint, tool.annotations.destructiveHint]), [
    ["list_ticket_comments", true, false],
    ["post_ticket_comment", false, true],
  ]);
  assert.equal(listed[1]._meta["consequence-rail/action_type"], "demo.ticket.comment/v1");
  assert.equal((await gateway.handleMessage({ jsonrpc: "2.0", id: 4, method: "resources/list" })).error.code, -32601);
  assert.equal((await gateway.handleMessage({ jsonrpc: "1.0", id: 5, method: "ping" })).error.code, -32600);
  assert.equal((await call(gateway, "no_such_tool", {})).error.code, -32602);
  assert.equal((await gateway.handleMessage({ jsonrpc: "2.0", id: 6, method: "ping" })).result.constructor, Object);
});

test("a gated call runs only after a signed decision for its exact digest", async () => {
  const { gateway, connector, clock, rail } = createTicketMcpGateway();
  const first = (await call(gateway, "post_ticket_comment", ARGS)).result;
  assert.equal(first.isError, true);
  assert.equal(first.structuredContent.status, "authorization_required");
  assert.equal(connector.executeCalls, 0);
  const { action_id: actionId, action_digest: actionDigest } = first.structuredContent;

  const unsigned = (await call(gateway, "post_ticket_comment", ARGS, {
    [MCP_META_AUTHORIZATION]: { allow: true, policy_id: "self", policy_digest: "A".repeat(43) },
  })).result;
  assert.equal(unsigned.structuredContent.code, "AUTHORIZATION_SIGNATURE_REQUIRED");

  const other = (await call(gateway, "post_ticket_comment", ARGS, {
    [MCP_META_AUTHORIZATION]: sign(clock, digest("another action")),
  })).result;
  assert.equal(other.structuredContent.code, "AUTHORIZATION_ACTION_MISMATCH");

  const forged = (await call(gateway, "post_ticket_comment", ARGS, {
    [MCP_META_AUTHORIZATION]: sign(clock, actionDigest, { signer: createDemoSigner() }),
  })).result;
  assert.equal(forged.structuredContent.code, "UNTRUSTED_KEY");
  assert.equal(connector.executeCalls, 0);
  assert.equal(rail.inspect(actionId).state, "PROPOSED");

  const done = (await call(gateway, "post_ticket_comment", ARGS, {
    [MCP_META_AUTHORIZATION]: sign(clock, actionDigest),
  })).result;
  assert.equal(done.isError, false);
  assert.equal(done.structuredContent.action_id, actionId);
  assert.equal(done.structuredContent.outcome, "settled");
  assert.match(done.structuredContent.receipt_digest, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(connector.executeCalls, 1);
  assert.equal(rail.inspect(actionId).authorizer_key_id, createDemoAuthorizerSigner().kid);

  const again = (await call(gateway, "post_ticket_comment", ARGS, {
    [MCP_META_AUTHORIZATION]: sign(clock, actionDigest),
  })).result;
  assert.equal(again.isError, false);
  assert.equal(again.structuredContent.replayed, true);
  assert.equal(again.structuredContent.receipt_digest, done.structuredContent.receipt_digest);
  assert.equal(connector.executeCalls, 1, "an identical repeat never executes twice");

  const read = (await call(gateway, "list_ticket_comments", { ticket_id: "tkt_7" })).result;
  assert.equal(read.isError, false);
  assert.equal(read.structuredContent.comments.length, 1);
});

test("a policy hook decides, a denial executes nothing, and a duplicate is reversed", async () => {
  const clock = new ManualClock();
  const { gateway, connector } = createTicketMcpGateway({
    clock,
    authorizer: demoTicketAuthorizer({ clock }),
    executeOptions: { fault: "duplicate" },
  });
  const denied = (await call(gateway, "post_ticket_comment", { ...ARGS, visibility: "public" })).result;
  assert.equal(denied.structuredContent.status, "denied");
  assert.equal(connector.executeCalls, 0);

  const result = (await call(gateway, "post_ticket_comment", ARGS, { [MCP_META_IDEMPOTENCY_KEY]: "note-1" })).result;
  assert.equal(result.structuredContent.outcome, "compensated");
  assert.equal(result.isError, true);
  assert.equal(connector.listComments("tkt_7").length, 1);
  const bundle = gateway.rail.exportBundle(result.structuredContent.action_id, { profile: "audit" });
  assert.equal(verifyBundle(bundle, {
    trustedKeys: demoTrustedKeys(),
    trustedConnectorKeys: demoConnectorTrustedKeys(),
    requireSemantics: true,
  }).valid, true);
  assert.equal(bundle.action.proposal.idempotency_key, "note-1");
  assert.equal(
    (await call(gateway, "post_ticket_comment", ARGS, { [MCP_META_IDEMPOTENCY_KEY]: "" })).result.structuredContent.code,
    "SCHEMA_INVALID",
  );
});

test("an expired pending call is proposed afresh and frees its slot", async () => {
  const { gateway, connector, clock } = createTicketMcpGateway();
  const first = (await call(gateway, "post_ticket_comment", ARGS)).result.structuredContent;
  await call(gateway, "post_ticket_comment", { ...ARGS, body: "never decided" });
  clock.advance(120_001);
  const second = (await call(gateway, "post_ticket_comment", ARGS)).result.structuredContent;
  assert.equal(second.status, "authorization_required");
  assert.notEqual(second.action_digest, first.action_digest);
  assert.ok(Date.parse(second.expires_at) > Date.parse(clock.now()));
  gateway.dropExpiredPending();
  assert.equal(gateway.pending.size, 1);
  // The rail forgets both expired proposals too, so polling cannot fill it.
  assert.equal(gateway.rail.actions.size, 1);
  const done = (await call(gateway, "post_ticket_comment", ARGS, {
    [MCP_META_AUTHORIZATION]: sign(clock, second.action_digest),
  })).result;
  assert.equal(done.structuredContent.outcome, "settled");
  assert.equal(connector.executeCalls, 1);
});

test("a repeated or concurrent call gets the recorded result; a new key acts again", async () => {
  const clock = new ManualClock();
  const { gateway, connector } = createTicketMcpGateway({ clock, authorizer: demoTicketAuthorizer({ clock }) });
  const results = await Promise.all([1, 2, 3].map(() => call(gateway, "post_ticket_comment", ARGS)));
  const receipts = new Set(results.map(({ result }) => result.structuredContent.receipt_digest));
  assert.equal(receipts.size, 1);
  assert.equal(connector.executeCalls, 1);
  assert.equal(results.filter(({ result }) => result.structuredContent.replayed).length, 2);
  clock.advance(300_000);
  assert.equal((await call(gateway, "post_ticket_comment", ARGS)).result.structuredContent.replayed, true);
  assert.equal(connector.executeCalls, 1);
  const fresh = (await call(gateway, "post_ticket_comment", ARGS, { [MCP_META_IDEMPOTENCY_KEY]: "again" })).result;
  assert.equal(fresh.structuredContent.replayed, undefined);
  assert.equal(connector.executeCalls, 2);
});

test("a call refused before execution releases its recourse and may be tried again", async () => {
  const clock = new ManualClock();
  const { gateway, connector, rail } = createTicketMcpGateway({ clock, authorizer: demoTicketAuthorizer({ clock }) });
  const simulate = connector.simulate;
  connector.simulate = () => { throw new Error("dry run unavailable"); };
  const refused = (await call(gateway, "post_ticket_comment", ARGS)).result;
  assert.equal(refused.structuredContent.status, "refused");
  assert.equal(refused.structuredContent.state, "REVOKED");
  const { connector_commitment: commitment } = rail.get(refused.structuredContent.action_id).reservation;
  assert.equal(connector.recourseStatus(commitment.reservation_token).status, "released");
  assert.equal(connector.executeCalls, 0);
  connector.simulate = simulate;
  clock.advance(1_000);
  const retried = (await call(gateway, "post_ticket_comment", ARGS)).result;
  assert.equal(retried.structuredContent.outcome, "settled");
  assert.equal(connector.executeCalls, 1);
});

test("undecided calls that expired do not block new ones when the rail is full", async () => {
  const { gateway, clock } = createTicketMcpGateway();
  gateway.rail.maxActions = 3;
  for (const body of ["one", "two", "three"]) await call(gateway, "post_ticket_comment", { ...ARGS, body });
  const full = (await call(gateway, "post_ticket_comment", ARGS)).result;
  assert.equal(full.structuredContent.code, "ACTION_CAPACITY_REACHED");
  clock.advance(120_001);
  const next = (await call(gateway, "post_ticket_comment", ARGS)).result;
  assert.equal(next.structuredContent.status, "authorization_required");
  assert.equal(gateway.rail.actions.size, 1);
});

test("a full record of runs forgets a finished one and keeps an open one", async () => {
  const clock = new ManualClock();
  const { gateway, connector } = createTicketMcpGateway({ clock, authorizer: demoTicketAuthorizer({ clock }) });
  const { status } = connector;
  connector.status = async () => { throw new Error("offline"); };
  gateway.executeOptions = { fault: "lost-response-after-commit" };
  const open = (await call(gateway, "post_ticket_comment", { ...ARGS, body: "open" })).result;
  assert.equal(open.structuredContent.state, "UNKNOWN");
  gateway.executeOptions = {};
  await call(gateway, "post_ticket_comment", { ...ARGS, body: "finished" });
  gateway.forgetOldestFinishedRun();
  assert.equal(gateway.runs.size, 1);
  connector.status = status;
  const done = (await call(gateway, "post_ticket_comment", { ...ARGS, body: "open" })).result;
  assert.equal(done.structuredContent.action_id, open.structuredContent.action_id);
  assert.equal(done.structuredContent.outcome, "settled");
});

test("a call that fails after execution stays open, and a repeat runs the reserved remedy", async () => {
  const clock = new ManualClock();
  const { gateway, connector } = createTicketMcpGateway({
    clock,
    authorizer: demoTicketAuthorizer({ clock }),
    executeOptions: { fault: "duplicate" },
  });
  // Reads: once for the permit, once for the execution, then the remedy.
  const { recourseStatus } = connector;
  let offline = true;
  connector.recourseStatus = function status(...args) {
    if (offline && connector.executeCalls > 0) throw new Error("offline");
    return recourseStatus.apply(this, args);
  };
  for (const replayed of [undefined, true]) {
    const open = (await call(gateway, "post_ticket_comment", ARGS)).result;
    assert.equal(open.isError, true);
    assert.equal(open.structuredContent.status, "open");
    assert.equal(open.structuredContent.state, "REMEDY_DUE");
    assert.equal(open.structuredContent.replayed, replayed);
    assert.match(open.content[0].text, /Repeat this same call/);
    assert.doesNotMatch(open.content[0].text, /send a new/);
  }
  offline = false;
  const done = (await call(gateway, "post_ticket_comment", ARGS)).result;
  assert.equal(done.structuredContent.outcome, "compensated");
  assert.equal(connector.executeCalls, 1);
});

test("a remedy whose fate the connector cannot name goes to a person, not to a repeat", async () => {
  const clock = new ManualClock();
  const { gateway, connector } = createTicketMcpGateway({ clock, authorizer: demoTicketAuthorizer({ clock }) });
  const { recourseStatus } = connector;
  connector.recourseStatus = function status(token) {
    const real = recourseStatus.call(this, token);
    return connector.executeCalls > 0 ? { ...real, status: "unknown" } : real;
  };
  const { result } = await call(gateway, "post_ticket_comment", ARGS);
  assert.equal(result.structuredContent.status, "open");
  assert.equal(result.structuredContent.code, "RECEIPT_UNSUPPORTED");
  assert.match(result.content[0].text, /A person must review it/);
  assert.doesNotMatch(result.content[0].text, /Repeat/);
});

test("a call confirmed to have had no effect runs again only under a new key", async () => {
  const clock = new ManualClock();
  const { gateway, connector } = createTicketMcpGateway({
    clock,
    authorizer: demoTicketAuthorizer({ clock }),
    executeOptions: { fault: "lost-response-before-commit" },
  });
  const failed = (await call(gateway, "post_ticket_comment", ARGS)).result;
  assert.equal(failed.structuredContent.state, "FAILED");
  assert.match(failed.content[0].text, /nothing took effect/);
  gateway.executeOptions = {};
  // The connector has bound the first key to the first action, so a silent
  // retry under that key could only conflict.
  const repeat = (await call(gateway, "post_ticket_comment", ARGS)).result;
  assert.equal(repeat.structuredContent.replayed, true);
  assert.match(repeat.content[0].text, /send a new/);
  const retried = (await call(gateway, "post_ticket_comment", ARGS, { [MCP_META_IDEMPOTENCY_KEY]: "try-2" })).result;
  assert.equal(retried.structuredContent.outcome, "settled");
  assert.equal(connector.listComments("tkt_7").length, 1);
});

test("repeating a call that ended unknown asks the connector again and does not run twice", async () => {
  const clock = new ManualClock();
  const { gateway, connector } = createTicketMcpGateway({
    clock,
    authorizer: demoTicketAuthorizer({ clock }),
    executeOptions: { fault: "lost-response-after-commit" },
  });
  const status = connector.status.bind(connector);
  connector.status = async () => { throw new Error("offline"); };
  const first = (await call(gateway, "post_ticket_comment", ARGS)).result;
  assert.equal(first.structuredContent.state, "UNKNOWN");
  assert.match(first.content[0].text, /check again/);
  assert.equal((await call(gateway, "post_ticket_comment", ARGS)).result.structuredContent.state, "UNKNOWN");
  connector.status = status;
  const repeats = await Promise.all([1, 2].map(() => call(gateway, "post_ticket_comment", ARGS)));
  for (const { result } of repeats) assert.equal(result.structuredContent.outcome, "settled");
  assert.equal(connector.executeCalls, 1);
});

const MODERN_META = Object.freeze({
  [MCP_META_PROTOCOL_VERSION]: "2026-07-28",
  [MCP_META_CLIENT_CAPABILITIES]: {},
});

test("a 2026-07-28 client needs no handshake and gets typed, cacheable results", async () => {
  const { gateway } = createTicketMcpGateway();
  const send = (method, params = {}, meta = MODERN_META) =>
    gateway.handleMessage({ jsonrpc: "2.0", id: nextId++, method, params: { ...params, _meta: meta } });
  const { result: discovered } = await send("server/discover");
  assert.equal(discovered.resultType, "complete");
  assert.deepEqual(discovered.supportedVersions, ["2026-07-28", "2025-11-25", "2025-06-18"]);
  assert.equal(discovered._meta[MCP_META_SERVER_INFO].name, "consequence-rail-mcp-gateway");
  const { result: listed } = await send("tools/list");
  assert.equal(listed.tools.length, 2);
  for (const result of [discovered, listed]) {
    assert.ok(Number.isInteger(result.ttlMs) && result.ttlMs >= 0);
    assert.equal(result.cacheScope, "private");
  }
  const { result: called } = await send("tools/call", { name: "post_ticket_comment", arguments: ARGS });
  assert.equal(called.resultType, "complete");
  assert.equal(called.structuredContent.status, "authorization_required");

  for (const removed of ["initialize", "ping"]) assert.equal((await send(removed)).error.code, -32601);
  const unsupported = await send("tools/list", {}, { ...MODERN_META, [MCP_META_PROTOCOL_VERSION]: "2099-01-01" });
  assert.equal(unsupported.error.code, -32022);
  assert.equal(unsupported.error.data.requested, "2099-01-01");
  assert.ok(unsupported.error.data.supported.includes("2026-07-28"));
  const noCapabilities = await send("tools/list", {}, { [MCP_META_PROTOCOL_VERSION]: "2026-07-28" });
  assert.equal(noCapabilities.error.code, -32602);
  assert.equal((await send("server/discover", {}, {})).error.code, -32602);
});

test("the HTTP transport checks the headers a 2026-07-28 request must mirror", async (context) => {
  const { gateway } = createTicketMcpGateway();
  const server = createMcpHttpServer({
    gateway,
    resource: "http://127.0.0.1/mcp",
    authorizationServers: ["https://auth.example.test"],
    verifyToken: () => ({ scopes: [SCOPE_READ, SCOPE_GATED] }),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server.close());
  const post = async (method, params, headers) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer t", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return [response.status, (await response.json()).error?.code];
  };
  const version = { "mcp-protocol-version": "2026-07-28" };
  const read = { name: "list_ticket_comments", arguments: { ticket_id: "tkt_7" }, _meta: MODERN_META };
  const good = { ...version, "mcp-method": "tools/call", "mcp-name": "list_ticket_comments" };
  assert.deepEqual(await post("tools/call", read, good), [200, undefined]);
  const encoded = `=?base64?${Buffer.from("list_ticket_comments").toString("base64")}?=`;
  assert.deepEqual(await post("tools/call", read, { ...good, "mcp-name": encoded }), [200, undefined]);
  // The body asks for the gated tool while the headers claim the read-only one.
  assert.deepEqual(await post("tools/call", { ...read, name: "post_ticket_comment" }, good), [400, -32020]);
  assert.deepEqual(await post("tools/call", read, { ...good, "mcp-method": "tools/list" }), [400, -32020]);
  assert.deepEqual(await post("tools/call", read, { "mcp-method": "tools/call", "mcp-name": read.name }), [400, -32020]);
  assert.deepEqual(await post("nope", { _meta: MODERN_META }, { ...version, "mcp-method": "nope" }), [404, -32601]);
  assert.deepEqual(await post("tools/list", {}, version), [400, -32602]);
  assert.deepEqual(await post("tools/list", {}, { "mcp-protocol-version": "2099-01-01" }), [400, -32022]);
  assert.deepEqual(await post("tools/list", {}, { "mcp-protocol-version": "2025-06-18" }), [200, undefined]);
});

test("the HTTP transport publishes RFC 9728 metadata and steps up for gated calls", async (context) => {
  const { gateway, clock } = createTicketMcpGateway({ authorizer: null });
  const tokens = new Map([
    ["read-token", { scopes: [SCOPE_READ] }],
    ["gated-token", { scopes: [SCOPE_READ, SCOPE_GATED] }],
  ]);
  const server = createMcpHttpServer({
    gateway,
    resource: "http://127.0.0.1/mcp",
    authorizationServers: ["https://auth.example.test"],
    verifyToken: (token) => tokens.get(token) ?? null,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body, token, headers = {}) => fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });

  const metadata = await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json();
  assert.equal(metadata.resource, "http://127.0.0.1/mcp");
  assert.deepEqual(metadata.scopes_supported, [SCOPE_READ, SCOPE_GATED]);

  const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  const anonymous = await post(list);
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.headers.get("www-authenticate"), /resource_metadata="http:\/\/127\.0\.0\.1\/\.well-known\/oauth-protected-resource"/);
  assert.equal((await post(list, "wrong-token")).status, 401);
  assert.equal((await post(list, "read-token")).status, 200);

  const gatedCall = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "post_ticket_comment", arguments: ARGS } };
  const stepUp = await post(gatedCall, "read-token");
  assert.equal(stepUp.status, 403);
  assert.match(stepUp.headers.get("www-authenticate"), /error="insufficient_scope", scope="rail\.tools\.read rail\.tools\.gated"/);
  const readCall = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_ticket_comments", arguments: { ticket_id: "tkt_7" } } };
  assert.equal((await post(readCall, "read-token")).status, 200);

  const pending = await (await post(gatedCall, "gated-token")).json();
  assert.equal(pending.result.structuredContent.status, "authorization_required");
  const decision = sign(clock, pending.result.structuredContent.action_digest);
  const done = await (await post({ ...gatedCall, params: { ...gatedCall.params, _meta: { [MCP_META_AUTHORIZATION]: decision } } }, "gated-token")).json();
  assert.equal(done.result.structuredContent.outcome, "settled");

  assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" }, "read-token")).status, 202);
  assert.equal((await post(list, "read-token", { origin: "https://evil.example" })).status, 403);
  assert.equal((await fetch(`${base}/mcp`, { headers: { authorization: "Bearer read-token" } })).status, 405);
  assert.equal((await post([list], "read-token")).status, 400);
  const badType = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "text/plain", authorization: "Bearer read-token" },
    body: "{}",
  });
  assert.equal(badType.status, 415);
  assert.throws(() => createMcpHttpServer({ gateway, resource: "http://x/mcp", authorizationServers: ["https://a"] }), { code: "CONFIG_INVALID" });
});

test("the stdio command serves MCP with the demo authorizer", () => {
  const input = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "post_ticket_comment", arguments: ARGS } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "post_ticket_comment", arguments: { ...ARGS, visibility: "public" } } },
  ].map((message) => JSON.stringify(message)).join("\n") + "\nnot json\n";
  const result = spawnSync(process.execPath, [repoPath("cmd", "mcp.js"), "--demo-authorizer"], {
    input,
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
  const replies = result.stdout.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(replies[0].result.protocolVersion, "2025-06-18");
  assert.equal(replies[1].result.structuredContent.outcome, "settled");
  assert.equal(replies[2].result.structuredContent.status, "denied");
  assert.equal(replies[3].error.code, -32700);
  const bad = spawnSync(process.execPath, [repoPath("cmd", "mcp.js"), "--bogus"], { encoding: "utf8", timeout: 5_000 });
  assert.equal(bad.status, 1);
});
