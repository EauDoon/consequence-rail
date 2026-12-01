import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

// Every subprocess invokes a local evidence-review CLI using a checked-in, already signed fixture.
const cli = fileURLToPath(new URL("../cmd/crctl.js", import.meta.url));
const original = fileURLToPath(new URL("../conformance/archive-audit-refund.json", import.meta.url));
const read = file => JSON.parse(readFileSync(file, "utf8"));
const bundle = read(original);
function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}
const digest = value => createHash("sha256").update(canonical(value)).digest("base64url");

const root = mkdtempSync(join(tmpdir(), "rail-owner-adoption-"));
after(() => rmSync(root, { recursive: true, force: true }));
const path = name => join(root, name);
const save = (name, value) => { const file = path(name); writeFileSync(file, JSON.stringify(value)); return file; };
const journal = path("case");

function run(...args) {
  const result = spawnSync(process.execPath, [cli, "case", ...args], { encoding: "utf8" });
  assert.ifError(result.error);
  assert.notEqual(result.status, null);
  return result;
}
function ok(code, ...args) {
  const { status, stdout, stderr } = run(...args);
  assert.equal(status, code, stderr || stdout);
  assert.equal(stderr, "");
  return JSON.parse(stdout);
}
function refused(...args) {
  const { status, stdout, stderr } = run(...args);
  assert.notEqual(status, 0);
  assert.equal(stdout, "");
  assert.ok(stderr);
}
function mutate(dir, head, verb, ...args) {
  return ok(0, verb, dir, ...args, "--expect-digest", head).head;
}
function archive(dir, head, name) {
  const file = path(name);
  ok(0, "export", dir, "--expect-digest", head, "--out", file);
  return file;
}
function branch(sourceFile, sourceHead, name, counts) {
  const dir = path(name);
  ok(0, "restore", dir, sourceFile, "--expect-digest", sourceHead);
  let head = mutate(dir, sourceHead, "reopen", name, "Review reported count");
  for (const count of counts) head = mutate(dir, head, "scan", name, ...Array(count).fill(original));
  head = mutate(dir, head, "close", name, "Verified current inventory");
  return { head, dir, file: archive(dir, head, name + ".json") };
}
function oracle(baselineHead, candidate) {
  const rows = read(candidate).events;
  let previous = null, quantity = 0, reached = false;
  const changes = [];
  for (const [i, { event, hash }] of rows.entries()) {
    assert.equal(event.previous, previous);
    assert.equal(event.revision, i + 1);
    assert.equal(hash, digest(event));
    if (event.type === "scan") {
      const count = event.data.observations.filter(row => row.valid && row.bundle_digest === digest(bundle)).length;
      if (reached && count < quantity) {
        const facts = { kind: "bundle_withdrawn", revision: event.revision, event_hash: hash,
          details: { action_digest: bundle.action.action_digest, bundle_digest: digest(bundle), count: quantity - count } };
        changes.push({ ...facts, id: digest(facts) });
      }
      quantity = count;
    }
    previous = hash;
    if (hash === baselineHead) reached = true;
  }
  assert.ok(reached);
  return changes;
}

let baseline, candidate, held;
const packet = path("prior-review.json");
const scopePins = head => ["--from-head", baseline.head, "--expect-digest", head, "--expect-other-digest", baseline.packetPin];
function decision(overrides = {}) {
  return { format: "rail-owner-scope-decision/v1", scope_digest: held.scope_digest, decision: "adopt",
    change_ids: held.adoption_scope.changes.map(row => row.id), owner: "case-owner",
    authority_reference: "desk-record-42", rationale: "Compared both duplicate-count corrections with the intake log.",
    ...overrides };
}
function ownerFile(name, record) {
  return ["--owner-record", save(name, record), "--expect-owner-digest", digest(record)];
}
function adoptArgs(target, owner, ...sources) {
  return ["adopt", target.file, packet, ...sources, ...scopePins(target.head), ...owner];
}
before(() => {
  const manifest = save("manifest.json", { format: "rail-closeout/v1", actions: [{
    action_digest: bundle.action.action_digest, allowed_outcomes: ["settled"],
    minimum_profile: "audit", require_enforced: true,
  }] });
  const open = ok(0, "open", journal, "owner-desk", manifest, "registrar");
  const scan = mutate(journal, open.head, "scan", "analyst", original, original, original);
  const head = mutate(journal, scan, "close", "lead", "Three submissions accounted for");
  const file = archive(journal, head, "baseline.json");
  const review = ok(0, "gaps", file, original, original, original, "--expect-digest", head, "--out", packet);
  baseline = { file, head, packetPin: digest(read(packet)) };
  assert.equal(baseline.packetPin, review.review_digest);
  candidate = branch(file, head, "count-correction", [2, 1]);
  held = ok(1, "advance", candidate.file, packet, original, ...scopePins(candidate.head));
});

test("the human scope identifies each individual withdrawal from the exact raw journal", () => {
  assert.equal(held.advance.status, "scope_review_required");
  const scope = held.adoption_scope;
  assert.equal(scope.baseline_head, baseline.head);
  assert.equal(scope.candidate_head, candidate.head);
  assert.equal(scope.baseline_review_digest, baseline.packetPin);
  assert.equal(scope.candidate_review_digest, digest(held.review));
  assert.equal(held.scope_digest, digest(scope));
  const expected = oracle(baseline.head, candidate.file);
  assert.equal(expected.length, 2);
  assert.deepEqual(expected.map(row => row.details.count), [1, 1]);
  assert.notEqual(expected[0].id, expected[1].id);
  assert.deepEqual(scope.changes, expected);
});

