import { readArtifactFile, assertArtifactDigest } from "./artifact-files.js";
import { digest } from "./canonical.js";
import { insist } from "./closeout-case.js";
import { isDigest } from "./reconciliation.js";
import { RailError } from "./errors.js";

const FORMAT = "rail-closeout-gap-review/v1";
const kinds = new Set(["missing_bundle", "surplus_bundle", "invalid_original", "archived_invalid_input",
  "observation_mismatch", "missing_predecessor", "missing_origin", "unavailable_origin", "no_verified_inventory",
  "fresh_scan", "policy_defect", "review_attention", "missing_support", "invalid_support",
  "unexpected_support", "operator_close"]);
const statuses = new Set(["evidence_needed", "operator_review_needed", "ready_for_operator_close", "closed_handoff_verified"]);

function gap(kind, target, quantity = 1) {
  return { id: digest([kind, target]), kind, target, quantity };
}

function inventoryGaps(report) {
  const gaps = [];
  for (const [kind, rows] of [["missing_bundle", report.missing], ["surplus_bundle", report.unexpected]]) {
    for (const { action_digest, bundle_digest, count } of rows) {
      gaps.push(gap(kind, { action_digest, bundle_digest }, count));
    }
  }
  for (const row of report.invalid_originals) gaps.push(gap("invalid_original", row));
  for (const row of report.unverified_archived_inputs) gaps.push(gap("archived_invalid_input", row));
  for (const row of report.observation_mismatches) gaps.push(gap("observation_mismatch", row));
  if (!report.current_scan) gaps.push(gap("fresh_scan", { latest_scan_revision: report.latest_scan_revision }));
  if (!report.recorded_inputs) gaps.push(gap("no_verified_inventory", { scan_revision: report.scanned_revision }));
  const origins = [...report.inherited_receipts, ...report.historical_receipts].filter(row => !row.verified);
  const unidentified = origins.filter(row => !row.original_source_known);
  if (unidentified.length && report.next_predecessor_head) {
    const receipts = unidentified.map(({ action_digest, receipt_digest }) => ({ action_digest, receipt_digest }));
    gaps.push(gap("missing_predecessor", { expected_head: report.next_predecessor_head, receipts }));
  }
  for (const row of origins) {
    if (!row.original_source_known && report.next_predecessor_head) continue;
    const target = { action_digest: row.action_digest, receipt_digest: row.receipt_digest,
      acceptable_bundle_digests: row.original_bundle_digests };
    gaps.push(gap(row.original_source_known ? "missing_origin" : "unavailable_origin", target));
  }
  return gaps;
}

function supportingEvidence(state, documents, gaps) {
  const approved = [...state.issues.values()].filter(issue => issue.status === "approved");
  const expected = new Set(approved.map(issue => issue.proposal.evidence_digest));
  const supplied = new Set();
  for (const [index, path] of documents.entries()) {
    try { supplied.add(digest(readArtifactFile(path))); }
    catch (error) {
      gaps.push(gap("invalid_support", { index, code: error instanceof RailError ? error.code : "READ_FAILED" }));
    }
  }
  const approvals = approved.map(issue => {
    const evidence_digest = issue.proposal.evidence_digest;
    const verified = supplied.has(evidence_digest);
    if (!verified) gaps.push(gap("missing_support", { issue_id: issue.id, evidence_digest }));
    return { issue_id: issue.id, evidence_digest, verified };
  });
  for (const evidence_digest of supplied) {
    if (!expected.has(evidence_digest)) gaps.push(gap("unexpected_support", { evidence_digest }));
  }
  const verified = !gaps.some(row => ["missing_support", "unexpected_support", "invalid_support"].includes(row.kind));
  return { approvals, verified };
}

