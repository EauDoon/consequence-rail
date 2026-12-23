import { isDeepStrictEqual } from "node:util";
import { digest } from "./canonical.js";
import { MAX_BATCH_FILES, verifyArtifactFiles } from "./batch.js";
import { expectedActions, isDigest, reconcileObservations } from "./reconciliation.js";
import { ASSURANCE_MODES } from "./rail-state.js";
import { RailError } from "./errors.js";

export const CASE_FORMAT = "rail-operator-case/v2";
export const MAX_REVISIONS = 512;
const attention = ["disputed_outcome", "compensation_recorded", "bypass_possible", "ambiguous_history", "semantics_not_checked"];

export function insist(test, message, code = "CASE_INVALID") {
  if (!test) throw new RailError(code, message);
}
function fields(object, names) {
  insist(object && typeof object === "object" && !Array.isArray(object) &&
    Object.keys(object).length === names.length && names.every(key => Object.hasOwn(object, key)),
  "Case record has missing or unsupported fields.");
}
function label(value) {
  insist(typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value),
    "Case and operator labels must be 1 to 64 ASCII letters, digits, dots, underscores or hyphens.");
}
function rationale(value) {
  insist(typeof value === "string" && value.trim().length > 0 && value.length <= 500 &&
    !/[\p{Cc}\p{Cf}]/u.test(value), "A rationale of 1 to 500 printable characters is required.");
}
function trustProfile(value) {
  fields(value, ["trust_profile", "trust_config_digest"]);
  insist(["public_demo_keys_only", "caller_supplied_keys"].includes(value.trust_profile) &&
    isDigest(value.trust_config_digest), "Invalid case trust profile.");
}

const validFields = ["valid", "action_digest", "bundle_digest", "receipt_digest", "outcome",
  "profile", "assurance_mode", "attention_reasons"];
/** Strip file names, source IDs, and raw evidence at the point of intake. */
export function verifyObservations(files, trust) {
  if (!files.length) return [];
  return verifyArtifactFiles(files, { ...trust, allowReceiptProfile: true }).results.map(row => row.valid
    ? Object.fromEntries(validFields.map(key => [key, row[key]])) : { valid: false, code: row.code });
}
function validateObservations(rows) {
  insist(Array.isArray(rows) && rows.length <= MAX_BATCH_FILES, "Invalid case observation count.");
  for (const row of rows) {
    fields(row, row?.valid === true ? validFields : ["valid", "code"]);
    if (row.valid === false) {
      insist(typeof row.code === "string" && /^[A-Z][A-Z0-9_]{0,80}$/.test(row.code), "Invalid verification failure code.");
      continue;
    }
    insist(row.valid === true && [row.action_digest, row.bundle_digest, row.receipt_digest].every(isDigest) &&
      ["settled", "compensated", "disputed"].includes(row.outcome) && ["receipt", "audit"].includes(row.profile) &&
      ASSURANCE_MODES.includes(row.assurance_mode) && Array.isArray(row.attention_reasons) &&
      row.attention_reasons.length <= attention.length && row.attention_reasons.every(r => attention.includes(r)) &&
      new Set(row.attention_reasons).size === row.attention_reasons.length, "Invalid verified settlement observation.");
  }
}

// Retain one pair of competing signed receipts per expected action. Two are sufficient
// to prove disagreement and cap the storage needed by a successor case.
function observeReceipt(state, action, receipt) {
  if (!state.receipts.has(action)) return;
  const seen = state.receipts.get(action);
  if (seen.size < 2) seen.add(receipt);
}
export function receiptMemory(state) {
  return [...state.receipts].filter(([, seen]) => seen.size).map(([action_digest, seen]) =>
    ({ action_digest, receipt_digests: [...seen].sort() }));
}
function rescan(state, rows) {
  validateObservations(rows);
  const report = reconcileObservations(state.manifest, rows);
  const issues = new Map(), previous = state.issues;
  const delta = { opened: [], changed: [], retained: [], cleared: [] };
  const evidence = new Map();
  for (const row of rows.filter(row => row.valid)) {
    if (!evidence.has(row.action_digest)) evidence.set(row.action_digest, new Set());
    evidence.get(row.action_digest).add(row.bundle_digest);
    observeReceipt(state, row.action_digest, row.receipt_digest);
  }
  function observe(action, reason, blocking, input = null) {
    const id = "ex-" + digest([action, reason, input]);
    const basis = digest([state.manifest_digest, state.trust, action, reason, [...(evidence.get(action) ?? [])].sort(), input]);
    const old = previous.get(id);
    if (old?.basis === basis) {
      issues.set(id, old);
      delta.retained.push(id);
      return;
    }
    issues.set(id, { id, reason, action_digest: action, input_index: input, basis, blocking,
      owner: null, status: "open", proposal: null, decision: null });
    delta[old ? "changed" : "opened"].push(id);
  }
  for (const row of report.actions) {
    const reasons = new Set(row.reasons);
    const known = state.receipts.get(row.action_digest);
    if (known.size > 1) reasons.add("conflicting_receipts");
    for (const reason of reasons) {
      observe(row.action_digest, reason, true);
      if (reason === "conflicting_receipts") {
        issues.get("ex-" + digest([row.action_digest, reason, null])).observed_receipts = [...known].sort();
      }
    }
    for (const reason of row.attention_reasons) observe(row.action_digest, reason, false);
  }
  for (const action of report.unexpected_actions) observe(action, "unexpected_action", true);
  for (const input of report.invalid_inputs) observe(null, "invalid_input_" + input.code, true, input.index);
  for (const id of previous.keys()) if (!issues.has(id)) delta.cleared.push(id);
  state.issues = issues;
  state.delta = delta;
  state.report = report;
  state.snapshot_digest = digest(rows);
  state.scan_count++;
  state.needs_scan = false;
}