test("only an exact affirmative scope adoption publishes a receipt; decline and incomplete evidence stay held", () => {
  const receipt = path("adoption.json");
  const record = decision(), opts = ownerFile("owner-adopt.json", record);
  const bytes = readFileSync(candidate.file), listing = readdirSync(candidate.dir).sort();
  const success = ok(0, ...adoptArgs(candidate, opts, original), "--out", receipt);
  assert.equal(success.adoption_status, "adopted");
  assert.deepEqual(success.receipt, read(receipt));
  assert.equal(success.receipt_digest, digest(read(receipt)));
  assert.equal(success.receipt.owner_record_digest, digest(record));
  assert.equal(success.receipt.scope_digest, held.scope_digest);
  assert.deepEqual(success.receipt.baseline_review, read(packet));
  assert.deepEqual(success.receipt.review, held.review);
  refused(...adoptArgs(candidate, opts, original), "--out", receipt);
  assert.deepEqual(read(receipt), success.receipt);
  const nested = join(candidate.dir, "receipt.json");
  refused(...adoptArgs(candidate, opts, original), "--out", nested);
  assert.equal(existsSync(nested), false);
  const decline = ownerFile("decline.json", decision({ decision: "decline" }));
  const heldFile = path("declined-output.json");
  assert.equal(ok(1, ...adoptArgs(candidate, decline, original), "--out", heldFile).adoption_status, "declined");
  assert.equal(existsSync(heldFile), false);
  assert.equal(ok(1, ...adoptArgs(candidate, opts), "--out", heldFile).adoption_status, "candidate_not_verified");
  const missing = ok(1, "advance", candidate.file, packet, ...scopePins(candidate.head));
  assert.equal(missing.adoption_scope, undefined);
  assert.equal(ok(1, ...adoptArgs(candidate, opts, original, original), "--out", heldFile).adoption_status,
    "candidate_not_verified");
  assert.equal(existsSync(heldFile), false);
  assert.deepEqual(bytes, readFileSync(candidate.file));
  assert.deepEqual(listing, readdirSync(candidate.dir).sort());
  assert.equal(ok(1, "advance", candidate.file, packet, original, ...scopePins(candidate.head)).advance.status,
    "scope_review_required");
});

test("a pinned decision must cover the entire enumerated change set and its human decision fields", () => {
  const [a, b] = held.adoption_scope.changes.map(row => row.id);
  const dest = path("refused.json");
  const records = [
    decision({ change_ids: [a] }), decision({ change_ids: [a, a] }), decision({ change_ids: [a, b, digest("extra")] }),
    decision({ scope_digest: digest("other scope") }), decision({ owner: "" }), decision({ rationale: "" }),
    decision({ authority_reference: "" }), decision({ decision: "always" }),
  ];
  for (const [i, record] of records.entries()) {
    refused(...adoptArgs(candidate, ownerFile("invalid-" + i + ".json", record), original), "--out", dest);
    assert.equal(existsSync(dest), false);
  }
  const record = decision();
  const file = save("edited-owner.json", { ...record, rationale: "Different verification rationale" });
  refused(...adoptArgs(candidate, ["--owner-record", file, "--expect-owner-digest", digest(record)], original), "--out", dest);
  refused(...adoptArgs(candidate, ["--owner-record", file], original), "--out", dest);
  assert.equal(existsSync(dest), false);
});

test("identical final source counts cannot carry a decision to a sibling or a later reclosure", () => {
  const owner = ownerFile("specific-decision.json", decision());
  const otherPacket = path("same-head-different-prior.json");
  const less = ok(1, "gaps", baseline.file, original, "--expect-digest", baseline.head, "--out", otherPacket);
  assert.notEqual(less.review_digest, baseline.packetPin);
  refused("adopt", candidate.file, otherPacket, original, "--from-head", baseline.head, "--expect-digest", candidate.head,
    "--expect-other-digest", less.review_digest, ...owner);
  const sibling = branch(baseline.file, baseline.head, "sibling", [2, 1]);
  const later = branch(candidate.file, candidate.head, "reclosed", [1]);
  const dest = path("unbound.json");
  for (const different of [sibling, later]) {
    const other = ok(1, "advance", different.file, packet, original, ...scopePins(different.head));
    assert.equal(other.advance.status, "scope_review_required");
    assert.notEqual(other.scope_digest, held.scope_digest);
    refused(...adoptArgs(different, owner, original), "--out", dest);
    assert.equal(existsSync(dest), false);
  }
  const clean = branch(baseline.file, baseline.head, "same-scope", [3]);
  const result = ok(1, ...adoptArgs(clean, owner, original, original, original), "--out", dest);
  assert.equal(result.adoption_status, "not_required");
  assert.equal(existsSync(dest), false);
});

test("followup verifies the adopted receipt and original owner record, then holds a new withdrawal", () => {
  const record = decision(), owner = ownerFile("adopting-owner.json", record);
  const receiptFile = path("adopted-receipt.json");
  const adoption = ok(0, ...adoptArgs(candidate, owner, original), "--out", receiptFile);
  const follow = (later, pin, ownerOpts, ...sources) => [
    "followup", later.file, receiptFile, ...sources, "--from-head", candidate.head,
    "--expect-digest", later.head, "--expect-other-digest", pin, ...ownerOpts,
  ];
  const clean = branch(candidate.file, candidate.head, "next-clean", [1]);
  const snapshot = path("fresh-review.json");
  const success = ok(0, ...follow(clean, adoption.receipt_digest, owner, original), "--out", snapshot);
  assert.equal(success.advance.status, "verified_extension");
  assert.equal(success.compared_review_digest, digest(adoption.receipt.review));
  assert.deepEqual(success.prior_adoption, {
    receipt_digest: adoption.receipt_digest, owner_record_digest: digest(record), adopted_head: candidate.head,
  });
  assert.deepEqual(read(snapshot), success.review);
  assert.equal(digest(read(snapshot)), success.review_digest);
  const heldFile = path("held-followup.json");
  const changed = branch(candidate.file, candidate.head, "next-withdrawal", [2, 1]);
  const watched = ok(1, ...follow(changed, adoption.receipt_digest, owner, original), "--out", heldFile);
  assert.equal(watched.advance.status, "scope_review_required");
  assert.equal(watched.review.closeout_verified, true);
  assert.equal(existsSync(heldFile), false);
  const differentDecision = ownerFile("different-human-record.json", decision({ authority_reference: "desk-record-99" }));
  refused(...follow(clean, adoption.receipt_digest, differentDecision, original), "--out", heldFile);
  refused(...follow(clean, digest("stale receipt pin"), owner, original), "--out", heldFile);
  for (const [name, changedReceipt] of [
    ["unrecognized", { format: "incomplete" }],
    ["wrong-scope", { ...adoption.receipt, scope_digest: digest("different scope") }],
    ["changed-review", { ...adoption.receipt, review: { ...adoption.receipt.review, closeout_verified: false } }],
  ]) {
    const changedFile = save(name + ".json", changedReceipt);
    refused("followup", clean.file, changedFile, original, "--from-head", candidate.head,
      "--expect-digest", clean.head, "--expect-other-digest", digest(changedReceipt), ...owner, "--out", heldFile);
  }
  assert.equal(existsSync(heldFile), false);
});

