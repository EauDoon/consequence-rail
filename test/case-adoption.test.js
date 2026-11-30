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
});