function activeIssue(state, id) {
  const issue = state.issues.get(id);
  insist(issue, "Exception is absent from the current scan.", "CASE_ISSUE_MISSING");
  return issue;
}
export function readyToClose(state) {
  return state.phase === "open" && !state.needs_scan && state.report?.reconciled === true &&
    [...state.issues.values()].every(row => !row.blocking && row.status === "approved");
}

export function freshState() {
  return { head: null, revision: 0, phase: "new", issues: new Map(), scan_count: 0, needs_scan: true,
    delta: null, report: null, snapshot_digest: null, closeout: null };
}

export function makeRecord(state, type, actor, data) {
  const event = { revision: state.revision + 1, previous: state.head, at: new Date().toISOString(), actor, type, data };
  return { event, hash: digest(event) };
}

/** Replay the same transition rules on append, open, export and restore. */
export function applyRecord(state, record) {
  fields(record, ["event", "hash"]);
  const { event, hash } = record;
  fields(event, ["revision", "previous", "at", "actor", "type", "data"]);
  insist(event.revision === state.revision + 1 && event.revision <= MAX_REVISIONS &&
    event.previous === state.head && hash === digest(event), "Case journal continuity or digest failed.", "CASE_INTEGRITY");
  label(event.actor);
  insist(typeof event.at === "string" && Number.isFinite(Date.parse(event.at)) &&
    new Date(event.at).toISOString() === event.at, "Invalid case event time.");
  const { type, data, actor } = event;
  if (state.phase === "new") {
    insist(type === "open", "Case journal must start with registration.");
    const linked = data && Object.hasOwn(data, "predecessor_head");
    fields(data, linked ? ["case_id", "manifest", "trust", "predecessor_head", "prior_receipts"] : ["case_id", "manifest", "trust"]);
    if (linked) insist(isDigest(data.predecessor_head), "Invalid predecessor case head.");
    state.predecessor_head = data.predecessor_head ?? null;
    label(data.case_id);
    trustProfile(data.trust);
    state.manifest = expectedActions(data.manifest);
    state.manifest_digest = digest(state.manifest);
    state.receipts = new Map(state.manifest.actions.map(row => [row.action_digest, new Set()]));
    if (linked) {
      insist(Array.isArray(data.prior_receipts) && data.prior_receipts.length <= state.receipts.size,
        "Invalid predecessor receipt inventory.");
      for (const row of data.prior_receipts) {
        fields(row, ["action_digest", "receipt_digests"]);
        insist(state.receipts.has(row.action_digest) && state.receipts.get(row.action_digest).size === 0 &&
          Array.isArray(row.receipt_digests) && row.receipt_digests.length >= 1 && row.receipt_digests.length <= 2 &&
          row.receipt_digests.every(isDigest) && new Set(row.receipt_digests).size === row.receipt_digests.length,
          "Invalid predecessor receipt commitments.");
        for (const receipt of row.receipt_digests) observeReceipt(state, row.action_digest, receipt);
      }
    }
    state.case_id = data.case_id;
    state.trust = data.trust;
    state.phase = "open";
  } else if (type === "reopen") {
    fields(data, ["reason"]);
    rationale(data.reason);
    insist(state.phase === "closed", "Only a closed case can be reopened.");
    state.phase = "open";
    state.needs_scan = true;
    state.closeout = null;
  } else {
    insist(state.phase === "open", "Reopen the case before changing it.", "CASE_CLOSED");
    applyOpenEvent(state, type, actor, data);
  }
  state.revision = event.revision;
  state.head = hash;
}

