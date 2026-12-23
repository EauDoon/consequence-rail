import { readArtifactFile } from "./artifact-files.js";
import { digest } from "./canonical.js";
import { caseQueue, reviewQueue, caseStatus, insist, receiptMemory, verifyObservations } from "./closeout-case.js";
import { appendCase, exportCase, openCase, readCase, restoreCase, writeCaseArtifact } from "./case-journal.js";
import { demoTrustConfig, parseTrustedKeys } from "./trust-config.js";
import { inspectRegisteredSources, readRegisteredArchive, MAX_AUDIT_ORIGINALS } from "./case-source-audit.js";
import { buildGapReview, compareGapReviews, readGapReview } from "./case-gap-review.js";
import { assessAdvance, prepareAdvance } from "./case-advance.js";
import { adoptionScope, appendAdoption, issueAdoption, prepareFollowup, readOwnerRecord, replayLineage } from "./case-adoption.js";
import { reviewProposedScope, adoptReviewedScope } from "./case-scope-review.js";
import { auditWithdrawal } from "./case-withdrawal-audit.js";
import { receiveReviewed } from "./case-reviewed-reception.js";
import { recoverAdoption } from "./case-adoption-recovery.js";
import { usage } from "./cli-args.js";
import { reviewedScan } from "./case-scan-review.js";

const gapFlags = ["expect-digest", "trusted-keys", "predecessor-archive", "supporting-document", "out"];
const transitionFlags = [...gapFlags, "expect-other-digest", "from-head"];
const ownerFlags = [...transitionFlags, "owner-record", "expect-owner-digest"];
const lineageFlags = [...transitionFlags, "chain-receipt", "chain-decision"];
const commands = {
  open: [4, 4, ["trusted-keys"]],
  continue: [3, 3, ["expect-digest"]],
  scan: [2, 66, ["expect-digest", "trusted-keys"]],
  "preview-scan": [2, 66, ["expect-digest", "trusted-keys", "out"]],
  "apply-scan": [3, 67, ["expect-digest", "expect-other-digest", "trusted-keys"]],
  assign: [4, 4, ["expect-digest"]],
  propose: [5, 5, ["expect-digest"]],
  decide: [5, 5, ["expect-digest"]],
  close: [3, 3, ["expect-digest"]],
  reopen: [3, 3, ["expect-digest"]],
  queue: [1, 1, ["expect-digest", "since-revision", "next-for", "unassigned"]],
  status: [1, 1, ["expect-digest"]],
  history: [1, 1, ["expect-digest"]],
  export: [1, 1, ["expect-digest", "out"]],
  restore: [2, 2, ["expect-digest"]],
  salvage: [1, 1, ["expect-digest", "out"]],
  gaps: [1, MAX_AUDIT_ORIGINALS + 1, gapFlags],
  advance: [2, MAX_AUDIT_ORIGINALS + 2, transitionFlags],
  adopt: [2, MAX_AUDIT_ORIGINALS + 2, ownerFlags],
  "review-scope": [2, MAX_AUDIT_ORIGINALS + 2, [...transitionFlags, "at-original", "at-support"]],
  "receive-reviewed": [2, MAX_AUDIT_ORIGINALS + 2, [...ownerFlags, "at-original", "at-support", "adopted-original", "adopted-support"]],
  "adopt-reviewed": [2, MAX_AUDIT_ORIGINALS + 2, [...ownerFlags, "at-original", "at-support"]],
  "audit-withdrawal": [2, MAX_AUDIT_ORIGINALS + 2, [...ownerFlags, "change-id", "prior-original", "prior-support"]],
  "recover-adoption": [2, MAX_AUDIT_ORIGINALS + 2, [...transitionFlags, "link", "prior-original", "prior-support", "owner-record"]],
  lineage: [2, MAX_AUDIT_ORIGINALS + 2, lineageFlags],
  "extend-adoption": [2, MAX_AUDIT_ORIGINALS + 2, [...lineageFlags, "owner-record", "expect-owner-digest"]],
  followup: [2, MAX_AUDIT_ORIGINALS + 2, ownerFlags],
  recheck: [2, MAX_AUDIT_ORIGINALS + 2, [...gapFlags, "expect-other-digest"]],
  audit: [1, MAX_AUDIT_ORIGINALS + 1, ["expect-digest", "scan-revision", "predecessor-archive", "trusted-keys"]],
};
function pinnedTrust(trust) {
  return { ...trust.profile, trust_config_digest: trust.profile.trust_config_digest ??
    parseTrustedKeys(demoTrustConfig()).trust_config_digest };
}

