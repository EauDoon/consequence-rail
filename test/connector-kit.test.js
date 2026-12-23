// The connector kit, its conformance check and the public entry point.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import createNotesHarness, { createNotesConnector } from "../examples/notes-connector.js";
import {
  checkConnector,
  completeAction,
  ConsequenceRail,
  createDemoAuthorizerSigner,
  createDemoConnectorSigner,
  createDemoSigner,
  createAuthorizationDecision,
  defineConnector,
  demoAuthorizerTrustedKeys,
  digest,
  finishAction,
  ManualClock,
  McpGateway,
  NoEffectError,
  runAction,
} from "../src/index.js";
import { addMilliseconds } from "../src/clock.js";
import { buildRefundProposal, buildRefundReservation } from "../src/demo.js";
import { MockRefundConnector } from "../src/mock-refund-connector.js";
import { repoPath } from "../src/rail-test-helpers.js";
import { demoConnectorTrustedKeys } from "../src/signing.js";

const ALLOW = Object.freeze({ allow: true, policy_id: "test/v1", policy_digest: digest({ test: true }) });
const SUBJECT = Object.freeze({ type: "agent", id: "test-agent" });

/** A target held in memory: a list of written values, each with its key. */
function shelf(overrides = {}, options = {}) {
  const items = [];
  const clock = new ManualClock();
  const mine = (key) => items.filter((item) => item.key === key);
  const definition = {
    name: "shelf",
    resource_type: "shelf",
    action: {
      action_type: "test.shelf.put/v1",
      parameters: { count: { type: "integer", minimum: 1, maximum: 9 } },
      recourse: { scope_field: "max_quantity", covers_parameter: "count", kinds: ["reverse"] },
      evidence_bindings: [{ fact: "count", parameter: "count" }],
    },
    remedy_capability: "take-back",
    postcondition: ({ count }) => ({ writes: 1, count }),
    unwind_postcondition: () => ({ writes: 0 }),
    perform: async ({ parameters, key }) => { items.push({ key, count: parameters.count }); return `item-${items.length}`; },
    find: async ({ key }) => ({ effect: mine(key).length ? "present" : "absent" }),
    observe: async ({ key }) => ({ writes: mine(key).length, count: mine(key)[0]?.count ?? null }),
    remedy: async ({ key, purpose }) => {
      const drop = purpose === "unwind" ? mine(key) : mine(key).slice(1);
      for (const item of drop) items.splice(items.indexOf(item), 1);
      return "taken-back";
    },
    ...(typeof overrides === "function" ? overrides(items) : overrides),
  };
  const connector = defineConnector(definition, { signer: createDemoConnectorSigner(), clock, ...options });
  const rail = new ConsequenceRail({
    signer: createDemoSigner(),
    clock,
    connector,
    connectorTrustedKeys: connector.trustedKeys(),
    actionClasses: [connector.actionClass],
  });
  const act = (key = "put-1", extra = {}) => runAction(rail, {
    ...connector.action({ resource_id: "top", parameters: { count: 2 }, subject: SUBJECT, idempotency_key: key }),
    authorize: ALLOW,
    ...extra,
  });
  return { items, clock, connector, rail, act, definition };
}

test("the example connector passes every conformance check", async () => {
  const report = await checkConnector(createNotesHarness);
  assert.deepEqual(report.checks.filter((item) => item.status !== "passed"), []);
  assert.equal(report.checks.length, 8);
  assert.equal(report.passed, true);
});

test("the check finds a connector that is broken in one specific way", async () => {
  const harness = (overrides) => async ({ clock, syntheticFaults }) => {
    const { definition } = shelf(overrides);
    return {
      connector: defineConnector(definition, { signer: createDemoConnectorSigner(), clock, syntheticFaults }),
      resource_id: "top",
      parameters: { count: 2 },
    };
  };
  const failed = async (overrides) =>
    (await checkConnector(harness(overrides))).checks.filter((item) => item.status === "failed").map((item) => item.id);
  assert.deepEqual(await failed({}), []);
  assert.deepEqual(await failed({ remedy: async () => null }), ["repairs-duplicate", "survives-lost-remedy", "unwinds"]);
  assert.ok((await failed({ find: async () => ({ effect: "absent" }) })).includes("survives-lost-response"));
  assert.ok((await failed({ find: async () => ({ effect: "unknown" }) })).includes("settles"));
  assert.ok((await failed({ observe: async () => ({ writes: 1 }) })).includes("settles"));
});