test("missing unverifiable inputs and counted bundles in one revision require distinct acknowledgments", () => {
  const dir = path("mixed"), bad = save("invalid-original.json", { type: "unknown" });
  const opened = ok(0, "open", dir, "mixed", path("manifest.json"), "intake");
  const priorHead = mutate(dir, opened.head, "scan", "desk", original, original, bad);
  const priorArchive = archive(dir, priorHead, "mixed-prior.json"), priorPacket = path("mixed-prior-review.json");
  const before = ok(1, "gaps", priorArchive, original, original, "--expect-digest", priorHead, "--out", priorPacket);
  const revised = mutate(dir, priorHead, "scan", "desk", original);
  const closed = mutate(dir, revised, "close", "lead", "Reconciled");
  const file = archive(dir, closed, "mixed-new.json");
  const pins = ["--from-head", priorHead, "--expect-digest", closed, "--expect-other-digest", before.review_digest];
  const review = ok(1, "advance", file, priorPacket, original, ...pins);
  const scan = read(file).events.find(row => row.hash === revised);
  assert.equal(scan.hash, digest(scan.event));
  const invalid = read(priorArchive).events.at(-1).event.data.observations.find(row => !row.valid);
  const facts = { kind: "invalid_withdrawn", revision: scan.event.revision, event_hash: scan.hash,
    details: { code: invalid.code, before: 1, after: 0, change: "withdrawn" } };
  const changes = review.adoption_scope.changes;
  assert.equal(changes.length, 2);
  assert.deepEqual(changes.find(row => row.kind === "invalid_withdrawn"), { id: digest(facts), ...facts });
  const validId = changes.find(row => row.kind === "bundle_withdrawn").id;
  const partial = decision({ scope_digest: review.scope_digest, change_ids: [validId] });
  refused("adopt", file, priorPacket, original, ...pins, ...ownerFile("partial-mixed.json", partial));
  const fullRecord = decision({ scope_digest: review.scope_digest, change_ids: changes.map(row => row.id) });
  const fullOwner = ownerFile("mixed-accepted.json", fullRecord);
  const receipt = path("mixed-accepted-receipt.json");
  const issued = ok(0, "adopt", file, priorPacket, original, ...pins, ...fullOwner, "--out", receipt);
  const auditOut = path("mixed-withdrawal.json");
  const audit = ok(1, "audit-withdrawal", file, receipt, original, "--change-id", digest(facts),
    "--expect-digest", closed, "--from-head", closed, "--expect-other-digest", issued.receipt_digest, ...fullOwner,
    "--prior-original", original, "--prior-original", original, "--prior-original", bad, "--out", auditOut);
  assert.equal(audit.report.status, "evidence_needed");
  assert.equal(audit.report.before.source_audit.unverified_archived_inputs[0].code, invalid.code);
  assert.equal(audit.report.after.source_evidence_verified, true);
  assert.equal(existsSync(auditOut), false);
});

