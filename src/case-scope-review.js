import { assertArtifactDigest, readArtifactFile, serializeArtifact } from "./artifact-files.js";
import { digest } from "./canonical.js";
import { appendAdoption, issueAdoption, validateOwnerRecord } from "./case-adoption.js";
import { stateEvidence } from "./case-withdrawal-audit.js";
import { applyRecord, freshState, insist } from "./closeout-case.js";
import { inspectVerifiedJournal, MAX_AUDIT_ORIGINALS, readPredecessors } from "./case-source-audit.js";

function assignInputs(states, values, key, limit) {
  for (const value of values ?? []) {
    const separator = value.indexOf("=");
    const revision = value.slice(0, separator), file = value.slice(separator + 1);
    const inputs = states.get(Number(revision))?.[key];
    insist(separator > 0 && /^[1-9][0-9]{0,2}$/.test(revision) && file && inputs,
      "Each revision=file input must name an adjacent state in this withdrawal scope.", "SCOPE_INPUT_REVISION");
    insist(inputs.length < limit, "Too many evidence inputs for a single revision.", "SCOPE_INPUT_LIMIT");
    inputs.push(file);
  }
}

/** Derive all required states from the verified scope. A shared adjacent state is checked exactly once. */
export function reviewProposedScope(journal, scope, options, trust) {
  const revisions = [...new Set(scope.changes.flatMap(row => [row.revision - 1, row.revision]))].sort((a, b) => a - b);
  const sources = new Map(revisions.map(revision => [revision, { originals: [], support: [] }]));
  assignInputs(sources, options["at-original"], "originals", MAX_AUDIT_ORIGINALS);
  assignInputs(sources, options["at-support"], "support", 256);
  const states = [];
  const predecessors = readPredecessors(journal, options["predecessor-archive"] ?? []);
  const point = { state: freshState(), events: [] };
  for (const entry of journal.events) {
    applyRecord(point.state, entry);
    point.events.push(entry);
    const { revision, head: hash } = point.state;
    const files = sources.get(revision);
    if (!files) continue;
    const inspected = inspectVerifiedJournal(point, files.originals, undefined, predecessors, trust);
    const checked = stateEvidence(inspected, files.support);
    const audit = checked.source_audit;
    states.push({ revision, head: hash, scan_revision: audit.scanned_revision, current_scan: audit.current_scan,
      recorded_inputs: audit.recorded_inputs, supplied_inputs: audit.supplied_inputs, evidence_digest: digest(checked),
      sources_verified: checked.source_evidence_verified, support_verified: checked.support_verified,
      missing: audit.missing, unexpected: audit.unexpected, invalid_originals: audit.invalid_originals,
      archived_invalid: audit.unverified_archived_inputs, observation_mismatches: audit.observation_mismatches,
      missing_origins: [...audit.inherited_receipts, ...audit.historical_receipts].filter(row => !row.verified),
      next_predecessor_head: audit.next_predecessor_head,
      approvals: checked.approvals, support_gaps: checked.support_gaps });
  }
  const status = states.every(row => row.sources_verified && row.support_verified) ? "ready_for_owner" : "evidence_needed";
  const review = { format: "rail-proposed-scope-evidence/v1", status, scope, states,
    limits: ["Evidence covers each change's two adjacent states and the candidate handoff. The baseline packet is independently pinned.",
      "Repeated inputs establish submitted multiplicity. They do not establish distinct physical copies or custody.",
      "Owner identity, authority, and the justification for a change require independent review."] };
  serializeArtifact(review);
  return review;
}

export function readReviewedDecision(options, evidenceDigest) {
  insist(options["owner-record"] && options["expect-owner-digest"], "Supply the separately pinned reviewed owner decision.",
    "REVIEWED_DECISION_REQUIRED");
  const envelope = readArtifactFile(options["owner-record"]);
  const ownerPin = assertArtifactDigest(envelope, options["expect-owner-digest"]);
  insist(envelope && Object.keys(envelope).length === 3 && envelope.format === "rail-reviewed-owner-decision/v1" &&
    Object.hasOwn(envelope, "decision_record") && envelope.evidence_digest === evidenceDigest,
  "Owner decision must bind this exact freshly reproduced evidence review.", "REVIEWED_DECISION_MISMATCH");
  const record = validateOwnerRecord(envelope.decision_record);
  return { record, recordPin: digest(record), ownerPin };
}

export function reviewedHandoff(evidence, issued, decision) {
  const lineage = appendAdoption(undefined, issued);
  const handoff = { format: "rail-reviewed-adoption/v1", evidence_review: evidence,
    evidence_digest: digest(evidence), reviewed_owner_digest: decision.ownerPin, owner_record_digest: decision.recordPin,
    receipt: issued.receipt, receipt_digest: issued.receipt_digest, lineage, lineage_digest: digest(lineage) };
  serializeArtifact(handoff);
  return handoff;
}

export function adoptReviewedScope(result, baselineReview, options) {
  const decision = readReviewedDecision(options, result.evidence_digest);
  const issued = issueAdoption(result.advance, result.adoption_scope, baselineReview, result.review,
    decision.record, decision.recordPin);
  if (issued.adoption_status === "declined") return { reviewed_status: "declined" };
  const handoff = reviewedHandoff(result.evidence_review, issued, decision);
  return { reviewed_status: "adopted", handoff, handoff_digest: digest(handoff) };
}