test("a duplicate that settles needs a count that does not come from the connector", async () => {
  const report = async (overrides, count) => {
    const { checks } = await checkConnector(async ({ clock, syntheticFaults }) => {
      const { definition, items } = shelf(typeof overrides === "function" ? overrides : () => overrides);
      return {
        connector: defineConnector(definition, { signer: createDemoConnectorSigner(), clock, syntheticFaults }),
        resource_id: "top",
        parameters: { count: 2 },
        ...(count ? { count: (key) => items.filter((item) => item.key === key).length } : {}),
      };
    });
    return checks.find((item) => item.id === "repairs-duplicate");
  };
  const blind = { postcondition: ({ count }) => ({ count }) };
  assert.match((await report(blind, false)).detail, /return count\(key\)/);
  assert.match((await report(blind, true)).detail, /holds 2 effects/);
  const idempotent = (items) => ({
    perform: async ({ parameters, key }) => {
      if (!items.some((item) => item.key === key)) items.push({ key, count: parameters.count });
      return "item";
    },
  });
  assert.equal((await report(idempotent, true)).status, "passed");
});

test("two completions of one action do not cancel each other", async () => {
  const { rail, connector, items } = shelf({ predict: async ({ parameters }) => ({ writes: 1, count: parameters.count }) });
  rail.requireSimulation = true;
  const { proposal, reservation } = connector.action({
    resource_id: "top", parameters: { count: 2 }, subject: SUBJECT, idempotency_key: "k",
  });
  const { action_id: id } = rail.propose(proposal);
  rail.authorize(id, ALLOW);
  const [first, second] = await Promise.allSettled([
    completeAction(rail, id, { reservation }),
    completeAction(rail, id, { reservation }),
  ]);
  assert.equal(first.value.outcome, "settled");
  assert.equal(second.reason.code, "ILLEGAL_TRANSITION");
  assert.equal(items.length, 1);
});

test("runAction completes a v0.1 action on a rail that requires dry runs", async () => {
  const clock = new ManualClock();
  const connector = new MockRefundConnector(clock);
  const rail = new ConsequenceRail({
    signer: createDemoSigner(),
    clock,
    connector,
    connectorTrustedKeys: demoConnectorTrustedKeys(),
    requireSimulation: true,
  });
  const view = await runAction(rail, {
    proposal: buildRefundProposal(clock),
    authorize: ALLOW,
    reservation: (proposal, actionDigest) => buildRefundReservation(actionDigest, proposal, clock),
  });
  assert.equal(view.outcome, "settled");
});

test("a case that failed to close can be finished later", async () => {
  const target = shelf();
  const release = target.connector.releaseRecourse;
  target.connector.releaseRecourse = () => { throw new Error("offline"); };
  await assert.rejects(target.act(), { message: "offline" });
  target.connector.releaseRecourse = release;
  const [id] = target.rail.actions.keys();
  assert.equal(target.rail.inspect(id).state, "SATISFIED");
  assert.equal((await finishAction(target.rail, id)).outcome, "settled");
});

test("a connector built on another copy of the package is refused the same way", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "rail-copy-"));
  context.after(() => rmSync(directory, { recursive: true }));
  for (const part of ["src", "examples", "package.json"]) cpSync(repoPath(part), join(directory, part), { recursive: true });
  const other = await import(pathToFileURL(join(directory, "examples", "notes-connector.js")).href);
  const report = await checkConnector(other.default);
  assert.deepEqual(report.checks.filter((item) => item.status !== "passed"), []);
});

test("the example adds to a file whose last line has no line break", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "rail-kit-"));
  context.after(() => rmSync(directory, { recursive: true }));
  const file = join(directory, "notes.jsonl");
  writeFileSync(file, '{"key":"old","text":"x"}');
  const result = spawnSync(process.execPath, [repoPath("examples", "notes-connector.js"), file, "new"], { encoding: "utf8" });
  assert.equal(JSON.parse(result.stdout).outcome, "settled");
  assert.deepEqual(readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line).text), ["x", "new"]);
});