test("withdrawn approval is bound to the removal event and the displaced approval's exact evidence", () => {
  const projection = path("receipt.json");
  const projected = spawnSync(process.execPath, [cli, "bundle", "receipt", original, "--out", projection], { encoding: "utf8" });
  assert.equal(projected.status, 0, projected.stderr);
  const config = read(path("manifest.json"));
  config.actions[0].minimum_profile = "receipt";
  const dir = path("approval-change");
  const opened = ok(0, "open", dir, "approval-case", save("receipt-manifest.json", config), "intake");
  const scanned = ok(0, "scan", dir, "desk", projection, "--expect-digest", opened.head);
  const issue = scanned.issues.find(row => row.reason === "semantics_not_checked").id;
  const oldDoc = save("support-old.json", { ticket: "first" }), newDoc = save("support-new.json", { ticket: "replacement" });
  function approve(assigned, file) {
    const proposed = mutate(dir, assigned, "propose", "owner", issue, file, "Reviewed evidence");
    return mutate(dir, proposed, "decide", "reviewer", issue, "approve", "Reviewed proposal");
  }
  const assigned = mutate(dir, scanned.head, "assign", "clerk", issue, "owner");
  const previousDecision = approve(assigned, oldDoc);
  const baselineHead = mutate(dir, previousDecision, "close", "lead", "Closed");
  const priorArchive = archive(dir, baselineHead, "previous-approval.json"), priorPacket = path("approval-baseline.json");
  const prior = ok(0, "gaps", priorArchive, projection, "--supporting-document", oldDoc,
    "--expect-digest", baselineHead, "--out", priorPacket);
  const reopened = mutate(dir, baselineHead, "reopen", "lead", "Reconsider support");
  const current = mutate(dir, reopened, "scan", "desk", projection);
  const removedAt = mutate(dir, current, "assign", "clerk", issue, "owner");
  const newDecision = approve(removedAt, newDoc);
  const closed = mutate(dir, newDecision, "close", "lead", "Reviewed replacement");
  const file = archive(dir, closed, "updated-approval.json");
  const result = ok(1, "advance", file, priorPacket, projection, "--supporting-document", newDoc,
    "--from-head", baselineHead, "--expect-digest", closed, "--expect-other-digest", prior.review_digest);
  const withdrawal = read(file).events.find(row => row.hash === removedAt);
  assert.equal(withdrawal.event.type, "assign");
  assert.equal(withdrawal.hash, digest(withdrawal.event));
  const facts = { kind: "approval_withdrawn", revision: withdrawal.event.revision, event_hash: withdrawal.hash,
    details: { issue_id: issue, decision_hash: previousDecision, evidence_digest: digest(read(oldDoc)) } };
  assert.deepEqual(result.adoption_scope.changes, [{ ...facts, id: digest(facts) }]);
  // Fresh recovery needs the displaced document as well as the replacement.
  const explicit = decision({ scope_digest: result.scope_digest, change_ids: [digest(facts)], owner: "synthetic-custodian" });
  const human = ownerFile("support-recovery-owner.json", explicit);
  const issued = ok(0, "adopt", file, priorPacket, projection, "--from-head", baselineHead, "--expect-digest", closed,
    "--expect-other-digest", prior.review_digest, "--supporting-document", newDoc, ...human);
  const recovery = ["recover-adoption", file, save("support-index.json", issued.lineage), projection,
    "--from-head", baselineHead, "--expect-digest", closed, "--expect-other-digest", issued.lineage_digest,
    "--link", "1", "--owner-record", human[1], "--prior-original", projection];
  const recovered = ok(0, ...recovery, "--prior-support", oldDoc, "--supporting-document", newDoc);
  assert.equal(recovered.receipt_digest, issued.receipt_digest);
  const beforeRev = facts.revision - 1, afterRev = facts.revision;
  const reviewFlags = [file, priorPacket, projection, "--from-head", baselineHead, "--expect-digest", closed,
    "--expect-other-digest", prior.review_digest, "--supporting-document", newDoc,
    "--at-original", beforeRev + "=" + projection, "--at-original", afterRev + "=" + projection];
  const proof = ok(0, "review-scope", ...reviewFlags, "--at-support", beforeRev + "=" + oldDoc);
  const misplacedReport = ok(1, "review-scope", ...reviewFlags, "--at-support", afterRev + "=" + oldDoc);
  assert.equal(proof.reviewed_status, "ready_for_owner");
  assert.ok(misplacedReport.evidence_review.states[0].support_gaps.some(row => row.kind === "missing_support"));
  assert.ok(misplacedReport.evidence_review.states[1].support_gaps.some(row => row.kind === "unexpected_support"));
  const reviewedOwner = ownerFile("receive-support-owner.json", {
    format: "rail-reviewed-owner-decision/v1", evidence_digest: proof.evidence_digest, decision_record: explicit,
  });
  const reviewedHandoff = path("receive-support-handoff.json");
  const adopted = ok(0, "adopt-reviewed", ...reviewFlags, "--at-support", beforeRev + "=" + oldDoc,
    ...reviewedOwner, "--out", reviewedHandoff);
  const laterDir = path("receive-support-later");
  ok(0, "restore", laterDir, file, "--expect-digest", closed);
  const laterOpened = mutate(laterDir, closed, "reopen", "lead", "Recheck active receipt support");
  const laterScanned = mutate(laterDir, laterOpened, "scan", "desk", projection);
  const laterHead = mutate(laterDir, laterScanned, "close", "lead", "Active support retained");
  const laterFile = archive(laterDir, laterHead, "receive-later-active-support.json");
  const receive = ["receive-reviewed", laterFile, reviewedHandoff, projection, "--from-head", closed,
    "--expect-digest", laterHead, "--expect-other-digest", adopted.handoff_digest, ...reviewedOwner,
    "--at-original", beforeRev + "=" + projection, "--at-original", afterRev + "=" + projection,
    "--adopted-original", projection];
  const priorSupport = ["--at-support", beforeRev + "=" + oldDoc];
  const endpointSupport = ["--adopted-support", newDoc];
  const currentSupport = ["--supporting-document", newDoc];
  assert.equal(ok(0, ...receive, ...priorSupport, ...endpointSupport, ...currentSupport).reception_status, "received");
  const noHistorical = ok(1, ...receive, ...endpointSupport, ...currentSupport);
  assert.equal(noHistorical.reception_status, "prior_evidence_needed");
  assert.equal(noHistorical.prior_replay.evidence_review.states[0].support_verified, false);
  const noAdopted = ok(1, ...receive, ...priorSupport, ...currentSupport);
  assert.equal(noAdopted.reception_status, "prior_evidence_needed");
  assert.equal(noAdopted.prior_replay.adopted_review.support_verified, false);
  const noLater = ok(1, ...receive, ...priorSupport, ...endpointSupport);
  assert.equal(noLater.reception_status, "candidate_not_verified");
  assert.equal(noLater.review.support_verified, false);
  const auditReceipt = save("approval-event-receipt.json", issued.receipt);
  const auditArgs = ["audit-withdrawal", file, auditReceipt, projection, "--change-id", digest(facts),
    "--from-head", closed, "--expect-digest", closed, "--expect-other-digest", issued.receipt_digest,
    ...human, "--prior-original", projection];
  const historical = ok(0, ...auditArgs, "--prior-support", oldDoc).report;
  assert.equal(historical.event_type, "assign");
  assert.deepEqual(historical.change, { ...facts, id: digest(facts) });
  assert.deepEqual(historical.before.approvals.map(row => row.evidence_digest), [digest(read(oldDoc))]);
  assert.deepEqual(historical.after.approvals, []);
  assert.equal(historical.after.head, removedAt);
  assert.equal(historical.before.head, withdrawal.event.previous);
  const wrongDocs = ok(1, ...auditArgs, "--prior-support", newDoc, "--supporting-document", newDoc);
  assert.ok(wrongDocs.report.before.support_gaps.some(row => row.kind === "missing_support"));
  assert.ok(wrongDocs.report.after.support_gaps.some(row => row.kind === "unexpected_support"));
  assert.equal(wrongDocs.report_published, false);
  const dest = path("misplaced-support.json");
  const misplaced = ok(1, ...recovery, "--prior-support", newDoc, "--supporting-document", oldDoc, "--out", dest);
  assert.equal(misplaced.recovery_status, "evidence_needed");
  assert.ok(misplaced.baseline_review.gaps.some(gap => gap.kind === "missing_support" && gap.target.evidence_digest === digest(read(oldDoc))));
  assert.ok(misplaced.adopted_review.gaps.some(gap => gap.kind === "missing_support" && gap.target.evidence_digest === digest(read(newDoc))));
  assert.equal(existsSync(dest), false);
});

