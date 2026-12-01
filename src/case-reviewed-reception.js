import { assertArtifactDigest, readArtifactFile } from "./artifact-files.js";
import { digest } from "./canonical.js";
import { adoptionScope, verifyAdoptionReceiptAt } from "./case-adoption.js";
import { assessAdvance, prefixOf } from "./case-advance.js";
import { buildGapReview } from "./case-gap-review.js";
import { readReviewedDecision, reviewedHandoff, reviewProposedScope } from "./case-scope-review.js";
import { inspectRegisteredSources } from "./case-source-audit.js";
import { insist } from "./closeout-case.js";

export function receiveReviewed(journal, file, laterOriginals, options, trust) {
  const handoff = readArtifactFile(file);
  const handoffPin = assertArtifactDigest(handoff, options["expect-other-digest"]);
  insist(handoff?.format === "rail-reviewed-adoption/v1" && handoff.evidence_review?.status === "ready_for_owner" &&
    handoff.evidence_review.format === "rail-proposed-scope-evidence/v1" && handoff.evidence_review.scope && handoff.receipt?.scope,
  "Supply an intact reviewed adoption handoff.", "REVIEWED_HANDOFF_INVALID");
  const adopted = prefixOf(journal, options["from-head"]);
  const decision = readReviewedDecision(options, handoff.evidence_digest);
  const { baseline, scope } = verifyAdoptionReceiptAt(adopted, handoff.receipt, handoff.receipt_digest,
    decision.record, decision.recordPin);
  const canonical = reviewedHandoff(handoff.evidence_review, {
    receipt: handoff.receipt, receipt_digest: handoff.receipt_digest,
  }, decision);
  insist(digest(canonical) === handoffPin && digest(handoff.evidence_review.scope) === digest(scope),
    "The reviewed handoff's evidence, receipt, owner and index commitments must agree.", "REVIEWED_HANDOFF_MISMATCH");

  const ancestry = options["predecessor-archive"] ?? [];
  const evidence = reviewProposedScope(adopted, scope, options, trust);
  const accepted = inspectRegisteredSources(adopted, options["adopted-original"] ?? [], undefined, ancestry, trust);
  const acceptedReview = buildGapReview(accepted, options["adopted-support"] ?? []);
  if (evidence.status === "ready_for_owner") {
    assertArtifactDigest(evidence, handoff.evidence_digest);
  }
  if (acceptedReview.closeout_verified) {
    assertArtifactDigest(acceptedReview, scope.candidate_review_digest);
  }
  const priorVerified = evidence.status === "ready_for_owner" && acceptedReview.closeout_verified;
  const inspected = inspectRegisteredSources(journal, laterOriginals, undefined, ancestry, trust);
  const review = buildGapReview(inspected, options["supporting-document"] ?? []);
  const result = { format: "rail-reviewed-reception/v1", handoff_digest: handoffPin,
    reviewed_owner_digest: decision.ownerPin, adopted_head: adopted.state.head, candidate_head: journal.state.head,
    prior_replay: { verified: priorVerified, expected_evidence_digest: handoff.evidence_digest,
      evidence_digest: digest(evidence), evidence_review: evidence, expected_adopted_review_digest: scope.candidate_review_digest,
      adopted_review_digest: digest(acceptedReview), adopted_review: acceptedReview },
    review, review_digest: digest(review),
    limits: ["The baseline before adoption is checked against its pinned packet and journal prefix.",
      "Fresh original and active-support checks cover the reviewed withdrawal states, adopted endpoint and later endpoint.",
      "The supplied branch and pins cannot establish the globally latest case, identity, authority or physical custody."] };
  if (!priorVerified) return { ...result, reception_status: "prior_evidence_needed" };

  result.advance = assessAdvance(inspected, review, baseline);
  result.reception_status = result.advance.status === "verified_extension" ? "received" : result.advance.status;
  if (result.advance.status === "scope_review_required") {
    result.adoption_scope = adoptionScope(result.advance, scope.candidate_review_digest, result.review_digest);
    result.scope_digest = digest(result.adoption_scope);
  }
  return result;
}
