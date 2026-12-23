import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { validateSettlementBundle } from "../src/bundle-validation.js";
import { deepClone } from "../src/canonical.js";
import { PLAN_DEMO_ID, buildPlanStepProposal, runPlanDemo, startPlanStep } from "../src/plan-demo.js";
import { assertRequiredFields, repoPath } from "../src/rail-test-helpers.js";
import { demoConnectorTrustedKeys, demoTrustedKeys } from "../src/signing.js";
import { createTicketRuntime } from "../src/ticket-demo.js";
import { verifyBundle } from "../src/verify.js";

const verify = (bundle) => verifyBundle(bundle, {
  trustedKeys: demoTrustedKeys(),
  trustedConnectorKeys: demoConnectorTrustedKeys(),
  requireSemantics: true,
});

function planRuntime() {
  const runtime = createTicketRuntime();
  runtime.rail.openPlan({ plan_id: PLAN_DEMO_ID });
  return runtime;
}

test("halting a plan revokes waiting steps and unwinding undoes held steps last to first", async () => {
  const { summary, runtime } = await runPlanDemo({ mode: "unwind" });
  assert.equal(summary.plan_state, "unwound");
  assert.equal(summary.kill_switch, "PLAN_HALTED");
  assert.deepEqual(summary.unwind_order, [2, 1]);
  assert.deepEqual(summary.steps.map((step) => step.outcome), ["compensated", "compensated", null]);
  assert.equal(summary.steps[2].state, "REVOKED");
  assert.equal(summary.comments_before_halt, 2);
  assert.equal(summary.active_comments, 0);
  assert.equal(summary.execute_calls, 2);
  assert.equal(summary.bundle_verification, "pass");

  const { rail, clock } = runtime;
  assert.throws(() => rail.propose(buildPlanStepProposal(clock, 4, "tkt_plan_4")), { code: "PLAN_CLOSED" });
  assert.throws(() => rail.commitPlan(PLAN_DEMO_ID), { code: "PLAN_CLOSED" });
  const [firstStep] = rail.inspectPlan(PLAN_DEMO_ID).steps;
  const bundle = rail.exportBundle(firstStep.action_id, { profile: "audit" });
  assertRequiredFields("spec/schemas/action-proposal-v0.3.schema.json", bundle.action.proposal);
  assert.deepEqual(bundle.outcome_evidence.map((item) => item.phase ?? "initial"), ["initial", "post-unwind"]);
  const transitions = bundle.events
    .filter((event) => event.event_type === "STATE_TRANSITION")
    .map((event) => event.payload.to_state);
  assert.deepEqual(transitions.slice(-6), ["SATISFIED", "UNWIND_DUE", "REMEDIATING", "REMEDY_VERIFYING", "REMEDIATED", "CLOSED"]);
  const events = rail.planEvents(PLAN_DEMO_ID).map((event) => event.event_type);
  assert.deepEqual(events, [
    "PLAN_OPENED", "PLAN_STEP_ADDED", "PLAN_STEP_ADDED", "PLAN_STEP_ADDED", "PLAN_HALTED",
    "PLAN_UNWIND_STARTED", "PLAN_STEP_UNWOUND", "PLAN_STEP_UNWOUND", "PLAN_UNWOUND",
  ]);
});

test("committing keeps every effect and settles held steps", async () => {
  const { summary, runtime } = await runPlanDemo({ mode: "commit" });
  assert.equal(summary.plan_state, "committed");
  assert.equal(runtime.rail.planEvents(PLAN_DEMO_ID).some(event => event.event_type === "PLAN_HALTED"), false);
  assert.equal(summary.comments_before_halt, null);
  assert.deepEqual(summary.steps.map((step) => step.outcome), ["settled", "settled", "settled"]);
  assert.equal(summary.active_comments, 3);
  assert.equal(summary.bundle_verification, "pass");
});

test("a held step has no receipt until the plan ends", async () => {
  const runtime = planRuntime();
  const actionId = await startPlanStep(runtime, 1);
  const view = runtime.rail.inspect(actionId);
  assert.equal(view.state, "SATISFIED");
  assert.equal(view.plan_held, true);
  assert.equal(view.outcome, null);
  assert.throws(() => runtime.rail.exportBundle(actionId, { profile: "audit" }));
  assert.equal(runtime.connector.recourseStatus(
    runtime.rail.actions.get(actionId).reservation.connector_commitment.reservation_token,
  ).status, "active");
});