test("an unconfirmed call is resolved by find and never performed twice", async () => {
  // The write lands and then the connection drops.
  const dropped = shelf({ perform: async ({ key, parameters }) => {
    dropped.items.push({ key, count: parameters.count });
    throw new Error("socket hang up");
  } });
  const landed = await dropped.act();
  assert.equal(landed.outcome, "settled");
  assert.equal(dropped.connector.performCalls, 1);

  const refused = shelf({ perform: async () => { throw new NoEffectError("quota exceeded"); } });
  assert.equal((await refused.act()).state, "FAILED");

  let online = true;
  const silent = shelf({
    perform: async ({ key, parameters }) => {
      online = false;
      silent.items.push({ key, count: parameters.count });
      throw new Error("timeout");
    },
    find: async ({ key }) => {
      if (!online) throw new Error("timeout");
      return { effect: silent.items.some((item) => item.key === key) ? "present" : "absent" };
    },
  });
  const open = await silent.act();
  assert.deepEqual([open.state, open.outcome, open.receipt_digest], ["UNKNOWN", null, null]);
  assert.equal((await finishAction(silent.rail, open.action_id)).state, "UNKNOWN");
  online = true;
  assert.equal((await finishAction(silent.rail, open.action_id)).outcome, "settled");
  assert.equal(silent.connector.performCalls, 1);
});

test("an earlier effect that cannot be ruled out stops the call before it starts", async () => {
  // The key already has an effect from an earlier run, and find is offline.
  let online = false;
  const blind = shelf({ find: async ({ key }) => {
    if (!online) throw new Error("offline");
    return { effect: blind.items.some((item) => item.key === key) ? "present" : "absent" };
  } });
  blind.items.push({ key: "put-1", count: 2 });
  const [open, clean] = [await blind.act("put-1"), await blind.act("put-2")];
  assert.deepEqual([open.state, clean.state], ["UNKNOWN", "UNKNOWN"]);
  online = true;
  assert.equal((await finishAction(blind.rail, open.action_id)).outcome, "disputed");
  assert.equal((await finishAction(blind.rail, clean.action_id)).state, "FAILED");
  assert.equal(blind.connector.performCalls, 0);

  const used = shelf();
  used.items.push({ key: "put-1", count: 2 });
  await assert.rejects(used.act(), { code: "IDEMPOTENCY_CONFLICT" });
  assert.equal(used.connector.performCalls, 0);
  assert.equal(used.items.length, 1);
});

test("a remedy without a confirmed result closes as disputed", async () => {
  for (const remedy of [
    async () => { throw new Error("timeout"); },
    async () => { throw new NoEffectError("locked"); },
    async () => null,
  ]) {
    const target = shelf({ remedy }, { syntheticFaults: true });
    const view = await target.act("put-1", { executeOptions: { fault: "duplicate" } });
    assert.equal(view.outcome, "disputed");
    assert.equal(target.items.length, 2);
  }
});

test("a remedy whose response was lost is confirmed by observe, never repeated", async () => {
  let online = true;
  let calls = 0;
  const build = (items) => ({
    remedy: async ({ key, purpose }) => {
      calls += 1;
      const mine = items.filter((item) => item.key === key);
      for (const item of purpose === "unwind" ? mine : mine.slice(1)) items.splice(items.indexOf(item), 1);
      online = false;
      throw new Error("timeout");
    },
    observe: async ({ key }) => {
      if (!online) throw new Error("timeout");
      const mine = items.filter((item) => item.key === key);
      return { writes: mine.length, count: mine[0]?.count ?? null };
    },
  });
  const repaired = shelf(build, { syntheticFaults: true });
  const open = await repaired.act("put-1", { executeOptions: { fault: "duplicate" } });
  assert.equal(open.state, "REMEDY_UNKNOWN");
  online = true;
  assert.equal((await finishAction(repaired.rail, open.action_id)).outcome, "compensated");

  // The same loss during an unwind stops the plan and leaves the step open.
  const { rail, connector, items } = shelf(build);
  rail.openPlan({ plan_id: "plan_lost" });
  const { action_id: id } = await runAction(rail, {
    ...connector.action({
      resource_id: "top", parameters: { count: 2 }, subject: SUBJECT, idempotency_key: "k", plan: { plan_id: "plan_lost", step: 1 },
    }),
    authorize: ALLOW,
  });
  assert.equal((await rail.unwindPlan("plan_lost")).state, "unwind_failed");
  assert.throws(() => rail.commitPlan("plan_lost"), { code: "PLAN_BUSY" });
  online = true;
  assert.equal((await finishAction(rail, id)).outcome, "compensated");
  assert.equal(rail.commitPlan("plan_lost").state, "committed");
  assert.equal(items.length, 0);
  assert.equal(calls, 2);
});

