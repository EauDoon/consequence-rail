// Conformance check for a custom connector. Each check builds a fresh target
// through the caller's harness, drives real actions through a real rail with
// one injected fault, and looks at the outcome, the target and the evidence
// bundle. It performs and undoes real effects on whatever the harness
// returns, so the harness must point at a scratch target.

import { digest } from "./canonical.js";
import { SystemClock } from "./clock.js";
import { RailError } from "./errors.js";
import { completeAction, finishAction, runAction } from "./run-action.js";
import { ConsequenceRail } from "./rail.js";
import { createDemoSigner, demoTrustedKeys } from "./signing.js";
import { verifyBundle } from "./verify.js";

const PLAN_ID = "plan_connector_check";
const AUTHORIZE = Object.freeze({
  allow: true,
  policy_id: "connector-check/v1",
  policy_digest: digest({ purpose: "connector conformance check" }),
});

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function railFor(connector, clock, { requireSimulation = typeof connector.simulate === "function" } = {}) {
  return new ConsequenceRail({
    signer: createDemoSigner(),
    clock,
    connector,
    connectorTrustedKeys: connector.trustedKeys(),
    actionClasses: [connector.actionClass],
    requireSimulation,
  });
}

function expectBundle(rail, connector, actionId) {
  const bundle = rail.exportBundle(actionId, { profile: "audit" });
  verifyBundle(bundle, {
    trustedKeys: demoTrustedKeys(),
    trustedConnectorKeys: connector.trustedKeys(),
    requireSemantics: true,
  });
}

const found = async (target, key) =>
  (await target.connector.definition.find({ resource_id: target.resource_id, parameters: target.parameters, key })).effect;

const requestFor = (target, key, extra = {}) => ({
  resource_id: target.resource_id,
  parameters: structuredClone(target.parameters),
  subject: { type: "agent", id: "connector-check" },
  idempotency_key: key,
  ...extra,
});

async function run(target, rail, key, fault = "none") {
  return runAction(rail, {
    ...target.connector.action(requestFor(target, key)),
    authorize: AUTHORIZE,
    executeOptions: { fault },
  });
}