/** Reconstruct obligations from the pinned case and freshly verified local inputs. */
export function buildGapReview({ report, state }, documents) {
  const gaps = inventoryGaps(report);
  const support = supportingEvidence(state, documents, gaps);
  for (const issue of state.issues.values()) {
    if (issue.status === "approved") continue;
    gaps.push(gap(issue.blocking ? "policy_defect" : "review_attention", {
      issue_id: issue.id, action_digest: issue.action_digest, reason: issue.reason }));
  }
  if (state.phase === "open" && report.recorded_case.ready_to_close) {
    gaps.push(gap("operator_close", { case_head: state.head }));
  }
  const evidenceComplete = report.verified_current_scope && support.verified;
  const closed = evidenceComplete && state.phase === "closed" && !gaps.length;
  let status = "evidence_needed";
  if (closed) status = "closed_handoff_verified";
  else if (evidenceComplete && report.recorded_case.ready_to_close) {
    status = "ready_for_operator_close";
  } else if (evidenceComplete) status = "operator_review_needed";
  gaps.sort((left, right) => left.id < right.id ? -1 : 1);
  return { format: FORMAT, case_id: state.case_id, case_head: state.head, scan_revision: report.scanned_revision,
    trust: state.trust, phase: state.phase, source_verified: report.verified_current_scope,
    support_verified: support.verified, closeout_verified: closed, status,
    scope: { inventory: "Latest scan and retained receipt commitments under the registered trust policy.",
      support: "Canonical document digests for currently approved exception dispositions.",
      earlier_scans_with_unverified_inputs: report.other_scans_with_unverified_inputs,
      limits: ["Earlier scan inventories and rejected or superseded proposals remain outside this handoff.",
        "Digests bind supplied contents. Operator labels and assertions require independent attribution and evidence."] },
    approvals: support.approvals, gaps };
}

/** Check the operator's prior snapshot by its separately retained digest.
 * A previous snapshot contributes comparison data only. Current proof is rebuilt from originals. */
export function readGapReview(path, expected, current, observations) {
  const prior = readArtifactFile(path);
  return validateGapReview(prior, expected, current, observations);
}

