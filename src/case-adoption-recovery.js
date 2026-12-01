import { digest } from "./canonical.js";
import { adoptionScope, issueAdoption, readAdoptionIndex, readOwnerRecord } from "./case-adoption.js";
import { assessAdvance, baselineFromReview, prefixOf } from "./case-advance.js";
import { buildGapReview } from "./case-gap-review.js";
import { inspectRegisteredSources } from "./case-source-audit.js";
import { insist } from "./closeout-case.js";

/** Recover one previously pinned v1 artifact. The other links contribute head positions only. */
export function recoverAdoption(journal, indexFile, adoptedOriginals, options, trust) {
  const indexPin = options["expect-other-digest"];
  const index = readAdoptionIndex(indexFile, indexPin, options["from-head"]);
  const position = Number(options.link);
  insist(/^[1-9][0-9]?$/.test(options.link) && position <= index.links.length && options["owner-record"],
    "Select an indexed link by its 1-based number and supply its original owner record.", "ADOPTION_RECOVERY_INPUT");
  const heads = [index.first_head, ...index.links.map(link => link.adopted_head)];
  const revisions = new Map(journal.events.map(({ event, hash }) => [hash, event.revision]));
  insist(heads.every((head, i) => revisions.has(head) && (i === 0 || revisions.get(head) > revisions.get(heads[i - 1]))),
    "Every indexed head must occur in order in the supplied archive.", "ADOPTION_LINEAGE_DISCONTINUITY");
  const link = index.links[position - 1];
  const owner = readOwnerRecord(options["owner-record"], link.owner_record_digest);
  const adopted = journal.state.head === link.adopted_head ? journal : prefixOf(journal, link.adopted_head);
  const prior = prefixOf(adopted, heads[position - 1]);
  const ancestry = options["predecessor-archive"] ?? [];
  const before = inspectRegisteredSources(prior, options["prior-original"] ?? [], undefined, ancestry, trust);
  const after = inspectRegisteredSources(adopted, adoptedOriginals, undefined, ancestry, trust);
  const baselineReview = buildGapReview(before, options["prior-support"] ?? []);
  const adoptedReview = buildGapReview(after, options["supporting-document"] ?? []);
  const result = { format: "rail-adoption-recovery/v1", archive_head: journal.state.head, index_digest: indexPin,
    link_number: position, expected_receipt_digest: link.receipt_digest, owner_record_digest: link.owner_record_digest,
    baseline_review: baselineReview, adopted_review: adoptedReview,
    limits: ["Fresh evidence checks cover the selected link's two endpoint scans, retained commitments and active approval documents.",
      "Earlier scan inventories, other owner decisions and later closeout are outside this recovery.",
      "A matching canonical receipt reproduces a pinned unsigned record. Identity and authority require external evidence."] };
  if (!baselineReview.source_verified || !baselineReview.support_verified || !adoptedReview.closeout_verified) {
    return { ...result, recovery_status: "evidence_needed" };
  }
  const baselinePin = digest(baselineReview);
  const baseline = baselineFromReview(prior, baselineReview, baselinePin);
  const advance = assessAdvance(after, adoptedReview, baseline);
  if (advance.status !== "scope_review_required") return { ...result, recovery_status: "no_recorded_withdrawal" };
  const scope = adoptionScope(advance, baselinePin, digest(adoptedReview));
  if (digest(scope) !== owner.scope_digest || owner.decision !== "adopt") {
    return { ...result, recovery_status: "decision_not_reproduced" };
  }
  const issued = issueAdoption(advance, scope, baselineReview, adoptedReview, owner, link.owner_record_digest);
  if (issued.receipt_digest !== link.receipt_digest) return { ...result, recovery_status: "receipt_pin_mismatch" };
  return { ...result, recovery_status: "recovered", receipt_digest: issued.receipt_digest, receipt: issued.receipt };
}
