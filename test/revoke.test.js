// Withdrawing a single admitted action, and the one-call lifecycle helper.

import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { buildRefundProposal, buildRefundReservation, createDemoRuntime } from "../src/demo.js";
import { digest } from "../src/canonical.js";
import { createReferenceServer } from "../src/http-server.js";
import { ConsequenceRail } from "../src/rail.js";
import { postJson } from "../src/rail-test-helpers.js";
import { runAction } from "../src/run-action.js";
import { createDemoSigner, demoConnectorTrustedKeys, demoTrustedKeys } from "../src/signing.js";
import { buildTicketProposal, buildTicketReservation, createTicketRuntime } from "../src/ticket-demo.js";
import { verifyBundle } from "../src/verify.js";

const ALLOW = Object.freeze({ allow: true, policy_id: "test/v1", policy_digest: digest({ test: true }) });

function ticketAction(runtime) {
  const proposal = buildTicketProposal(runtime.clock);
  const proposed = runtime.rail.propose(proposal);
  return { proposal, id: proposed.action_id, reservation: buildTicketReservation(proposed.action_digest, proposal) };
}

const recourseOf = ({ rail, connector }, id) =>
  connector.recourseStatus(rail.get(id).reservation.connector_commitment.reservation_token).status;

test("revoke withdraws an admitted action at every stage before execution", async () => {
  const stages = ["authorize", "reserve", "permit"];
  for (const stage of stages) {
    const runtime = createTicketRuntime();
    const { rail, connector } = runtime;
    const { id, reservation } = ticketAction(runtime);
    assert.throws(() => rail.revoke(id), { code: "ILLEGAL_TRANSITION" });
    rail.authorize(id, ALLOW);
    if (stage !== "authorize") {
      rail.reserveRecourse(id, reservation);
      await rail.simulate(id);
    }
    if (stage === "permit") rail.issuePermit(id);
    assert.equal(rail.revoke(id, { reason: "CUSTOMER_WITHDREW" }).state, "REVOKED", stage);
    if (stage !== "authorize") assert.equal(recourseOf(runtime, id), "released");
    await assert.rejects(rail.execute(id), { code: "ILLEGAL_TRANSITION" });
    assert.throws(() => rail.revoke(id), { code: "ILLEGAL_TRANSITION" });
    assert.equal(connector.executeCalls, 0);
    const transition = rail.eventStore.list(id).filter((event) => event.event_type === "STATE_TRANSITION").at(-1);
    assert.equal(transition.payload.to_state, "REVOKED");
    assert.equal(transition.payload.reason_code, "CUSTOMER_WITHDREW");
  }
});

test("revoke refuses an action that reached the connector, and bad options", async () => {
  const runtime = createTicketRuntime();
  const { rail } = runtime;
  const { id, reservation } = ticketAction(runtime);
  rail.authorize(id, ALLOW);
  for (const options of [{ reason: "lower case" }, { reason: 7 }, { why: "X" }]) {
    assert.throws(() => rail.revoke(id, options), { code: "SCHEMA_INVALID" });
  }
  rail.reserveRecourse(id, reservation);
  await rail.simulate(id);
  rail.issuePermit(id);
  await rail.execute(id);
  assert.throws(() => rail.revoke(id), { code: "ILLEGAL_TRANSITION" });
  assert.equal((await rail.verifyOutcome(id)).outcome, "settled");
});

test("a revoked action stays revoked when the connector cannot release its recourse", async () => {
  const runtime = createTicketRuntime();
  const { rail, connector } = runtime;
  const { id, reservation } = ticketAction(runtime);
  rail.authorize(id, ALLOW);
  rail.reserveRecourse(id, reservation);
  connector.releaseRecourse = () => { throw new Error("connector is down"); };
  assert.throws(() => rail.revoke(id), { code: "RECOURSE_RELEASE_FAILED" });
  assert.equal(rail.inspect(id).state, "REVOKED");
});