test("an undo that does not verify stops the unwind and leaves earlier steps held", async () => {
  const runtime = planRuntime();
  const first = await startPlanStep(runtime, 1);
  const second = await startPlanStep(runtime, 2);
  const remediate = runtime.connector.remediate.bind(runtime.connector);
  runtime.connector.remediate = (proposal, reservation, key) =>
    remediate(proposal, reservation, key, proposal.plan.step === 2 ? "remedy-failure" : "none");
  const plan = await runtime.rail.unwindPlan(PLAN_DEMO_ID);
  assert.equal(plan.state, "unwind_failed");
  assert.deepEqual(plan.steps.map((step) => [step.state, step.outcome, step.held]), [
    ["SATISFIED", null, true],
    ["CLOSED", "disputed", false],
  ]);
  assert.equal(verify(runtime.rail.exportBundle(second, { profile: "audit" })).valid, true);
  const committed = runtime.rail.commitPlan(PLAN_DEMO_ID);
  assert.equal(committed.state, "committed");
  assert.equal(runtime.rail.inspect(first).outcome, "settled");
  assert.equal(verify(runtime.rail.exportBundle(first, { profile: "audit" })).valid, true);
});

const activeComments = ({ connector }) => connector.comments.filter((comment) => comment.status === "active").length;

test("an unwind never claims a plan is undone while a closed step left its effect", async () => {
  for (const { finish, outcome } of [
    {
      // Posted twice, then repaired back to the one intended comment.
      outcome: "compensated",
      finish: async (rail, actionId) => {
        await rail.execute(actionId, { fault: "duplicate" });
        await rail.verifyOutcome(actionId);
        await rail.remediate(actionId);
      },
    },
    {
      outcome: "disputed",
      finish: async (rail, actionId) => {
        await rail.execute(actionId);
        await rail.verifyOutcome(actionId, { fault: "stale-evidence" });
      },
    },
    {
      // The case could not close, so this step has an effect and no receipt.
      outcome: null,
      finish: async (rail, actionId) => {
        await rail.execute(actionId);
        const { recourseStatus } = rail.connector;
        rail.connector.recourseStatus = (token) => ({ reservation_token: token, status: "unknown" });
        await assert.rejects(rail.verifyOutcome(actionId, { fault: "stale-evidence" }), { code: "RECEIPT_UNSUPPORTED" });
        rail.connector.recourseStatus = recourseStatus;
      },
    },
  ]) {
    const runtime = planRuntime();
    const { rail } = runtime;
    await startPlanStep(runtime, 1);
    const second = await startPlanStep(runtime, 2, { run: false });
    await finish(rail, second);
    assert.equal(rail.inspect(second).outcome, outcome);
    const plan = await rail.unwindPlan(PLAN_DEMO_ID);
    assert.equal(plan.state, "unwind_incomplete");
    assert.deepEqual(plan.residual_steps, [2]);
    assert.equal(activeComments(runtime), 1, "step 1 is undone and step 2 is not");
    const last = rail.planEvents(PLAN_DEMO_ID).at(-1);
    assert.equal(last.event_type, "PLAN_UNWIND_INCOMPLETE");
    assert.deepEqual(last.payload.residual_steps, [2]);
  }
});

test("one failed recourse release does not leave a later step runnable", async () => {
  const runtime = planRuntime();
  const { rail, connector } = runtime;
  const first = await startPlanStep(runtime, 1, { run: false });
  const second = await startPlanStep(runtime, 2, { run: false });
  const release = connector.releaseRecourse.bind(connector);
  let calls = 0;
  connector.releaseRecourse = (token) => {
    calls += 1;
    if (calls === 1) throw new Error("connector is down");
    return release(token);
  };
  const plan = rail.haltPlan(PLAN_DEMO_ID);
  assert.deepEqual(plan.steps.map((step) => step.state), ["REVOKED", "REVOKED"]);
  await assert.rejects(rail.execute(second), { code: "PLAN_HALTED" });
  assert.equal(connector.executeCalls, 0);
  const failures = rail.planEvents(PLAN_DEMO_ID).filter((event) => event.event_type === "PLAN_RECOURSE_RELEASE_FAILED");
  assert.deepEqual(failures.map((event) => event.payload), [{ step: 1, action_id: first }]);
  const token = rail.get(second).reservation.connector_commitment.reservation_token;
  assert.equal(connector.recourseStatus(token).status, "released");
});

