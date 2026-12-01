import { readOwnerRecord, verifyAdoptionAt } from "./case-adoption.js";
import { prefixOf } from "./case-advance.js";
import { buildGapReview } from "./case-gap-review.js";
import { inspectRegisteredSources } from "./case-source-audit.js";
import { insist } from "./closeout-case.js";
import { isDigest } from "./reconciliation.js";

function evidenceAt(journal, originals, support, predecessors, trust) {
  return stateEvidence(inspectRegisteredSources(journal, originals, undefined, predecessors, trust), support);
}

export function stateEvidence(inspected, support) {
  const audit = inspected.report;
  const review = buildGapReview(inspected, support);
  // A reopen can make the last recorded scan stale for closeout. Its original files can still be audited.
  const sourcesVerified = audit.scan_evidence_matched &&
    [...audit.historical_receipts, ...audit.inherited_receipts].every(row => row.verified);
  return { revision: inspected.state.revision, head: inspected.state.head, source_evidence_verified: sourcesVerified,
    support_verified: review.support_verified, approvals: review.approvals,
    support_gaps: review.gaps.filter(row => ["missing_support", "invalid_support", "unexpected_support"].includes(row.kind)),
    source_audit: audit };
}

/** Verify both sides of one exact withdrawal. Sibling changes at this revision get no independent disposition. */
export function auditWithdrawal(journal, receiptFile, afterOriginals, options, trust) {
  const adoptedHead = options["from-head"], changeId = options["change-id"];
  insist(isDigest(adoptedHead) && isDigest(changeId) && options["owner-record"],
    "Supply the adopted head, one exact change ID and the original owner record.", "WITHDRAWAL_AUDIT_INPUT");
  const ownerPin = options["expect-owner-digest"], receiptPin = options["expect-other-digest"];
  const owner = readOwnerRecord(options["owner-record"], ownerPin);
  const adopted = journal.state.head === adoptedHead ? journal : prefixOf(journal, adoptedHead);
  const { scope } = verifyAdoptionAt(adopted, receiptFile, receiptPin, owner, ownerPin);
  const change = scope.changes.find(row => row.id === changeId);
  insist(change, "The selected change is absent from this verified adoption.", "WITHDRAWAL_SCOPE_MISMATCH");
  const transition = adopted.events[change.revision - 1];
  const before = prefixOf(adopted, transition.event.previous);
  const after = adoptedHead === transition.hash ? adopted : prefixOf(adopted, transition.hash);
  const ancestry = options["predecessor-archive"] ?? [];
  const beforeEvidence = evidenceAt(before, options["prior-original"] ?? [], options["prior-support"] ?? [], ancestry, trust);
  const afterEvidence = evidenceAt(after, afterOriginals, options["supporting-document"] ?? [], ancestry, trust);
  const verified = [beforeEvidence, afterEvidence].every(side => side.source_evidence_verified && side.support_verified);
  return { format: "rail-withdrawal-evidence/v1", status: verified ? "withdrawal_evidence_verified" : "evidence_needed",
    archive_head: journal.state.head, adopted_head: adoptedHead, receipt_digest: receiptPin, owner_record_digest: ownerPin,
    scope_digest: owner.scope_digest, change, event_type: transition.event.type, before: beforeEvidence, after: afterEvidence,
    limits: ["Fresh checks cover each adjacent state's last recorded scan, retained receipt commitments and active approval documents.",
      "A stale scan can match its historical evidence while the case still requires a fresh scan for closeout.",
      "This report verifies evidence for one recorded change. It does not establish intent, owner authority, other changes or a later closeout."] };
}