function reviewCase(command, args, options, loadTrust) {
  const dir = args[0], expected = options["expect-digest"];
  const issuing = command === "adopt" || command === "extend-adoption";
  const ownerAction = issuing || command === "followup";
  const chained = command === "lineage" || command === "extend-adoption";
  const reviewing = command === "review-scope" || command === "adopt-reviewed";
  const advance = command === "advance" || ownerAction || chained || reviewing;
  const compare = command === "recheck" || advance;
  if (advance && !options["from-head"]) throw usage("Supply the independently retained baseline case head.");
  if (compare && !options["expect-other-digest"]) throw usage("Supply the independently retained packet digest.");
  const trust = loadTrust(options);
  const journal = readRegisteredArchive(dir, expected, pinnedTrust(trust));
  if (command === "receive-reviewed") {
    const result = receiveReviewed(journal, args[1], args.slice(2), options,
      { trustedKeys: trust.rail, trustedConnectorKeys: trust.connector });
    result.packet_published = Boolean(options.out && result.reception_status === "received");
    if (result.packet_published) writeCaseArtifact(options.out, result.review);
    return result;
  }
  if (command === "audit-withdrawal") {
    const report = auditWithdrawal(journal, args[1], args.slice(2), options,
      { trustedKeys: trust.rail, trustedConnectorKeys: trust.connector });
    const publish = Boolean(options.out && report.status === "withdrawal_evidence_verified");
    if (publish) writeCaseArtifact(options.out, report);
    return { report, report_digest: digest(report), report_published: publish };
  }
  if (command === "recover-adoption") {
    const recovered = recoverAdoption(journal, args[1], args.slice(2), options,
      { trustedKeys: trust.rail, trustedConnectorKeys: trust.connector });
    if (options.out && recovered.receipt) writeCaseArtifact(options.out, recovered.receipt);
    recovered.receipt_published = Boolean(options.out && recovered.receipt);
    return recovered;
  }
  let record, baseline, lineage;
  if (ownerAction) {
    if (!options["owner-record"] || !options["expect-owner-digest"]) throw usage("Supply the owner record and its independent digest.");
    record = readOwnerRecord(options["owner-record"], options["expect-owner-digest"]);
  }
  if (chained) {
    ({ baseline, lineage } = replayLineage(journal, args[1], options["expect-other-digest"], options["from-head"],
      options["chain-receipt"], options["chain-decision"]));
  } else if (command === "followup") {
    baseline = prepareFollowup(journal, args[1], options["expect-other-digest"], options["from-head"], record, options["expect-owner-digest"]);
  } else if (advance) {
    baseline = prepareAdvance(journal, args[1], options["expect-other-digest"], options["from-head"]);
  }
  const inspected = inspectRegisteredSources(journal, args.slice(compare ? 2 : 1), options["scan-revision"],
    options["predecessor-archive"] ?? [],
    { trustedKeys: trust.rail, trustedConnectorKeys: trust.connector });
  if (command === "audit") return inspected.report;
  const review = buildGapReview(inspected, options["supporting-document"] ?? []);
  const result = { review_digest: digest(review), review };
  if (command === "recheck") {
    const prior = readGapReview(args[1], options["expect-other-digest"], review, inspected.observations);
    result.compared_review_digest = options["expect-other-digest"];
    result.comparison = compareGapReviews(prior, review);
  }
  if (advance) {
    result.compared_review_digest = digest(baseline.baselineReview);
    result.advance = assessAdvance(inspected, review, baseline);
    if (chained) result.verified_prior_lineage = { index_digest: options["expect-other-digest"],
      first_head: lineage.first_head, links_verified: lineage.links.length, last_adopted_head: baseline.prefix.state.head };
    if (command === "followup") result.prior_adoption = {
      receipt_digest: options["expect-other-digest"], owner_record_digest: options["expect-owner-digest"],
      adopted_head: options["from-head"] };
    if (result.advance.status === "scope_review_required") {
      result.adoption_scope = adoptionScope(result.advance, result.compared_review_digest, result.review_digest);
      result.scope_digest = digest(result.adoption_scope);
    }
  }
  if (reviewing) {
    if (!result.adoption_scope) {
      result.reviewed_status = result.advance.status === "candidate_not_verified" ? "candidate_not_verified" : "not_required";
      result.artifact_published = false;
      return result;
    }
    const evidence = reviewProposedScope(journal, result.adoption_scope, options,
      { trustedKeys: trust.rail, trustedConnectorKeys: trust.connector });
    result.evidence_review = evidence;
    result.evidence_digest = digest(evidence);
    result.reviewed_status = evidence.status;
    if (command === "adopt-reviewed" && evidence.status === "ready_for_owner") {
      Object.assign(result, adoptReviewedScope(result, baseline.baselineReview, options));
    }
    const artifact = command === "review-scope" && evidence.status === "ready_for_owner" ? evidence : result.handoff;
    if (options.out && artifact) writeCaseArtifact(options.out, artifact);
    result.artifact_published = Boolean(options.out && artifact);
    return result;
  }
  if (issuing) {
    Object.assign(result, issueAdoption(result.advance, result.adoption_scope, baseline.baselineReview,
      review, record, options["expect-owner-digest"]));
    if (result.receipt) {
      result.lineage = appendAdoption(lineage, result);
      result.lineage_digest = digest(result.lineage);
      if (options.out) writeCaseArtifact(options.out, result.receipt);
    }
    result.receipt_published = Boolean(options.out && result.receipt);
    return result;
  }
  const canPublish = !advance || result.advance.status === "verified_extension";
  if (options.out && canPublish) writeCaseArtifact(options.out, review);
  if (advance) result.packet_published = Boolean(options.out && canPublish);
  return result;
}