test("consecutive withdrawals retain both owner decisions and a third one remains held", () => {
  const firstRecord = decision({ owner: "synthetic-review-desk" });
  const firstOwner = ownerFile("chain-owner-one.json", firstRecord);
  const firstReceipt = path("chain-receipt-one.json");
  const first = ok(0, ...adoptArgs(candidate, firstOwner, original), "--out", firstReceipt);
  const receiptLink = receipt => ({ adopted_head: receipt.scope.candidate_head, receipt_digest: digest(receipt),
    owner_record_digest: receipt.owner_record_digest });
  const index1 = { format: "rail-adoption-lineage/v1", first_head: baseline.head, links: [receiptLink(read(firstReceipt))] };
  assert.deepEqual(first.lineage, index1);
  assert.equal(first.lineage_digest, digest(index1));
  function args(cmd, later, index, files, sources = [original], firstHead = baseline.head) {
    return [cmd, later.file, save("chain-input.json", index), ...sources, "--from-head", firstHead,
      "--expect-digest", later.head, "--expect-other-digest", digest(index),
      ...files.flatMap(([r, d]) => ["--chain-receipt", r, "--chain-decision", d])];
  }
  const pairs = [[firstReceipt, firstOwner[1]]];
  const secondCase = branch(candidate.file, candidate.head, "chain-second", [2, 1]);
  const secondHeld = ok(1, ...args("lineage", secondCase, index1, pairs));
  const secondChange = oracle(candidate.head, secondCase.file);
  assert.equal(secondHeld.advance.status, "scope_review_required");
  assert.deepEqual(secondHeld.adoption_scope.changes, secondChange);
  assert.notEqual(secondChange[0].id, firstRecord.change_ids.at(-1));
  const out = path("chain-receipt-two.json");
  const extend = args("extend-adoption", secondCase, index1, pairs);
  refused(...extend, ...firstOwner, "--out", out);
  const secondRecord = decision({ scope_digest: secondHeld.scope_digest, change_ids: secondChange.map(row => row.id),
    owner: "synthetic-second-desk", rationale: "Synthetic second count correction." });
  const secondOwner = ownerFile("chain-owner-two.json", secondRecord);
  const decline = ownerFile("chain-decline.json", { ...secondRecord, decision: "decline" });
  assert.equal(ok(1, ...extend, ...decline, "--out", out).adoption_status, "declined");
  assert.equal(ok(1, ...args("extend-adoption", secondCase, index1, pairs, []), ...secondOwner, "--out", out)
    .adoption_status, "candidate_not_verified");
  assert.equal(existsSync(out), false);
  const second = ok(0, ...extend, ...secondOwner, "--out", out);
  const index2 = { ...index1, links: [...index1.links, receiptLink(read(out))] };
  assert.deepEqual(second.lineage, index2);
  assert.equal(second.lineage_digest, digest(index2));
  assert.equal(second.verified_prior_lineage.links_verified, 1);
  pairs.push([out, secondOwner[1]]);
  const later = branch(secondCase.file, secondCase.head, "chain-clean-later", [1]);
  const clean = ok(0, ...args("lineage", later, index2, pairs), "--out", path("chain-clean.json"));
  assert.equal(clean.advance.status, "verified_extension");
  assert.deepEqual(clean.verified_prior_lineage, { index_digest: digest(index2), first_head: baseline.head,
    links_verified: 2, last_adopted_head: secondCase.head });
  assert.equal(digest(read(path("chain-clean.json"))), clean.review_digest);

  const third = branch(secondCase.file, secondCase.head, "third-withdrawal", [2, 1]);
  const unopened = path("chain-no-packet.json");
  const fresh = ok(1, ...args("lineage", third, index2, pairs), "--out", unopened);
  assert.deepEqual(fresh.adoption_scope.changes, oracle(secondCase.head, third.file));
  assert.notEqual(fresh.scope_digest, secondHeld.scope_digest);
  refused(...args("extend-adoption", third, index2, pairs), ...secondOwner, "--out", unopened);
  for (const [index, files] of [
    [{ ...index2, links: index2.links.slice(1) }, pairs.slice(1)],
    [{ ...index2, links: [...index2.links].reverse() }, [...pairs].reverse()],
    [index2, [pairs[0], pairs[0]]], [index2, [[firstReceipt, secondOwner[1]], pairs[1]]],
    [index2, pairs.slice(1)], [{ ...index2, first_head: candidate.head }, pairs],
  ]) refused(...args("lineage", later, index, files), "--out", unopened);
  const truncated = ok(1, ...args("lineage", later, index1, pairs.slice(0, 1)), "--out", unopened);
  assert.equal(truncated.advance.status, "scope_review_required");
  assert.deepEqual(truncated.adoption_scope.changes, oracle(candidate.head, later.file));
  const sibling = branch(candidate.file, candidate.head, "chain-sibling", [1]);
  refused(...args("lineage", sibling, index2, pairs), "--out", unopened);
  assert.equal(existsSync(unopened), false);

  // Each receipt can be legitimate in isolation while their shared head has two different gap packets.
  const alt = path("chain-shared-head-other-review.json");
  const less = ok(1, "gaps", candidate.file, "--expect-digest", candidate.head, "--out", alt);
  const altArgs = [secondCase.file, alt, original, "--from-head", candidate.head,
    "--expect-digest", secondCase.head, "--expect-other-digest", less.review_digest];
  const alternateScope = ok(1, "advance", ...altArgs);
  const altRecord = { ...secondRecord, scope_digest: alternateScope.scope_digest };
  const altOwner = ownerFile("chain-alt-owner.json", altRecord), altReceipt = path("chain-alt-receipt.json");
  ok(0, "adopt", ...altArgs, ...altOwner, "--out", altReceipt);
  const oldPartial = ok(0, "adopt", ...altArgs, ...altOwner);
  const oldIndex = save("incomplete-history-index.json", oldPartial.lineage);
  const cannotRecover = ["recover-adoption", later.file, oldIndex, original, "--from-head", candidate.head,
    "--expect-digest", later.head, "--expect-other-digest", oldPartial.lineage_digest, "--link", "1",
    "--owner-record", altOwner[1], "--out", unopened];
  assert.equal(ok(1, ...cannotRecover).recovery_status, "evidence_needed");
  assert.equal(ok(1, ...cannotRecover, "--prior-original", original).recovery_status, "decision_not_reproduced");
  assert.equal(existsSync(unopened), false);
  const discontinuous = { ...index1, links: [...index1.links, receiptLink(read(altReceipt))] };
  const disjoint = run(...args("lineage", later, discontinuous, [pairs[0], [altReceipt, altOwner[1]]]), "--out", unopened);
  assert.notEqual(disjoint.status, 0);
  assert.match(disjoint.stderr, /preceding head and exact gap packet/);
  assert.equal(existsSync(unopened), false);
});