test("a dry run that finishes after the permit is refused and the bundle still verifies", async () => {
  const runtime = createTicketRuntime();
  const { rail } = runtime;
  rail.requireSimulation = false;
  const { id, reservation } = ticketAction(runtime);
  rail.authorize(id, ALLOW);
  rail.reserveRecourse(id, reservation);
  const late = rail.simulate(id);
  rail.issuePermit(id);
  await assert.rejects(late, { code: "ILLEGAL_TRANSITION" });
  await rail.execute(id);
  await rail.verifyOutcome(id);
  assert.equal(verifyBundle(rail.exportBundle(id, { profile: "audit" }), {
    trustedKeys: demoTrustedKeys(),
    trustedConnectorKeys: demoConnectorTrustedKeys(),
    requireSemantics: true,
  }).valid, true);
});

test("requireSimulation refuses a value that is not boolean", () => {
  const { connector, clock } = createTicketRuntime();
  assert.throws(() => new ConsequenceRail({
    signer: createDemoSigner(),
    clock,
    connector,
    connectorTrustedKeys: connector.trustedKeys(),
    requireSimulation: "yes",
  }), { code: "CONFIG_INVALID" });
});

test("the sidecar revokes an action and reports a duplicate proposal as a conflict", async (context) => {
  const runtime = createDemoRuntime();
  const server = createReferenceServer({ runtime });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/v0/actions`;
  const proposal = buildRefundProposal(runtime.clock);
  const proposed = await postJson(base, proposal, 201);
  assert.equal((await postJson(base, proposal, 409)).code, "ACTION_EXISTS");
  const action = `${base}/${proposed.action_id}`;
  await postJson(`${action}/revoke`, {}, 409);
  await postJson(`${action}/authorize`, ALLOW, 200);
  await postJson(`${action}/recourse`, buildRefundReservation(proposed.action_digest, proposal), 200);
  await postJson(`${action}/revoke`, { reason: "bad reason" }, 422);
  assert.equal((await postJson(`${action}/revoke`, { reason: "OPERATOR_REVOKED" }, 200)).state, "REVOKED");
  assert.equal((await postJson(`${action}/permit`, {}, 409)).code, "ILLEGAL_TRANSITION");
  assert.equal(recourseOf(runtime, proposed.action_id), "released");
});

test("runAction takes one proposal to its outcome", async () => {
  for (const [fault, state, outcome, remedies] of [
    ["none", "CLOSED", "settled", 0],
    ["duplicate", "CLOSED", "compensated", 1],
    ["lost-response-after-commit", "CLOSED", "settled", 0],
    ["lost-response-before-commit", "FAILED", null, 0],
  ]) {
    const { rail, clock, connector } = createTicketRuntime();
    const proposal = buildTicketProposal(clock);
    const view = await runAction(rail, {
      proposal,
      authorize: async ({ action_digest: actionDigest }) => {
        assert.equal(actionDigest, digest(proposal));
        return ALLOW;
      },
      reservation: (seen, actionDigest) => buildTicketReservation(actionDigest, seen),
      executeOptions: { fault },
    });
    assert.deepEqual([view.state, view.outcome, connector.remedyCalls], [state, outcome, remedies], fault);
    assert.equal(connector.executeCalls, 1, fault);
    assert.equal(view.receipt_digest === null, outcome === null, fault);
  }
});

test("runAction stops at a denial and withdraws an action it could not admit", async () => {
  const denied = createTicketRuntime();
  const view = await runAction(denied.rail, {
    proposal: buildTicketProposal(denied.clock),
    authorize: { ...ALLOW, allow: false },
    reservation: {},
  });
  assert.equal(view.state, "DENIED");
  assert.equal(denied.connector.reserveRecourseCalls, 0);

  const refused = createTicketRuntime();
  refused.connector.simulate = () => { throw new Error("dry run unavailable"); };
  const proposal = buildTicketProposal(refused.clock);
  await assert.rejects(runAction(refused.rail, {
    proposal,
    authorize: ALLOW,
    reservation: (seen, actionDigest) => buildTicketReservation(actionDigest, seen),
  }));
  const [id] = refused.rail.actions.keys();
  assert.equal(refused.rail.inspect(id).state, "REVOKED");
  assert.equal(recourseOf(refused, id), "released");
  assert.equal(refused.connector.executeCalls, 0);
  await assert.rejects(runAction(refused.rail, { proposal }), { code: "CONFIG_INVALID" });
});