export function runCase(command, args, options, loadTrust) {
  if (!Object.hasOwn(commands, command)) throw usage("Unknown case command.");
  const [min, max, allowed] = commands[command];
  if (args.length < min || args.length > max || Object.keys(options).some(k => k !== "json" && !allowed.includes(k))) {
    throw usage("Invalid arguments for case " + command + ".");
  }
  const [dir, actor, issue, argument, reason] = args;
  const expected = options["expect-digest"];
  if (["audit", "gaps", "recheck", "advance", "adopt", "followup", "lineage", "extend-adoption", "recover-adoption", "audit-withdrawal", "review-scope", "adopt-reviewed", "receive-reviewed"].includes(command)) {
    return reviewCase(command, args, options, loadTrust);
  }
  if (command === "open") {
    const [, case_id, manifestFile, registrar] = args;
    const manifest = readArtifactFile(manifestFile);
    return caseStatus(openCase(dir, registrar, { case_id, manifest, trust: pinnedTrust(loadTrust(options)) }));
  }
  if (command === "restore") {
    return caseStatus(restoreCase(dir, readArtifactFile(args[1]), expected));
  }
  if (command === "continue") {
    insist(expected, "Continuing requires the predecessor case head.", "CASE_HEAD_MISMATCH");
    const { state: prior } = readCase(args[1], expected);
    return caseStatus(openCase(dir, args[2], { case_id: prior.case_id, manifest: prior.manifest,
      trust: prior.trust, predecessor_head: prior.head, prior_receipts: receiptMemory(prior) }));
  }
  if (command === "salvage") {
    if (!expected || !options.out) throw usage("Case salvage requires --expect-digest and --out.");
    const journal = readCase(dir, expected, true);
    exportCase(journal, options.out);
    return { ...caseStatus(journal.state), ignored_entries: journal.ignored_entries };
  }
  const journal = readCase(dir, expected), { state } = journal;
  switch (command) {
    case "status": return caseStatus(state);
    case "queue": return reviewQueue(journal, options["since-revision"], options["next-for"], options.unassigned);
    case "history": return { ...caseStatus(state), events: journal.events };
    case "export":
      if (!options.out) throw usage("Case export requires --out.");
      exportCase(journal, options.out);
      return caseStatus(state);
  }
  insist(expected === state.head, "A matching --expect-digest is required for case changes.", "CASE_HEAD_MISMATCH");
  let data;
  switch (command) {
    case "scan":
    case "preview-scan":
    case "apply-scan": {
      const trust = loadTrust(options), profile = pinnedTrust(trust);
      insist(digest(profile) === digest(state.trust), "Supply the case's registered trust policy.", "CASE_TRUST_MISMATCH");
      const files = args.slice(command === "apply-scan" ? 3 : 2);
      data = { trust: profile, observations: verifyObservations(files, {
        trustedKeys: trust.rail, trustedConnectorKeys: trust.connector }) };
      if (command !== "scan") return reviewedScan(command, dir, journal, actor, data, options, args[2]);
      break;
    }
    case "assign": data = { issue, owner: argument }; break;
    case "propose": data = { issue, evidence_digest: digest(readArtifactFile(argument)), reason }; break;
    case "decide": data = { issue, decision: argument, reason }; break;
    case "close":
    case "reopen": data = { reason: args[2] }; break;
    default: throw usage("Unsupported case operation.");
  }
  appendCase(dir, journal, expected, command, actor, data);
  return command === "scan" ? caseQueue(state) : caseStatus(state);
}