test("recover either indexed receipt from fresh historical evidence, then use it in a restored handoff", () => {
  const record = decision({ owner: "synthetic-custodian" }), firstOwner = ownerFile("restore-owner1.json", record);
  const first = ok(0, ...adoptArgs(candidate, firstOwner, original));
  const next = branch(candidate.file, candidate.head, "restore-withdrawal", [2, 1]);
  const firstIndex = save("restore-index1.json", first.lineage), firstCopy = save("retained-for-issue.json", first.receipt);
  const priorChain = [next.file, firstIndex, original, "--from-head", baseline.head, "--expect-digest", next.head,
    "--expect-other-digest", first.lineage_digest, "--chain-receipt", firstCopy, "--chain-decision", firstOwner[1]];
  const hold = ok(1, "lineage", ...priorChain);
  const secondOwner = ownerFile("restore-owner2.json", decision({ owner: "synthetic-review",
    scope_digest: hold.scope_digest, change_ids: oracle(candidate.head, next.file).map(row => row.id) }));
  const second = ok(0, "extend-adoption", ...priorChain, ...secondOwner);
  const later = branch(next.file, next.head, "restore-continuation", [1]);
  const restored = path("recovered-custody-journal");
  ok(0, "restore", restored, later.file, "--expect-digest", later.head);
  const sealed = archive(restored, later.head, "independent-recovery-archive.json");
  const index = save("restore-index2.json", second.lineage);
  function args(number, owner, originalFiles, priorFiles, overrides = {}) {
    return ["recover-adoption", overrides.archive ?? sealed, overrides.index ?? index, ...originalFiles,
      "--from-head", baseline.head, "--expect-digest", overrides.head ?? later.head,
      "--expect-other-digest", overrides.pin ?? second.lineage_digest, "--link", String(number),
      "--owner-record", owner[1], ...priorFiles.flatMap(file => ["--prior-original", file])];
  }
  const recovered = [];
  for (const [i, prior, owner, reference] of [[1, [original, original, original], firstOwner, first], [2, [original], secondOwner, second]]) {
    const out = path("rebuilt-receipt-" + i + ".json");
    const report = ok(0, ...args(i, owner, [original], prior), "--out", out);
    assert.equal(report.recovery_status, "recovered");
    assert.equal(report.receipt_published, true);
    assert.equal(report.receipt_digest, digest(reference.receipt));
    assert.deepEqual(read(out), reference.receipt);
    assert.equal(report.link_number, i);
    assert.equal(report.baseline_review.source_verified, true);
    assert.equal(report.adopted_review.closeout_verified, true);
    refused(...args(i, owner, [original], prior), "--out", out);
    assert.equal(digest(read(out)), reference.receipt_digest);
    recovered.push(out);
  }
  const complete = ok(0, "lineage", sealed, index, original, "--from-head", baseline.head, "--expect-digest", later.head,
    "--expect-other-digest", second.lineage_digest, "--chain-receipt", recovered[0], "--chain-decision", firstOwner[1],
    "--chain-receipt", recovered[1], "--chain-decision", secondOwner[1]);
  assert.equal(complete.verified_prior_lineage.links_verified, 2);
  const untouched = path("failed-recovery.json");
  const short = ok(1, ...args(1, firstOwner, [original], [original, original]), "--out", untouched);
  assert.equal(short.baseline_review.gaps.find(row => row.kind === "missing_bundle").quantity, 1);
  assert.equal(short.adopted_review.closeout_verified, true);
  assert.equal(short.recovery_status, "evidence_needed");
  assert.equal(short.receipt, undefined);
  const surplus = ok(1, ...args(1, firstOwner, [original, original], [original, original, original]), "--out", untouched);
  assert.equal(surplus.adopted_review.gaps.find(row => row.kind === "surplus_bundle").quantity, 1);
  const nested = join(restored, "recovery.json");
  refused(...args(2, secondOwner, [original], [original]), "--out", nested);
  assert.equal(existsSync(nested), false);
  const noNew = ok(1, ...args(2, secondOwner, [], [original]), "--out", untouched);
  assert.equal(noNew.baseline_review.source_verified, true);
  assert.equal(noNew.adopted_review.closeout_verified, false);
  refused(...args(2, firstOwner, [original], [original]), "--out", untouched);
  const wrong = structuredClone(second.lineage);
  wrong.links[0].receipt_digest = second.receipt_digest;
  const badPin = ok(1, ...args(1, firstOwner, [original], [original, original, original],
    { index: save("substituted-receipt-pin.json", wrong), pin: digest(wrong) }), "--out", untouched);
  assert.equal(badPin.recovery_status, "receipt_pin_mismatch");
  assert.equal(badPin.receipt, undefined);
  const sibling = branch(candidate.file, candidate.head, "restore-sibling", [1]);
  refused(...args(1, firstOwner, [original], [original, original, original], { archive: sibling.file, head: sibling.head }), "--out", untouched);
  refused(...args(3, firstOwner, [original], [original]), "--out", untouched);
  assert.equal(existsSync(untouched), false);
});

test("a restored archive verifies the evidence at each accepted withdrawal revision", () => {
  const full = decision({ owner: "synthetic-revision-review" }), owner = ownerFile("event-owner.json", full);
  const receipt = path("event-receipt.json");
  const accepted = ok(0, ...adoptArgs(candidate, owner, original), "--out", receipt);
  const restored = path("event-restore");
  ok(0, "restore", restored, candidate.file, "--expect-digest", candidate.head);
  const sealed = archive(restored, candidate.head, "event-restored-export.json");
  const rows = read(sealed).events, changes = oracle(baseline.head, sealed);
  assert.deepEqual(changes.map(row => row.details.count), [1, 1]);
  const scopes = ["--from-head", candidate.head, "--expect-digest", candidate.head,
    "--expect-other-digest", accepted.receipt_digest, ...owner];
  const file = path("event-evidence.json"), failed = path("failed-event.json");
  function audit(i, before, after, destination, target = sealed) {
    return ["audit-withdrawal", target, receipt, ...Array(after).fill(original), ...scopes, "--change-id", changes[i].id,
      ...Array.from({ length: before }, () => ["--prior-original", original]).flat(), "--out", destination];
  }
  // The two reductions have identical quantities but start from three and two copies respectively.
  for (const [i, count] of [3, 2].entries()) {
    const dest = i === 0 ? file : path("another-event-evidence.json");
    const positive = ok(0, ...audit(i, count, count - 1, dest));
    const report = read(dest), transition = rows[changes[i].revision - 1];
    assert.deepEqual(positive.report, report);
    assert.equal(positive.report_digest, digest(report));
    assert.equal(report.status, "withdrawal_evidence_verified");
    assert.equal(report.change.id, changes[i].id);
    assert.equal(report.before.head, transition.event.previous);
    assert.equal(report.after.head, digest(transition.event));
    assert.equal(report.before.source_audit.recorded_inputs, count);
    assert.equal(report.after.source_audit.recorded_inputs, count - 1);
    assert.equal(report.before.source_audit.current_scan, i !== 0);
    assert.equal(report.before.source_evidence_verified, true);
    refused(...audit(i, count, count - 1, dest));
    assert.equal(digest(read(dest)), positive.report_digest);
  }
  const short = ok(1, ...audit(1, 1, 1, failed));
  assert.equal(short.report.before.source_audit.missing[0].count, 1);
  assert.equal(short.report.after.source_evidence_verified, true);
  const swapped = ok(1, ...audit(1, 1, 2, failed));
  assert.equal(swapped.report.after.source_audit.unexpected[0].count, 1);
  const other = branch(baseline.file, baseline.head, "event-sibling", [2, 1]);
  refused("audit-withdrawal", other.file, receipt, original, "--from-head", candidate.head, "--expect-digest", other.head,
    "--expect-other-digest", accepted.receipt_digest, ...owner, "--change-id", changes[1].id, "--out", failed);
  refused("audit-withdrawal", sealed, receipt, original, ...scopes, "--change-id", digest("unrelated event"), "--out", failed);
  refused(...audit(1, 2, 1, join(restored, "audit.json")));
  assert.equal(existsSync(failed), false);
});