test("plan membership and the kill switch are enforced at every step", async () => {
  const runtime = createTicketRuntime();
  const { rail, clock } = runtime;
  assert.throws(() => rail.propose(buildPlanStepProposal(clock, 1)), { code: "PLAN_NOT_FOUND" });
  rail.openPlan({ plan_id: PLAN_DEMO_ID });
  assert.throws(() => rail.openPlan({ plan_id: PLAN_DEMO_ID }), { code: "PLAN_EXISTS" });
  assert.throws(() => rail.openPlan({ plan_id: "not a plan" }), { code: "SCHEMA_INVALID" });
  assert.throws(() => rail.propose(buildPlanStepProposal(clock, 2)), { code: "PLAN_STEP_INVALID" });
  const bad = buildPlanStepProposal(clock, 1);
  bad.plan.extra = true;
  assert.throws(() => rail.propose(bad), { code: "SCHEMA_INVALID" });

  const proposed = rail.propose(buildPlanStepProposal(clock, 1));
  const executed = await startPlanStep(runtime, 2, { run: false });
  await rail.execute(executed);
  await assert.rejects(() => rail.unwindPlan(PLAN_DEMO_ID), { code: "PLAN_BUSY" });
  assert.equal(rail.inspectPlan(PLAN_DEMO_ID).state, "halted");
  assert.throws(
    () => rail.authorize(proposed.action_id, { allow: true, policy_id: "p", policy_digest: "A".repeat(43) }),
    { code: "PLAN_HALTED" },
  );
  await rail.verifyOutcome(executed);
  assert.equal(rail.inspect(executed).plan_held, true, "a step that was in flight is held for the unwind");
  const plan = await rail.unwindPlan(PLAN_DEMO_ID);
  assert.equal(plan.state, "unwound");
  assert.deepEqual(plan.steps.map((step) => step.state), ["PROPOSED", "CLOSED"]);
});

test("offline validation checks the plan reference in a v0.3 proposal", async () => {
  const { runtime } = await runPlanDemo({ mode: "commit" });
  const [step] = runtime.rail.inspectPlan(PLAN_DEMO_ID).steps;
  const bundle = runtime.rail.exportBundle(step.action_id, { profile: "audit" });
  for (const mutate of [
    (copy) => { copy.action.proposal.plan.step = 0; },
    (copy) => { copy.action.proposal.plan.plan_id = "x"; },
    (copy) => { copy.action.proposal.plan.extra = 1; },
    (copy) => { copy.action.proposal.plan.unwind_postcondition = { op: "any", clauses: [] }; },
  ]) {
    const copy = deepClone(bundle);
    mutate(copy);
    assert.throws(() => validateSettlementBundle(copy), { code: "BUNDLE_TAMPERED" }, mutate.toString());
  }
});