function applyOpenEvent(state, type, actor, data) {
  switch (type) {
    case "scan":
      fields(data, ["observations", "trust"]);
      insist(digest(data.trust) === digest(state.trust), "Scan trust differs from the registered trust.", "CASE_TRUST_MISMATCH");
      rescan(state, data.observations);
      return;
    case "assign": {
      fields(data, ["issue", "owner"]);
      label(data.owner);
      const issue = activeIssue(state, data.issue);
      issue.owner = data.owner;
      issue.status = "assigned";
      issue.proposal = null;
      issue.decision = null;
      return;
    }
    case "propose": {
      fields(data, ["issue", "evidence_digest", "reason"]);
      rationale(data.reason);
      insist(isDigest(data.evidence_digest), "An evidence document digest is required.");
      const issue = activeIssue(state, data.issue);
      insist(!issue.blocking, "This defect requires corrected inputs and a new scan.", "CASE_CORRECTION_REQUIRED");
      insist(["assigned", "rejected"].includes(issue.status) && issue.owner === actor,
        "The assigned owner must submit the disposition.", "CASE_OWNER_REQUIRED");
      issue.proposal = { actor, basis: issue.basis, evidence_digest: data.evidence_digest, reason: data.reason };
      issue.decision = null;
      issue.status = "proposed";
      return;
    }
    case "decide": {
      fields(data, ["issue", "decision", "reason"]);
      rationale(data.reason);
      const issue = activeIssue(state, data.issue);
      insist(issue.status === "proposed" && ["approve", "reject"].includes(data.decision), "Decision requires a pending disposition.");
      insist(issue.proposal.actor.toLowerCase() !== actor.toLowerCase(), "A different reviewer label is required.", "CASE_REVIEWER_REQUIRED");
      issue.decision = { actor, decision: data.decision, reason: data.reason };
      issue.status = data.decision === "approve" ? "approved" : "rejected";
      return;
    }
    case "close":
      fields(data, ["reason"]);
      rationale(data.reason);
      insist(readyToClose(state), "Closeout requires a current matching scan and approval for every attention exception.", "CASE_NOT_READY");
      state.phase = "closed";
      state.closeout = { case_id: state.case_id, actor, reason: data.reason, snapshot_digest: state.snapshot_digest,
        manifest_digest: state.manifest_digest, verified_inputs: state.report.verified_input_count,
        dispositions: [...state.issues.values()].map(({ id, basis, proposal, decision }) => ({ id, basis, proposal, decision })) };
      return;
    default:
      throw new RailError("CASE_INVALID", "Unsupported case transition.");
  }
}

export function caseStatus(state) {
  return { case_id: state.case_id, phase: state.phase, head: state.head, revision: state.revision, trust: state.trust,
    manifest_digest: state.manifest_digest, snapshot_digest: state.snapshot_digest, scan_count: state.scan_count,
    revisions_remaining: MAX_REVISIONS - state.revision, predecessor_head: state.predecessor_head,
    open_issues: [...state.issues.values()].filter(row => row.status !== "approved").length,
    ready_to_close: readyToClose(state), closeout: state.closeout };
}
export function caseQueue(state) {
  const issues = [...state.issues.values()].sort((a, b) =>
    Number(b.blocking) - Number(a.blocking) || Number(a.status === "approved") - Number(b.status === "approved") ||
    a.id.localeCompare(b.id, "en"));
  return { ...caseStatus(state), issues, delta: state.delta, reconciliation: state.report };
}

function issueSummary({ id, reason, blocking, owner, status }) {
  return { id, reason, blocking, owner, status };
}

function changesSince({ events, state }, value) {
  const revision = Number(value);
  insist(/^[1-9][0-9]*$/.test(value) && revision <= state.revision,
    "Choose a recorded revision of this case.");
  const before = freshState();
  for (const record of events.slice(0, revision)) applyRecord(before, record);
  const result = { from_revision: revision, from_head: before.head, to_revision: state.revision,
    opened: [], cleared: [], updated: [], unchanged_count: 0 };
  for (const issue of caseQueue(before).issues) {
    if (!state.issues.has(issue.id)) result.cleared.push(issueSummary(issue));
  }
  for (const issue of caseQueue(state).issues) {
    const old = before.issues.get(issue.id);
    if (!old) {
      result.opened.push(issueSummary(issue));
      continue;
    }
    const keys = new Set([...Object.keys(old), ...Object.keys(issue)]);
    const fields = [...keys].filter(key => !isDeepStrictEqual(old[key], issue[key])).sort();
    if (fields.length) result.updated.push({ before: issueSummary(old), after: issueSummary(issue), fields });
    else result.unchanged_count++;
  }
  return result;
}

function nextSteps(state, issues, actor) {
  label(actor);
  if (state.phase !== "open" || state.needs_scan) return [];
  const steps = [];
  for (const issue of issues) {
    let action;
    if (issue.blocking && issue.owner === actor) action = "correct_and_rescan";
    else if (!issue.blocking && issue.owner === actor && ["assigned", "rejected"].includes(issue.status)) {
      action = "propose";
    } else if (issue.status === "proposed" && issue.proposal.actor.toLowerCase() !== actor.toLowerCase()) {
      action = "review";
    }
    if (action) steps.push({ ...issueSummary(issue), action });
  }
  return steps;
}

export function reviewQueue(journal, since, actor, unassigned = false) {
  const queue = caseQueue(journal.state);
  if (unassigned) {
    const current = journal.state.phase === "open" && !journal.state.needs_scan;
    queue.assignment_queue = current ? queue.issues
      .filter(issue => issue.owner === null && issue.status === "open")
      .map(issue => ({ ...issueSummary(issue), action: "assign" })) : [];
  }
  if (since !== undefined) queue.queue_changes = changesSince(journal, since);
  if (actor !== undefined) {
    queue.next_for = actor;
    queue.next_steps = nextSteps(journal.state, queue.issues, actor);
  }
  return queue;
}