export function validateGapReview(prior, expected, current, observations) {
  assertArtifactDigest(prior, expected);
  const closedFields = ["format", "case_id", "case_head", "scan_revision", "trust", "phase", "source_verified",
    "support_verified", "closeout_verified", "status", "scope", "approvals", "gaps"];
  insist(prior && typeof prior === "object" && Object.keys(prior).length === closedFields.length &&
    closedFields.every(field => Object.hasOwn(prior, field)) && prior.format === FORMAT &&
    statuses.has(prior.status) && Array.isArray(prior.gaps) && prior.gaps.length <= 4096 &&
    Array.isArray(prior.approvals) && prior.approvals.length <= 512 &&
    ["source_verified", "support_verified", "closeout_verified"].every(key => typeof prior[key] === "boolean"),
  "Invalid closeout gap packet.", "GAP_PACKET_INVALID");
  insist(prior.case_id === current.case_id && prior.case_head === current.case_head &&
    prior.scan_revision === current.scan_revision && prior.phase === current.phase &&
    digest(prior.trust) === digest(current.trust) && digest(prior.scope) === digest(current.scope), "The packet belongs to a different case, head, scan or trust policy.",
  "GAP_SCOPE_MISMATCH");
  const ids = new Set();
  for (const row of prior.gaps) {
    insist(row && typeof row === "object" && Object.keys(row).length === 4 && kinds.has(row.kind) &&
      row.target && typeof row.target === "object" && !Array.isArray(row.target) &&
      Number.isSafeInteger(row.quantity) && row.quantity > 0 && row.quantity <= 256 &&
      isDigest(row.id) && row.id === digest([row.kind, row.target]) && !ids.has(row.id),
    "Invalid or duplicate gap in the prior packet.", "GAP_PACKET_INVALID");
    ids.add(row.id);
  }
  const multiplicity = new Map();
  for (const row of observations.filter(row => row.valid)) {
    const key = digest({ action_digest: row.action_digest, bundle_digest: row.bundle_digest });
    multiplicity.set(key, (multiplicity.get(key) ?? 0) + 1);
  }
  const unverified = new Map();
  for (const row of prior.gaps) {
    if (row.kind === "observation_mismatch") {
      const record = observations[row.target.index];
      insist(Number.isSafeInteger(row.target.index) && record?.valid &&
        digest(row.target) === digest({ index: row.target.index, bundle_digest: record.bundle_digest }),
        "Observation mismatch must identify the original pinned scan row.", "GAP_PACKET_INVALID");
      const key = digest({ action_digest: record.action_digest, bundle_digest: record.bundle_digest });
      unverified.set(key, (unverified.get(key) ?? 0) + 1);
    }
    if (row.kind === "missing_bundle") {
      const key = digest(row.target);
      unverified.set(key, (unverified.get(key) ?? 0) + row.quantity);
      insist(row.quantity <= (multiplicity.get(digest(row.target)) ?? 0),
        "Missing bundle quantity exceeds the pinned scan inventory.", "GAP_PACKET_INVALID");
    } else if (row.kind !== "surplus_bundle") {
      insist(row.quantity === 1, "Only bundle deficits or surpluses carry multiple copies.", "GAP_PACKET_INVALID");
    }
  }
  for (const [key, count] of unverified) {
    insist(count <= multiplicity.get(key), "Unverified copies exceed the recorded count.", "GAP_PACKET_INVALID");
  }
  const approvals = new Set();
  for (const row of prior.approvals) {
    insist(row && Object.keys(row).length === 3 && typeof row.issue_id === "string" &&
      isDigest(row.evidence_digest) && typeof row.verified === "boolean" && !approvals.has(row.issue_id),
    "Invalid or duplicate approval evidence row.", "GAP_PACKET_INVALID");
    approvals.add(row.issue_id);
  }
  // Approval bindings belong to the archive. Only the newly supplied evidence may differ.
  const bindings = rows => rows.map(({ issue_id, evidence_digest }) => ({ issue_id, evidence_digest }));
  insist(digest(bindings(prior.approvals)) === digest(bindings(current.approvals)),
    "Approval bindings differ from the pinned case.", "GAP_SCOPE_MISMATCH");
  const operatorKinds = ["policy_defect", "review_attention", "operator_close"];
  const supportKinds = ["missing_support", "unexpected_support", "invalid_support"];
  const sourceComplete = !prior.gaps.some(row => !operatorKinds.includes(row.kind) && !supportKinds.includes(row.kind));
  const supportComplete = !prior.gaps.some(row => supportKinds.includes(row.kind));
  insist(sourceComplete === prior.source_verified && supportComplete === prior.support_verified,
    "Packet coverage claims disagree with its gaps.", "GAP_PACKET_INVALID");
  const immutableKinds = [...operatorKinds, "fresh_scan", "no_verified_inventory", "archived_invalid_input"];
  const policy = rows => rows.filter(row => immutableKinds.includes(row.kind));
  insist(digest(policy(prior.gaps)) === digest(policy(current.gaps)), "Recorded policy defects differ from the pinned case.",
    "GAP_SCOPE_MISMATCH");
  const missingSupports = new Set(prior.gaps.filter(row => row.kind === "missing_support").map(row => row.id));
  insist(missingSupports.size === prior.approvals.filter(row => !row.verified).length,
    "Supporting-document gaps must name the case's active approvals.", "GAP_PACKET_INVALID");
  for (const approval of prior.approvals) {
    const key = gap("missing_support", { issue_id: approval.issue_id, evidence_digest: approval.evidence_digest }).id;
    insist(missingSupports.has(key) === !approval.verified, "Packet approval contradicts its support gaps.", "GAP_PACKET_INVALID");
  }
  const complete = sourceComplete && supportComplete;
  const closed = prior.phase === "closed" && complete && !prior.gaps.length;
  const openReady = prior.phase === "open" && complete && prior.gaps.some(row => row.kind === "operator_close");
  const status = closed ? "closed_handoff_verified" : openReady ? "ready_for_operator_close" :
    complete ? "operator_review_needed" : "evidence_needed";
  insist(prior.closeout_verified === closed && prior.status === status,
    "Packet closeout claims disagree with its gaps.", "GAP_PACKET_INVALID");
  return prior;
}

export function compareGapReviews(prior, current) {
  const before = new Map(prior.gaps.map(row => [row.id, row]));
  const after = new Map(current.gaps.map(row => [row.id, row]));
  const result = { cleared: [], improved: [], unchanged: [], worsened: [], added: [] };
  for (const id of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const start = before.get(id), end = after.get(id);
    const oldCount = start?.quantity ?? 0, newCount = end?.quantity ?? 0;
    let bucket = "unchanged";
    if (!start) bucket = "added";
    else if (!end) bucket = "cleared";
    else if (newCount < oldCount) bucket = "improved";
    else if (newCount > oldCount) bucket = "worsened";
    result[bucket].push({ id, kind: (start ?? end).kind, before: oldCount, after: newCount });
  }
  return result;
}