test("demo find lists both plan modes with the command and result for each", () => {
  const find = (...args) => {
    const result = spawnSync(process.execPath, [repoPath("cmd", "crctl.js"), "demo", "find", ...args], {
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const text = find("plan");
  const { case_count, matches } = JSON.parse(find("PLAN", "--json"));
  assert.equal(case_count, 2);
  for (const [mode, option, state, comments] of [
    ["unwind", "", "unwound", 0],
    ["commit", " --commit", "committed", 3],
  ]) {
    const row = matches.find((match) => match.mode === mode);
    assert.equal(row.command, "node ./cmd/crctl.js demo plan" + option);
    assert.deepEqual(row.expected, { plan_state: state, active_comments: comments });
    assert.equal(row.result, state);
    assert.ok(text.includes("plan / " + mode + " (" + state + ")"));
    assert.ok(text.includes(row.command));
    assert.deepEqual(JSON.parse(find("plan", state, "--json")).matches, [row]);
  }
  assert.equal(JSON.parse(find("plan", "inventory", "--json")).case_count, 0);
});

test("demo find can match the exact result separately from words in the description", () => {
  const search = (...args) => spawnSync(process.execPath, [repoPath("cmd", "crctl.js"), "demo", "find", ...args], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const broad = JSON.parse(search("committed", "--json").stdout);
  assert.ok(broad.matches.some(row => row.purpose.includes("uncommitted")));
  const exact = search("--result", "COMMITTED", "--json");
  assert.equal(exact.status, 0, exact.stderr);
  const { case_count, matches } = JSON.parse(exact.stdout);
  assert.equal(case_count, 1);
  assert.deepEqual(matches, broad.matches.filter(row => row.result === "committed"));
  assert.match(search("plan", "--result=committed").stdout, /plan \/ commit \(committed\)/);
  assert.equal(search("inventory", "--result", "committed").stdout, "0 matching exercises\n");
  assert.equal(search("--result", "commit").stdout, "0 matching exercises\n");
  for (const args of [[], ["--result"], ["plan", "--result", "  "], ["--result", "settled", "--result", "disputed"]]) {
    const bad = search(...args);
    assert.equal(bad.status, 1);
    assert.equal(JSON.parse(bad.stderr).code, "USAGE_INVALID");
  }
});

test("demo find can scope matches to a scenario without matching descriptions", () => {
  const run = (...args) => spawnSync(process.execPath, [repoPath("cmd", "crctl.js"), "demo", ...args], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const ticket = JSON.parse(run("list").stdout).scenarios.find(row => row.name === "ticket");
  const broad = JSON.parse(run("find", "ticket", "--json").stdout);
  assert.ok(broad.matches.some(row => row.scenario === "plan"));
  const exact = run("find", "--scenario", "TiCkEt", "--json");
  assert.equal(exact.status, 0, exact.stderr);
  const { case_count, matches } = JSON.parse(exact.stdout);
  assert.equal(case_count, ticket.faults.length);
  assert.deepEqual(matches.map(row => row.fault), ticket.faults.map(row => row.name));
  assert.ok(matches.every(row => row.scenario === "ticket"));
  assert.equal(run("find", "--scenario=ticket", "--result", "committed").stdout, "0 matching exercises\n");
  assert.match(run("find", "ticket", "--scenario", "plan", "--result", "committed").stdout, /demo plan --commit/);
  for (const args of [["find", "--scenario"], ["find", "--scenario", "  "], ["list", "--scenario", "plan"],
    ["find", "--scenario", "plan", "--scenario", "ticket"]]) {
    const bad = run(...args);
    assert.equal(bad.status, 1);
    assert.equal(JSON.parse(bad.stderr).code, "USAGE_INVALID");
  }
});

test("crctl demo plan runs both modes", () => {
  for (const [args, state] of [[[], "unwound"], [["--commit"], "committed"]]) {
    const result = spawnSync(process.execPath, [repoPath("cmd", "crctl.js"), "demo", "plan", ...args, "--json"], {
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(result.stdout);
    const committed = state === "committed";
    assert.equal(summary.plan_state, state);
    assert.equal(summary.comments_before_halt, committed ? null : 2);
    assert.equal(summary.active_comments, committed ? 3 : 0);
    assert.equal(summary.kill_switch, committed ? null : "PLAN_HALTED");
    assert.deepEqual(summary.unwind_order, committed ? [] : [2, 1]);
    assert.equal(summary.execute_calls, committed ? 3 : 2);
    assert.equal(summary.remedy_calls, committed ? 0 : 2);
  }
});

test("exact fault isolates duplicate exercises across the catalog", () => {
  const run = (...args) => spawnSync(process.execPath, [repoPath("cmd", "crctl.js"), "demo", "find", ...args],
    { encoding: "utf8", timeout: 10_000 });
  const exact = JSON.parse(run("--fault", "DUPLICATE", "--json").stdout);
  assert.deepEqual(exact.matches.map(row => row.scenario), ["refund", "inventory", "ticket"]);
  assert.equal(exact.case_count, 3);
  assert.ok(exact.matches.every(row => row.fault === "duplicate"));
  assert.match(run("--scenario", "ticket", "--fault=duplicate", "--result", "compensated").stdout, /1 matching exercises/);
  assert.equal(run("refund", "--fault", "duplicate", "--scenario", "recovery-preflight").stdout, "0 matching exercises\n");
  assert.equal(run("--fault", "dup").stdout, "0 matching exercises\n");
  assert.equal(run("--fault", "  ").status, 1);
});

test("plan comparison matches both standalone runs and preserves each step", () => {
  const run = (...args) => spawnSync(process.execPath, [repoPath("cmd", "crctl.js"), "demo", "plan", ...args],
    { encoding: "utf8", timeout: 10_000 });
  const report = JSON.parse(run("--compare", "--json").stdout);
  assert.deepEqual(report.unwind, JSON.parse(run("--json").stdout));
  assert.deepEqual(report.commit, JSON.parse(run("--commit", "--json").stdout));
  assert.equal(report.additional_comments_if_committed, 3);
  assert.deepEqual(report.steps.map(row => [row.step, row.unwind.state, row.commit.state]),
    [[1, "CLOSED", "CLOSED"], [2, "CLOSED", "CLOSED"], [3, "REVOKED", "CLOSED"]]);
  assert.match(run("--compare").stdout, /active_comments \| 0 \| 3/);
  assert.equal(run("--compare", "--commit").status, 1);
});