test("a pre-decision scope review closes evidence gaps before an owner-bound adoption", () => {
  const restored = path("predecision-journal");
  ok(0, "restore", restored, candidate.file, "--expect-digest", candidate.head);
  const archiveFile = archive(restored, candidate.head, "predecision-archive.json");
  const changes = oracle(baseline.head, archiveFile), rows = read(archiveFile).events;
  const revisions = [...new Set(changes.flatMap(change => [change.revision - 1, change.revision]))].sort((a, b) => a - b);
  const counts = revisions.map(rev => rows.slice(0, rev).filter(row => row.event.type === "scan").at(-1).event.data.observations.length);
  assert.deepEqual(counts, [3, 2, 1]);
  const args = [archiveFile, packet, original, ...scopePins(candidate.head)];
  function at(quantities) {
    return quantities.flatMap((quantity, i) => Array.from({ length: quantity }, () =>
      ["--at-original", revisions[i] + "=" + original]).flat());
  }
  const short = at([3, 1, 1]), good = at(counts), failed = path("predecision-unpublished.json");
  const held = ok(1, "review-scope", ...args, ...short, "--out", failed);
  assert.deepEqual(held.evidence_review.scope.changes, changes);
  assert.equal(held.evidence_review.states[1].missing[0].count, 1);
  assert.equal(held.evidence_review.states[1].sources_verified, false);
  assert.equal(held.artifact_published, false);

  const verifiedFile = path("predecision-review.json");
  const ready = ok(0, "review-scope", ...args, ...good, "--out", verifiedFile);
  assert.equal(ready.reviewed_status, "ready_for_owner");
  assert.deepEqual(ready.evidence_review.states.map(row => row.head), revisions.map(i => rows[i - 1].hash));
  assert.equal(ready.evidence_digest, digest(read(verifiedFile)));
  const decisionRecord = decision({ owner: "synthetic-review-desk", change_ids: changes.map(row => row.id) });
  function envelope(ref = ready.evidence_digest, decision = decisionRecord) {
    return { format: "rail-reviewed-owner-decision/v1", evidence_digest: ref, decision_record: decision };
  }
  const owner = ownerFile("predecision-owner.json", envelope());
  assert.equal(ok(1, "adopt-reviewed", ...args, ...short, ...owner, "--out", failed).reviewed_status, "evidence_needed");
  assert.equal(ok(1, "adopt-reviewed", archiveFile, packet, ...scopePins(candidate.head), ...good, ...owner,
    "--out", failed).reviewed_status, "candidate_not_verified");
  for (const [name, record] of [
    ["short", envelope(held.evidence_digest)],
    ["subset", envelope(ready.evidence_digest, { ...decisionRecord, change_ids: [changes[0].id] })],
    ["unbound", decisionRecord],
  ]) refused("adopt-reviewed", ...args, ...good, ...ownerFile(name + "-binding.json", record), "--out", failed);
  const decline = envelope(ready.evidence_digest, { ...decisionRecord, decision: "decline" });
  assert.equal(ok(1, "adopt-reviewed", ...args, ...good, ...ownerFile("predecision-decline.json", decline),
    "--out", failed).reviewed_status, "declined");
  refused("review-scope", ...args, ...good, "--at-original", "1=" + original, "--out", failed);
  const sibling = branch(baseline.file, baseline.head, "another-predecision-candidate", [2, 1]);
  refused("adopt-reviewed", sibling.file, packet, original, ...scopePins(sibling.head), ...good, ...owner, "--out", failed);
  refused("adopt-reviewed", ...args, ...good, "--owner-record", owner[1], "--expect-owner-digest", digest("wrong owner"),
    "--out", failed);
  assert.equal(existsSync(failed), false);

  const handoffFile = path("predecision-handoff.json");
  const issued = ok(0, "adopt-reviewed", ...args, ...good, ...owner, "--out", handoffFile);
  assert.equal(issued.handoff_digest, digest(read(handoffFile)));
  const handoff = issued.handoff;
  assert.equal(handoff.reviewed_owner_digest, digest(envelope()));
  assert.equal(handoff.owner_record_digest, digest(decisionRecord));
  assert.equal(handoff.evidence_digest, ready.evidence_digest);
  assert.deepEqual(handoff.evidence_review, read(verifiedFile));
  const inner = ownerFile("predecision-inner.json", decisionRecord);
  const old = ok(0, ...adoptArgs(candidate, inner, original));
  assert.deepEqual(handoff.receipt, old.receipt);
  assert.deepEqual(handoff.lineage, old.lineage);
  const next = branch(archiveFile, candidate.head, "predecision-later-withdrawal", [2, 1]);
  const follow = ok(1, "followup", next.file, save("predecision-compatible.json", handoff.receipt),
    original, "--from-head", candidate.head, "--expect-digest", next.head,
    "--expect-other-digest", handoff.receipt_digest, ...inner);
  assert.equal(follow.advance.status, "scope_review_required");
  assert.deepEqual(follow.adoption_scope.changes, oracle(candidate.head, next.file));
  refused("adopt-reviewed", ...args, ...good, ...owner, "--out", handoffFile);
  refused("adopt-reviewed", ...args, ...good, ...owner, "--out", join(restored, "nested.json"));
  assert.equal(existsSync(join(restored, "nested.json")), false);
});

