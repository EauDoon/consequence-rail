import { digest } from "./canonical.js";
import { applyRecord, freshState, insist } from "./closeout-case.js";
import { readArtifactFile } from "./artifact-files.js";
import { buildGapReview, validateGapReview } from "./case-gap-review.js";
import { inspectVerifiedJournal } from "./case-source-audit.js";

export function prefixOf(journal, head) {
  const index = journal.events.findIndex(record => record.hash === head);
  insist(index >= 0 && index < journal.events.length - 1,
    "The supplied baseline must be a strict earlier revision in this same journal.", "CASE_NOT_DESCENDANT");
  const events = journal.events.slice(0, index + 1);
  const state = freshState();
  for (const record of events) applyRecord(state, record);
  return { events, state };
}

const keyOf = row => row.action_digest + "/" + row.bundle_digest;
const orderedKeys = (left, right) => [...new Set([...left.keys(), ...right.keys()])].sort();

function inventory(observations, gaps = []) {
  const valid = new Map(), invalid = new Map();
  for (const row of observations) {
    if (!row.valid) {
      invalid.set(row.code, (invalid.get(row.code) ?? 0) + 1);
      continue;
    }
    const key = keyOf(row);
    const item = valid.get(key) ?? { action_digest: row.action_digest, bundle_digest: row.bundle_digest,
      required: 0, unverified: 0, variants: new Map() };
    const variant = digest(row);
    item.variants.set(variant, (item.variants.get(variant) ?? 0) + 1);
    item.required++;
    valid.set(key, item);
  }
  for (const gap of gaps) {
    if (gap.kind === "missing_bundle") valid.get(keyOf(gap.target)).unverified += gap.quantity;
    if (gap.kind === "observation_mismatch") valid.get(keyOf(observations[gap.target.index])).unverified++;
  }
  return { valid, invalid };
}

function compareInventory(before, after) {
  return orderedKeys(before, after).map(key => {
    const old = before.get(key), current = after.get(key);
    const requiredBefore = old?.required ?? 0, requiredAfter = current?.required ?? 0;
    const unverifiedBefore = old?.unverified ?? 0, unverifiedAfter = current?.unverified ?? 0;
    const variants = item => [...item.variants].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    // Two copies of the same observation can become three without changing recorded
    // metadata. A different verified-outcome/profile claim for the same bundle is material.
    const variantKeys = old && current ? orderedKeys(old.variants, current.variants) : [];
    const metadataChanged = variantKeys.some(hash => !old.variants.has(hash) || !current.variants.has(hash) ||
      (requiredBefore === requiredAfter && old.variants.get(hash) !== current.variants.get(hash)));
    let change = "unchanged";
    if (requiredBefore < requiredAfter) change = "added_requirement";
    else if (requiredBefore > requiredAfter) change = "withdrawn_requirement";
    else if (metadataChanged) change = "changed_observation";
    else if (unverifiedBefore > unverifiedAfter) change = "recovered";
    else if (unverifiedBefore < unverifiedAfter) change = "lost_evidence";
    return { action_digest: (old ?? current).action_digest, bundle_digest: (old ?? current).bundle_digest,
      required_before: requiredBefore, required_after: requiredAfter, unverified_before: unverifiedBefore,
      unverified_after: unverifiedAfter, required_added: Math.max(0, requiredAfter - requiredBefore),
      required_withdrawn: Math.max(0, requiredBefore - requiredAfter), change,
      ...(metadataChanged ? { recorded_variants: { before: variants(old), after: variants(current) } } : {}) };
  });
}

function compareInvalid(before, after) {
  return orderedKeys(before, after).map(code => {
    const start = before.get(code) ?? 0, end = after.get(code) ?? 0;
    const change = end < start ? "withdrawn" : end > start ? "added" : "unchanged";
    return { code, before: start, after: end, change };
  });
}

function scanChanges(previous, suffix) {
  const changes = [];
  for (const { event } of suffix) {
    if (event.type !== "scan") continue;
    const next = inventory(event.data.observations);
    const rows = compareInventory(previous.valid, next.valid);
    const project = (row, count) => ({ action_digest: row.action_digest, bundle_digest: row.bundle_digest, count });
    const added = rows.filter(row => row.required_added).map(row => project(row, row.required_added));
    const withdrawn = rows.filter(row => row.required_withdrawn).map(row => project(row, row.required_withdrawn));
    const metadata_changes = rows.filter(row => row.recorded_variants).map(row => ({
      action_digest: row.action_digest, bundle_digest: row.bundle_digest, ...row.recorded_variants }));
    changes.push({ revision: event.revision, added, withdrawn, metadata_changes,
      invalid_changes: compareInvalid(previous.invalid, next.invalid).filter(row => row.change !== "unchanged") });
    previous = next;
  }
  return changes;
}