const CHECKS = [
  ["settles", "A normal call settles and its evidence bundle verifies", async (target, rail) => {
    expect(await found(target, "check-1") === "absent", "find must report absent before the call.");
    const view = await run(target, rail, "check-1");
    expect(view.outcome === "settled", `Expected settled, got ${view.outcome ?? view.state}.`);
    expect(await found(target, "check-1") === "present", "find must report present after the call.");
    expectBundle(rail, target.connector, view.action_id);
  }],
  ["predicts", "The dry run changes nothing", async (target, rail) => {
    if (!target.connector.simulate) return "The definition has no predict function.";
    const request = target.connector.action(requestFor(target, "check-1"));
    const { action_id: id, action_digest: actionDigest } = rail.propose(request.proposal);
    rail.authorize(id, AUTHORIZE);
    rail.reserveRecourse(id, request.reservation(request.proposal, actionDigest));
    await rail.simulate(id);
    rail.revoke(id);
    expect(await found(target, "check-1") === "absent", "The dry run left an effect on the target.");
    return undefined;
  }],
  ["repairs-duplicate", "A duplicated effect is repaired within the reserved remedy", async (target, rail) => {
    const view = await run(target, rail, "check-1", "duplicate");
    if (view.outcome === "settled") {
      // Either the target ignored the second write, or observe missed it.
      // Only a count that does not come from the connector can tell.
      expect(
        typeof target.count === "function",
        "Two calls settled without a remedy. If observe should have seen a duplicate, fix it. If the target ignores a repeated key, return count(key) from the harness to show that.",
      );
      const count = await target.count("check-1");
      expect(count === 1, `Two calls settled, but the target holds ${count} effects.`);
    } else {
      expect(view.outcome === "compensated", `Expected compensated, got ${view.outcome ?? view.state}.`);
    }
    expect(await found(target, "check-1") === "present", "The repair removed the approved effect as well.");
    expectBundle(rail, target.connector, view.action_id);
  }],
  ["survives-lost-response", "A lost response is resolved by find, without a second call", async (target, rail) => {
    const view = await run(target, rail, "check-1", "lost-response-after-commit");
    expect(view.outcome === "settled", `Expected settled, got ${view.outcome ?? view.state}.`);
    expect(target.connector.performCalls === 1, "perform ran more than once.");
    expectBundle(rail, target.connector, view.action_id);
  }],
  ["survives-lost-remedy", "A remedy whose response is lost is confirmed by observe", async (target, rail) => {
    const request = target.connector.action(requestFor(target, "check-1"));
    const { action_id: id, action_digest: actionDigest } = rail.propose(request.proposal);
    rail.authorize(id, AUTHORIZE);
    rail.reserveRecourse(id, request.reservation(request.proposal, actionDigest));
    if (rail.requireSimulation) await rail.simulate(id);
    rail.issuePermit(id);
    await rail.execute(id, { fault: "duplicate" });
    if ((await rail.verifyOutcome(id)).state !== "REMEDY_DUE") return "The duplicated effect left nothing to repair.";
    await rail.remediate(id, { fault: "remedy-lost-response-after-commit" });
    const view = await finishAction(rail, id);
    expect(view.outcome === "compensated", `Expected compensated, got ${view.outcome ?? view.state}.`);
    expectBundle(rail, target.connector, id);
    return undefined;
  }],
  ["reports-no-effect", "A call that never started ends as no effect", async (target, rail) => {
    const view = await run(target, rail, "check-1", "lost-response-before-commit");
    expect(view.state === "FAILED", `Expected FAILED, got ${view.outcome ?? view.state}.`);
    expect(await found(target, "check-1") === "absent", "An effect exists although perform did not run.");
  }],
  ["refuses-reused-key", "A key that already has an effect is refused after a restart", async (target, rail, { clock }) => {
    await run(target, rail, "check-1");
    // New maps, same target: what a restarted process sees.
    const { connector } = target;
    connector.executions.clear();
    // Without a dry run, so that the connector itself has to refuse. A predict
    // that reads the target would already see the earlier effect.
    const restarted = railFor(connector, clock, { requireSimulation: false });
    const request = connector.action(requestFor(target, "check-1", { ttl_seconds: 121 }));
    const calls = connector.performCalls;
    let code = null;
    try {
      await runAction(restarted, { ...request, authorize: AUTHORIZE });
    } catch (error) {
      code = error?.code;
    }
    expect(code === "IDEMPOTENCY_CONFLICT", `Expected IDEMPOTENCY_CONFLICT, got ${code ?? "a second run"}.`);
    expect(connector.performCalls === calls, "perform ran again for a used key.");
  }],
  ["unwinds", "A plan unwind removes the effect", async (target, rail) => {
    if (!target.connector.definition.unwind_postcondition) return "The definition has no unwind_postcondition.";
    rail.openPlan({ plan_id: PLAN_ID });
    const request = target.connector.action(requestFor(target, "check-1", { plan: { plan_id: PLAN_ID, step: 1 } }));
    const { action_id: id } = rail.propose(request.proposal);
    rail.authorize(id, AUTHORIZE);
    await completeAction(rail, id, { reservation: request.reservation });
    const plan = await rail.unwindPlan(PLAN_ID);
    expect(plan.state === "unwound", `Expected unwound, got ${plan.state}.`);
    expect(await found(target, "check-1") === "absent", "The effect is still on the target after the unwind.");
    expectBundle(rail, target.connector, id);
    return undefined;
  }],
];

/**
 * @param {Function} createHarness Async ({ clock, syntheticFaults }) =>
 *   { connector, resource_id, parameters, count?, cleanup? }. It is called
 *   once for each check and must return a fresh scratch target. Pass
 *   syntheticFaults on to defineConnector. count(key) reads the number of
 *   effects under a key; it is needed when the target ignores repeated keys.
 * @returns {Promise<{ passed: boolean, checks: object[] }>}
 */
export async function checkConnector(createHarness, { clock = new SystemClock() } = {}) {
  if (typeof createHarness !== "function") {
    throw new RailError("CONFIG_INVALID", "A connector check needs a harness function.");
  }
  const checks = [];
  for (const [id, title, check] of CHECKS) {
    let target;
    let result;
    try {
      target = await createHarness({ clock, syntheticFaults: true });
      if (typeof target?.connector?.definition?.find !== "function") {
        throw new Error("The harness must return { connector, resource_id, parameters } with a connector from defineConnector.");
      }
      const skipped = await check(target, railFor(target.connector, clock), { clock });
      result = skipped ? { status: "skipped", detail: skipped } : { status: "passed" };
    } catch (error) {
      result = { status: "failed", detail: error?.code ? `${error.code}: ${error.message}` : String(error?.message ?? error) };
    }
    try {
      await target?.cleanup?.();
    } catch (error) {
      result = { status: "failed", detail: `cleanup failed: ${error?.message ?? error}` };
    }
    checks.push({ id, title, ...result });
  }
  return { passed: checks.every((item) => item.status !== "failed"), checks };
}