test("a receiving desk independently replays the reviewed handoff against a later archive", async t => {
  const events = read(candidate.file).events;
  const changes = oracle(baseline.head, candidate.file);
  const revisions = [...new Set(changes.flatMap(change => [change.revision - 1, change.revision]))].sort((a, b) => a - b);
  const counts = revisions.map(revision => events.slice(0, revision).filter(({ event }) => event.type === "scan")
    .at(-1).event.data.observations.length);
  assert.deepEqual(counts, [3, 2, 1]);

  const originalsAt = quantities => quantities.flatMap((count, index) =>
    Array.from({ length: count }, () => ["--at-original", revisions[index] + "=" + original]).flat());
  const history = originalsAt(counts);
  const ready = ok(0, "review-scope", candidate.file, packet, original,
    ...scopePins(candidate.head), ...history);
  const record = decision({ owner: "synthetic-receiving-desk", change_ids: changes.map(change => change.id) });
  const envelope = { format: "rail-reviewed-owner-decision/v1", evidence_digest: ready.evidence_digest,
    decision_record: record };
  const owner = ownerFile("receive-owner-envelope.json", envelope);
  const handoffFile = path("receive-handoff.json");
  const issued = ok(0, "adopt-reviewed", candidate.file, packet, original,
    ...scopePins(candidate.head), ...history, ...owner, "--out", handoffFile);
  const handoff = read(handoffFile);
  const handoffPin = digest(handoff);
  assert.equal(handoffPin, issued.handoff_digest);
  assert.equal(handoff.reviewed_owner_digest, digest(envelope));
  const adopted = ["--adopted-original", original];
  const later = branch(candidate.file, candidate.head, "receive-later-restored", [1]);
  const request = (target, current, prior = history, endpoint = adopted, file = handoffFile, pin = handoffPin, decisionArgs = owner) =>
    ["receive-reviewed", target.file, file, ...current, "--from-head", candidate.head, "--expect-digest", target.head,
      "--expect-other-digest", pin, ...decisionArgs, ...prior, ...endpoint];
  const blocked = path("receive-withheld-output.json");

  await t.test("a clean restored descendant reproduces ordinary gaps and followup", () => {
    const priorArchive = readFileSync(candidate.file), artifact = readFileSync(handoffFile);
    const before = readdirSync(later.dir).sort(), destination = path("receive-promoted.json");
    const received = ok(0, ...request(later, [original]), "--out", destination);
    assert.equal(received.reception_status, "received");
    assert.deepEqual(received.prior_replay.evidence_review, ready.evidence_review);
    assert.deepEqual(received.prior_replay.adopted_review, handoff.receipt.review);
    assert.deepEqual(read(destination), received.review);
    assert.equal(digest(received.review), received.review_digest);
    const fresh = ok(0, "gaps", later.file, original, "--expect-digest", later.head);
    assert.deepEqual(received.review, fresh.review);
    const ordinary = ok(0, "followup", later.file, save("receive-inner-receipt.json", handoff.receipt),
      original, "--from-head", candidate.head, "--expect-digest", later.head,
      "--expect-other-digest", handoff.receipt_digest, ...ownerFile("receive-inner-owner.json", record));
    assert.equal(received.review_digest, ordinary.review_digest);
    assert.deepEqual(received.review, ordinary.review);
    refused(...request(later, [original]), "--out", destination);
    const nested = join(later.dir, "receive.json");
    refused(...request(later, [original]), "--out", nested);
    assert.equal(existsSync(nested), false);
    assert.deepEqual(readdirSync(later.dir).sort(), before);
    assert.deepEqual(readFileSync(handoffFile), artifact);
    assert.deepEqual(readFileSync(candidate.file), priorArchive);
  });

  await t.test("historical, adopted and current originals must each be submitted to their own review", () => {
    const incomplete = ok(1, ...request(later, [original], originalsAt([3, 1, 1])), "--out", blocked);
    assert.equal(incomplete.reception_status, "prior_evidence_needed");
    const middle = incomplete.prior_replay.evidence_review.states.find(row => row.revision === revisions[1]);
    assert.equal(middle.sources_verified, false);
    assert.equal(middle.missing[0].count, 1);
    const endpoint = ok(1, ...request(later, [original], history, []), "--out", blocked);
    assert.equal(endpoint.reception_status, "prior_evidence_needed");
    assert.equal(endpoint.prior_replay.adopted_review.closeout_verified, false);
    const current = ok(1, ...request(later, []), "--out", blocked);
    assert.equal(current.reception_status, "candidate_not_verified");
    assert.equal(current.review.closeout_verified, false);
    assert.equal(existsSync(blocked), false);
  });

  await t.test("a temporary later withdrawal is held even when the current packet verifies", () => {
    const withdrawn = branch(candidate.file, candidate.head, "receive-later-withdrawal", [2, 1]);
    const held = ok(1, ...request(withdrawn, [original]), "--out", blocked);
    assert.equal(held.reception_status, "scope_review_required");
    assert.equal(held.review.closeout_verified, true);
    assert.equal(existsSync(blocked), false);
  });

  await t.test("wrong branches, substituted decisions and internally inconsistent re-pinned handoffs fail before publication", () => {
    const sibling = branch(baseline.file, baseline.head, "receive-sibling", [2, 1]);
    refused(...request(sibling, [original]), "--out", blocked);
    refused(...request(candidate, [original]), "--out", blocked);
    refused(...request(later, [original], history, adopted, handoffFile, digest("another handoff")), "--out", blocked);
    const replacement = { ...envelope, decision_record: { ...record, authority_reference: "different authority" } };
    refused(...request(later, [original], history, adopted, handoffFile, handoffPin,
      ownerFile("receive-replaced-envelope.json", replacement)), "--out", blocked);
    const lineage = { ...handoff.lineage, first_head: digest("different anchor") };
    const receipt = { ...handoff.receipt, owner_record_digest: digest("different decision") };
    for (const [name, modified] of [
      ["lineage", { ...handoff, lineage, lineage_digest: digest(lineage) }],
      ["receipt", { ...handoff, receipt, receipt_digest: digest(receipt) }],
      ["review", { ...handoff, evidence_digest: digest("missing evidence") }],
    ]) {
      const file = save("receive-inconsistent-" + name + ".json", modified);
      refused(...request(later, [original], history, adopted, file, digest(modified)), "--out", blocked);
    }
    assert.equal(existsSync(blocked), false);
  });
});
