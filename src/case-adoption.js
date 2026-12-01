import { MAX_ADOPTION_LINKS } from "./cli-args.js";
import { digest } from "./canonical.js";
import { assertArtifactDigest, readArtifactFile, serializeArtifact } from "./artifact-files.js";
import { assessAdvance, baselineFromReview, prefixOf } from "./case-advance.js";
import { inspectVerifiedJournal } from "./case-source-audit.js";
import { insist } from "./closeout-case.js";
import { isDigest } from "./reconciliation.js";

const receiptFormat = "rail-owner-adoption/v1";

function fields(object, names) {
  return object && typeof object === "object" && !Array.isArray(object) &&
    Object.keys(object).length === names.length && names.every(name => Object.hasOwn(object, name));
}

/** Bind the reason for a hold to actual events, including temporary withdrawals. */
export function adoptionScope(assessment, baselinePin, candidatePin) {
  const changes = [];
  const hashes = new Map(assessment.appended_events.map(row => [row.revision, row.event_hash]));
  function add(kind, revision, details) {
    const material = { kind, revision, event_hash: hashes.get(revision), details };
    changes.push({ id: digest(material), ...material });
  }
  for (const scan of assessment.scan_transitions) {
    for (const row of scan.withdrawn) add("bundle_withdrawn", scan.revision, row);
    for (const row of scan.metadata_changes) add("metadata_changed", scan.revision, row);
    for (const row of scan.invalid_changes) {
      if (row.change === "withdrawn") add("invalid_withdrawn", scan.revision, row);
    }
  }
  for (const row of assessment.approval_withdrawals) add("approval_withdrawn", row.revision, row.details);
  changes.sort((a, b) => a.revision - b.revision || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { format: "rail-owner-adoption-scope/v1", baseline_head: assessment.baseline_head,
    candidate_head: assessment.candidate_head, baseline_review_digest: baselinePin,
    candidate_review_digest: candidatePin, changes };
}

export function readOwnerRecord(file, expected) {
  const record = readArtifactFile(file);
  assertArtifactDigest(record, expected);
  return validateOwnerRecord(record);
}

export function validateOwnerRecord(record) {
  const text = value => typeof value === "string" && value.trim().length > 0 && value.length <= 1000 &&
    !/[\p{Cc}\p{Cf}]/u.test(value);
  insist(fields(record, ["format","scope_digest","decision","change_ids","owner","authority_reference","rationale"]) &&
    record.format === "rail-owner-scope-decision/v1" && ["adopt","decline"].includes(record.decision) &&
    [record.owner, record.authority_reference, record.rationale].every(text) && isDigest(record.scope_digest) &&
    Array.isArray(record.change_ids) && record.change_ids.length > 0 && record.change_ids.every(isDigest) &&
    new Set(record.change_ids).size === record.change_ids.length,
  "Invalid independently retained owner decision record.", "OWNER_RECORD_INVALID");
  return record;
}

function matchDecision(scope, record) {
  const ids = scope.changes.map(row => row.id).sort();
  insist(ids.length > 0 && digest(scope) === record.scope_digest &&
    digest(ids) === digest([...record.change_ids].sort()),
  "Owner record must enumerate this exact verified withdrawal scope.", "OWNER_SCOPE_MISMATCH");
}

export function issueAdoption(advance, scope, baselineReview, review, ownerRecord, ownerPin) {
  if (advance.status !== "scope_review_required") {
    return { adoption_status: advance.status === "candidate_not_verified" ? "candidate_not_verified" : "not_required" };
  }
  matchDecision(scope, ownerRecord);
  if (ownerRecord.decision === "decline") return { adoption_status: "declined" };
  const receipt = { format: receiptFormat, scope, scope_digest: digest(scope),
    owner_record_digest: ownerPin, baseline_review: baselineReview, review };
  serializeArtifact(receipt);
  return { adoption_status: "adopted", receipt_digest: digest(receipt), receipt };
}

/** Independently cross-check the sealed adoption against both replays in the later journal.
 * Fresh follow-up evidence is verified separately. Keeping the receipt does not reverify prior source bytes. */
export function prepareFollowup(journal, file, receiptPin, adoptedHead, ownerRecord, ownerPin, previous) {
  const adopted = prefixOf(journal, adoptedHead);
  return verifyAdoptionAt(adopted, file, receiptPin, ownerRecord, ownerPin, previous).baseline;
}

export function verifyAdoptionAt(adopted, file, receiptPin, ownerRecord, ownerPin, previous) {
  return verifyAdoptionReceiptAt(adopted, readArtifactFile(file), receiptPin, ownerRecord, ownerPin, previous);
}

export function verifyAdoptionReceiptAt(adopted, receipt, receiptPin, ownerRecord, ownerPin, previous) {
  assertArtifactDigest(receipt, receiptPin);
  insist(fields(receipt, ["format","scope","scope_digest","owner_record_digest","baseline_review","review"]) &&
    receipt.format === receiptFormat && receipt.scope?.candidate_head === adopted.state.head &&
    receipt.owner_record_digest === ownerPin && ownerRecord.decision === "adopt",
  "Receipt, independently pinned owner decision and adopted head must agree.", "ADOPTION_RECEIPT_INVALID");
  if (previous) {
    insist(receipt.scope.baseline_head === previous.head &&
      (!previous.reviewDigest || receipt.scope.baseline_review_digest === previous.reviewDigest),
    "Each adoption must begin at the preceding head and exact gap packet.", "ADOPTION_LINEAGE_DISCONTINUITY");
  }
  const original = prefixOf(adopted, receipt.scope.baseline_head);
  const before = baselineFromReview(original, receipt.baseline_review, receipt.scope.baseline_review_digest);
  const after = baselineFromReview(adopted, receipt.review, receipt.scope.candidate_review_digest);
  const inspected = inspectVerifiedJournal(adopted, [], undefined, [], {});
  const assessment = assessAdvance(inspected, receipt.review, before);
  const rebuilt = adoptionScope(assessment, digest(receipt.baseline_review), digest(receipt.review));
  insist(assessment.status === "scope_review_required" && digest(rebuilt) === receipt.scope_digest &&
    digest(receipt.scope) === receipt.scope_digest,
  "Earlier acceptance disagrees with its journal events and pinned reviews.", "ADOPTION_RECEIPT_INVALID");
  matchDecision(rebuilt, ownerRecord);
  return { baseline: after, scope: rebuilt };
}

const lineageFormat = "rail-adoption-lineage/v1";

/** Store only commitments. The recipient supplies explicitly selected files for each link. */
export function appendAdoption(lineage, issued) {
  const first_head = lineage?.first_head ?? issued.receipt.scope.baseline_head;
  const links = lineage?.links ?? [];
  insist(links.length < MAX_ADOPTION_LINKS, "Adoption lineage exceeds its link limit.", "ADOPTION_LINEAGE_LIMIT");
  const { candidate_head: adopted_head } = issued.receipt.scope;
  return { format: lineageFormat, first_head, links: [...links, { adopted_head,
    receipt_digest: issued.receipt_digest, owner_record_digest: issued.receipt.owner_record_digest }] };
}

export function readAdoptionIndex(indexFile, indexPin, firstHead) {
  const lineage = readArtifactFile(indexFile);
  assertArtifactDigest(lineage, indexPin);
  insist(fields(lineage, ["format", "first_head", "links"]) && lineage.format === lineageFormat &&
    lineage.first_head === firstHead && isDigest(firstHead) && Array.isArray(lineage.links) &&
    lineage.links.length > 0 && lineage.links.length <= MAX_ADOPTION_LINKS,
  "Supply a valid lineage index with its independently retained starting head.", "ADOPTION_LINEAGE_INVALID");
  for (const link of lineage.links) {
    insist(fields(link, ["adopted_head", "receipt_digest", "owner_record_digest"]) &&
      Object.values(link).every(isDigest), "Invalid adoption lineage link.", "ADOPTION_LINEAGE_INVALID");
  }
  return lineage;
}

export function replayLineage(journal, indexFile, indexPin, firstHead, receipts = [], decisions = []) {
  const lineage = readAdoptionIndex(indexFile, indexPin, firstHead);
  insist(lineage.links.length === receipts.length && receipts.length === decisions.length,
    "Supply one receipt and decision per link in order.", "ADOPTION_LINEAGE_INVALID");
  let previous = { head: firstHead }, baseline;
  for (const [i, link] of lineage.links.entries()) {
    const record = readOwnerRecord(decisions[i], link.owner_record_digest);
    baseline = prepareFollowup(journal, receipts[i], link.receipt_digest, link.adopted_head,
      record, link.owner_record_digest, previous);
    previous = { head: link.adopted_head, reviewDigest: digest(baseline.baselineReview) };
  }
  return { lineage, baseline };
}