test("a call confirmed to have had no effect frees its key", async () => {
  let refusals = 1;
  const target = shelf((items) => ({ perform: async ({ parameters, key }) => {
    if (refusals-- > 0) throw new NoEffectError("too many requests");
    items.push({ key, count: parameters.count });
    return "item";
  } }));
  assert.equal((await target.act()).state, "FAILED");
  target.clock.advance(1_000);
  assert.equal((await target.act()).outcome, "settled");
  target.clock.advance(1_000);
  await assert.rejects(target.act(), { code: "IDEMPOTENCY_CONFLICT" });
  assert.equal(target.items.length, 1);
});

test("the reservation skips escalate, and a class with nothing else is refused", async () => {
  const { definition } = shelf();
  const withKinds = (kinds) => ({ action: { ...definition.action, recourse: { ...definition.action.recourse, kinds } } });
  const target = shelf(withKinds(["escalate", "reverse"]), { syntheticFaults: true });
  assert.equal((await target.act("put-1", { executeOptions: { fault: "duplicate" } })).outcome, "compensated");
  assert.throws(() => shelf(withKinds(["escalate"])), { code: "CONNECTOR_DEFINITION_INVALID" });
});

test("the check passes a target that refuses repeats and a predict that reads the target", async () => {
  const report = await checkConnector(async ({ clock, syntheticFaults }) => {
    const { definition, items } = shelf((list) => ({
      perform: async ({ parameters, key }) => {
        if (list.some((item) => item.key === key)) throw new NoEffectError("409");
        list.push({ key, count: parameters.count });
        return "item";
      },
      predict: async ({ parameters, key }) => ({
        writes: list.filter((item) => item.key === key).length + 1,
        count: parameters.count,
      }),
    }));
    return {
      connector: defineConnector(definition, { signer: createDemoConnectorSigner(), clock, syntheticFaults }),
      resource_id: "top",
      parameters: { count: 2 },
      count: (key) => items.filter((item) => item.key === key).length,
    };
  });
  assert.deepEqual(
    report.checks.filter((item) => item.status !== "passed").map((item) => [item.id, item.status]),
    [["survives-lost-remedy", "skipped"]],
  );
});

test("a parameter above the remedy limit is refused before the call", async () => {
  const capped = shelf({ remedy_limit: 1 });
  await assert.rejects(capped.act(), { code: "RECOURSE_INVALID" });
  assert.equal(capped.items.length, 0);
});

test("the remedy limit covers the parameter, and custody decides the assurance mode", () => {
  const { connector } = shelf();
  const request = { resource_id: "top", parameters: { count: 5 }, subject: SUBJECT, idempotency_key: "k" };
  const proposal = connector.proposal(request);
  assert.equal(connector.reservation(proposal, digest(proposal)).max_quantity, 5);
  assert.equal(proposal.assurance_mode, "cooperative");
  assert.equal(shelf({}, { exclusiveCustody: true }).connector.proposal(request).assurance_mode, "enforced");
  assert.equal(connector.simulate, undefined);
});

test("synthetic faults are refused outside a check", async () => {
  const target = shelf();
  await assert.rejects(target.connector.execute({}, "k", "duplicate"), { code: "SCHEMA_INVALID" });
  assert.equal(target.items.length, 0);
});