function activeApprovals(journal, review) {
  const decisions = new Map();
  for (const { event, hash } of journal.events) {
    if (event.type === "decide" && event.data.decision === "approve") {
      decisions.set(event.data.issue, { decision_revision: event.revision, decision_hash: hash });
    }
  }
  return new Map(review.approvals.map(row => [row.issue_id, {
    evidence_digest: row.evidence_digest, support_verified: row.verified, ...decisions.get(row.issue_id) }]));
}

function approvalChanges(before, after) {
  const changes = [];
  for (const issue_id of orderedKeys(before, after)) {
    const old = before.get(issue_id) ?? null, current = after.get(issue_id) ?? null;
    let change;
    if (!old) change = "added_approval";
    else if (!current) change = "withdrawn_approval";
    else if (old.decision_hash !== current.decision_hash) change = "replaced_approval";
    else if (old.support_verified !== current.support_verified) {
      change = current.support_verified ? "support_recovered" : "support_withdrawn";
    } else continue;
    changes.push({ issue_id, change, before: old, after: current });
  }
  return changes;
}

/** Verify a proper same-series extension. The prior packet is reassessed against its own prefix. */
export function prepareAdvance(journal, packetFile, packetPin, baselineHead) {
  return baselineFromReview(prefixOf(journal, baselineHead), readArtifactFile(packetFile), packetPin);
}

export function baselineFromReview(prefix, packet, packetPin) {
  // No old input is assumed available. Replay supplies immutable policy and
  // inventory for validating the retained baseline packet's observation claims.
  const baseline = inspectVerifiedJournal(prefix, [], undefined, [], {});
  const baselineReview = validateGapReview(packet, packetPin, buildGapReview(baseline, []), baseline.observations);
  return { prefix, baselineReview, before: inventory(baseline.observations, baselineReview.gaps) };
}

// The event that removes a decision can differ from the event that later replaces it.
function approvalWithdrawals(journal, firstRevision) {
  const state = freshState(), decisions = new Map(), removed = [];
  for (const record of journal.events) {
    const { event, hash } = record;
    applyRecord(state, record);
    for (const [issue, prior] of decisions) {
      if (state.issues.get(issue)?.status === "approved") continue;
      if (event.revision > firstRevision) removed.push({ revision: event.revision, event_hash: hash,
        details: { issue_id: issue, decision_hash: prior.hash, evidence_digest: prior.evidence } });
      decisions.delete(issue);
    }
    if (event.type === "decide" && event.data.decision === "approve") {
      decisions.set(event.data.issue, { hash, evidence: state.issues.get(event.data.issue).proposal.evidence_digest });
    }
  }
  return removed;
}

export function assessAdvance(inspected, review, { prefix, baselineReview, before }) {
  const { journal } = inspected;
  const after = inventory(inspected.observations, review.gaps);
  const suffix = journal.events.slice(prefix.events.length);
  const scans = scanChanges(before, suffix);
  const approvals = approvalChanges(activeApprovals(prefix, baselineReview), activeApprovals(journal, review));
  const removedApprovals = approvalWithdrawals(journal, prefix.state.revision);
  const withdrawn = scans.some(scan => scan.withdrawn.length || scan.metadata_changes.length || scan.invalid_changes.some(row => row.change === "withdrawn")) ||
    removedApprovals.length > 0;
  const status = !review.closeout_verified ? "candidate_not_verified" : withdrawn ? "scope_review_required" : "verified_extension";
  return { format: "rail-case-advance/v1", status, scope_review_required: withdrawn,
    baseline_head: prefix.state.head, candidate_head: journal.state.head,
    baseline_revision: prefix.state.revision, candidate_revision: journal.state.revision,
    baseline_scan_revision: baselineReview.scan_revision, candidate_scan_revision: review.scan_revision,
    baseline_phase: prefix.state.phase, candidate_phase: journal.state.phase, baseline_gap_status: baselineReview.status,
    candidate_gap_status: review.status,
    appended_events: suffix.map(({ hash, event }) => ({ revision: event.revision, type: event.type, event_hash: hash,
      ...(event.data.issue ? { issue_id: event.data.issue } : {}),
      ...(event.type === "decide" ? { decision: event.data.decision } : {}) })),
    inventory: compareInventory(before.valid, after.valid), invalid_inventory: compareInvalid(before.invalid, after.invalid),
    scan_transitions: scans, approval_changes: approvals, approval_withdrawals: removedApprovals,
    limits: ["Ancestry covers the supplied branch only. Other valid descendants can exist.",
      "The baseline evidence counts come from the independently pinned prior packet. Current originals receive fresh verification.",
      "Inventory rows compare the two endpoint scans. Scan transitions also record intermediate withdrawals, including later restorations.",
      "Invalid inputs have only recorded error codes. Counts cannot identify their original bytes.",
      "Operator labels and decisions are unsigned assertions. This assessment records no approval and changes no case state."] };
}
