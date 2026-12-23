// Drive one action through the whole lifecycle with a single call. The rail's
// own methods stay separate, so a policy system or a drill can act between
// them; most integrations only need this path. It never retries a connector
// call: an ambiguous execution or remedy is resolved once through status.

import { digest } from "./canonical.js";
import { RailError } from "./errors.js";

const REVOCABLE_STATES = new Set(["AUTHORIZED", "RECOURSE_RESERVED", "PERMITTED"]);

/**
 * After a refusal between authorization and execution, withdraw the action so
 * its reserved recourse is released now instead of at expiry.
 *
 * PERMIT_USED is the exception. It means another rail already spent this
 * permit, and that rail may still need the same reservation for its remedy.
 */
function withdrawUnexecuted(rail, actionId, error) {
  if (error?.code === "PERMIT_USED") return;
  const view = rail.inspect(actionId);
  if (view.permit_uses > 0 || !REVOCABLE_STATES.has(view.state)) return;
  try {
    rail.revoke(actionId, { reason: "ADMISSION_REFUSED" });
  } catch {
    // The refusal the caller sees must stay the original one.
  }
}

/**
 * Take an AUTHORIZED action to its end: reserve, dry run when the rail
 * requires one, permit, execute, verify, and run the reserved remedy on a
 * breach. Returns the outcome with the receipt digest.
 *
 * @param {import("./rail-class.js").ConsequenceRail} rail
 * @param {string} actionId
 * @param {object} options
 * @param {object|Function} options.reservation The recourse reservation
 *   request, or a function (proposal, action_digest) that returns it.
 * @param {object} [options.executeOptions] Passed to rail.execute (tests).
 */
export async function completeAction(rail, actionId, { reservation, executeOptions = {} } = {}) {
  try {
    const { proposal, action_digest: actionDigest } = rail.get(actionId);
    rail.reserveRecourse(actionId, typeof reservation === "function"
      ? reservation(structuredClone(proposal), actionDigest)
      : { action_digest: actionDigest, ...reservation });
    if (rail.requireSimulation) await rail.simulate(actionId);
    rail.issuePermit(actionId);
    await rail.execute(actionId, executeOptions);
  } catch (error) {
    withdrawUnexecuted(rail, actionId, error);
    throw error;
  }
  return finishAction(rail, actionId);
}

/**
 * Take an executed action to its end. Call it again later for an action that
 * was left in UNKNOWN or REMEDY_UNKNOWN because the connector's status could
 * not be read: the target is asked again, and nothing is executed twice.
 *
 * @param {import("./rail-class.js").ConsequenceRail} rail
 * @param {string} actionId
 */
export async function finishAction(rail, actionId) {
  if (rail.inspect(actionId).state === "UNKNOWN" && !(await readable(() => rail.reconcile(actionId)))) {
    return outcomeView(rail, actionId);
  }
  if (rail.inspect(actionId).state === "EXECUTED") await rail.verifyOutcome(actionId);
  if (rail.inspect(actionId).state === "REMEDY_DUE") await rail.remediate(actionId);
  if (rail.inspect(actionId).state === "REMEDY_UNKNOWN") await readable(() => rail.reconcileRemedy(actionId));
  return outcomeView(rail, actionId);
}

/** A status that cannot be read leaves the action open. That is not a failure. */
async function readable(reconcile) {
  try {
    await reconcile();
    return true;
  } catch {
    return false;
  }
}

function outcomeView(rail, actionId) {
  const view = rail.inspect(actionId);
  return {
    ...view,
    receipt_digest: view.outcome
      ? digest(rail.exportBundle(actionId, { profile: "receipt" }).settlement_receipt)
      : null,
  };
}

/**
 * Propose, authorize and complete one action.
 *
 * @param {import("./rail-class.js").ConsequenceRail} rail
 * @param {object} options
 * @param {object} options.proposal An ActionProposal.
 * @param {object|Function} options.authorize A decision, or a function that
 *   receives { proposal, action_digest } and returns one. It may be async.
 * @param {object|Function} options.reservation A reservation request, or a
 *   function that receives (proposal, action_digest) and returns one.
 * @param {object} [options.executeOptions] Passed to rail.execute (tests).
 * @returns {Promise<object>} The final action view, plus receipt_digest. A
 *   denied action returns with state DENIED and no outcome.
 */
export async function runAction(rail, { proposal, authorize, reservation, executeOptions } = {}) {
  if (authorize === undefined || reservation === undefined) {
    throw new RailError("CONFIG_INVALID", "runAction needs proposal, authorize and reservation.");
  }
  const { action_id: actionId, action_digest: actionDigest } = rail.propose(proposal);
  const decision = typeof authorize === "function"
    ? await authorize({ proposal: structuredClone(proposal), action_digest: actionDigest })
    : authorize;
  const decided = rail.authorize(actionId, decision);
  if (decided.state === "DENIED") return { ...decided, receipt_digest: null };
  return completeAction(rail, actionId, { reservation, executeOptions });
}