test("defineConnector refuses an incomplete or misspelled definition", () => {
  const { definition } = shelf();
  const without = (field) => Object.fromEntries(Object.entries(definition).filter(([key]) => key !== field));
  for (const broken of [
    null,
    { ...definition, unwind: () => ({}) },
    { ...definition, name: "Bad Name" },
    { ...definition, resource_type: "" },
    { ...definition, remedy_limit: 0 },
    { ...definition, action: { ...definition.action, parameters: { ...definition.action.parameters, resource_id: { type: "string" } } } },
    { ...definition, action: { ...definition.action, recourse: { ...definition.action.recourse, covers_parameter: null } } },
    without("find"),
    without("observe"),
    without("remedy_capability"),
  ]) {
    assert.throws(() => defineConnector(broken, { signer: createDemoConnectorSigner() }), { code: "CONNECTOR_DEFINITION_INVALID" });
  }
  assert.throws(() => defineConnector(definition), { code: "CONNECTOR_DEFINITION_INVALID" });
  assert.throws(
    () => defineConnector(definition, { signer: createDemoConnectorSigner(), exclusiveCustody: "yes" }),
    { code: "CONNECTOR_DEFINITION_INVALID" },
  );
});

test("a connector becomes a gated MCP tool in one call", async (context) => {
  const directory = mkdtempSync(join(tmpdir(), "rail-kit-"));
  context.after(() => rmSync(directory, { recursive: true }));
  const file = join(directory, "notes.jsonl");
  const clock = new ManualClock();
  const connector = createNotesConnector({ file, clock, exclusiveCustody: true, signer: createDemoConnectorSigner() });
  const rail = new ConsequenceRail({
    signer: createDemoSigner(),
    clock,
    connector,
    connectorTrustedKeys: connector.trustedKeys(),
    authorizerTrustedKeys: demoAuthorizerTrustedKeys(),
    requireSignedAuthorization: true,
    requireSimulation: true,
    actionClasses: [connector.actionClass],
  });
  const gateway = new McpGateway({
    rail,
    tools: [connector.tool({ name: "append_note", description: "Append one note." })],
    authorizer: ({ action_digest: actionDigest }) => createAuthorizationDecision({
      actionDigest,
      allow: true,
      policyId: ALLOW.policy_id,
      policyDigest: ALLOW.policy_digest,
      decidedAt: clock.now(),
      expiresAt: addMilliseconds(clock.now(), 60_000),
    }, createDemoAuthorizerSigner()),
  });
  const send = (method, params) => gateway.handleMessage({ jsonrpc: "2.0", id: 1, method, params });
  const [tool] = (await send("tools/list")).result.tools;
  assert.deepEqual(tool.inputSchema.required, ["resource_id", "text"]);
  assert.equal(tool.inputSchema.properties.text.maxLength, 500);
  const { result } = await send("tools/call", {
    name: "append_note",
    arguments: { resource_id: "notes", text: "from an agent" },
  });
  assert.equal(result.structuredContent.outcome, "settled");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).text, "from an agent");
});

test("the package entry point resolves by name", async () => {
  const entry = await import("consequence-rail");
  assert.equal(entry.defineConnector, defineConnector);
  const { bin } = JSON.parse(readFileSync(repoPath("package.json"), "utf8"));
  for (const path of Object.values(bin)) {
    const result = spawnSync(process.execPath, [repoPath(path), "--version"], { encoding: "utf8", timeout: 10_000 });
    assert.match(result.stdout, /^consequence-rail \d+\.\d+\.\d+/);
  }
});

test("crctl connector check reports pass, failure and a module it cannot use", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "rail-kit-"));
  context.after(() => rmSync(directory, { recursive: true }));
  const crctl = (...args) => spawnSync(process.execPath, [repoPath("cmd", "crctl.js"), "connector", ...args], {
    encoding: "utf8",
    timeout: 20_000,
  });
  const passed = crctl("check", repoPath("examples", "notes-connector.js"));
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /connector_check: pass\n$/);

  const broken = join(directory, "broken.mjs");
  writeFileSync(broken, "export default async () => ({});\n");
  const failed = crctl("check", broken, "--json");
  assert.equal(failed.status, 1);
  assert.equal(JSON.parse(failed.stdout).passed, false);

  const empty = join(directory, "empty.mjs");
  writeFileSync(empty, "export const x = 1;\n");
  assert.equal(JSON.parse(crctl("check", empty).stderr).code, "CONNECTOR_MODULE_INVALID");
  assert.equal(JSON.parse(crctl("check", join(directory, "none.mjs")).stderr).code, "ARTIFACT_NOT_FOUND");
  assert.equal(JSON.parse(crctl("check").stderr).code, "USAGE_INVALID");
});
