import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { digest } from "../src/canonical.js";

const cli = fileURLToPath(new URL("../cmd/crctl.js", import.meta.url));
const original = fileURLToPath(new URL("../conformance/archive-audit-refund.json", import.meta.url));
const bundle = JSON.parse(readFileSync(original, "utf8"));

function invoke(...args) {
  const run = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  assert.ifError(run.error);
  assert.notEqual(run.status, null, run.stderr);
  return run;
}

function json(code, ...args) {
  const { stdout, stderr, status } = invoke(...args);
  assert.equal(status, code, stderr || stdout);
  assert.equal(stderr, "");
  return JSON.parse(stdout);
}

function refuse(...args) {
  const { stdout, stderr, status } = invoke(...args);
  assert.notEqual(status, 0);
  assert.equal(stdout, "");
  assert.ok(stderr);
}

function workflow(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "rail-gap-review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const journal = join(dir, "case");
  const save = (name, data) => {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(data));
    return path;
  };
  const manifest = save("expectations.json", { format: "rail-closeout/v1", actions: [{
    action_digest: bundle.action.action_digest, allowed_outcomes: ["settled"],
    minimum_profile: "audit", require_enforced: true, ...overrides,
  }] });
  const opened = json(0, "case", "open", journal, "receiving-desk", manifest, "registrar");
  const update = (previous, command, ...args) =>
    json(0, "case", command, journal, ...args, "--expect-digest", previous.head);
  const archive = (state, name) => {
    const path = join(dir, name);
    json(0, "case", "export", journal, "--out", path, "--expect-digest", state.head);
    return path;
  };
  return { dir, journal, opened, update, archive, save };
}

function gaps(status, archive, head, ...args) {
  const packet = json(status, "case", "gaps", archive, ...args, "--expect-digest", head);
  assert.equal(packet.review_digest, digest(packet.review));
  assert.equal(packet.review.case_head, head);
  assert.equal(packet.review.case_id, "receiving-desk");
  assert.equal(typeof packet.review.status, "string");
  return packet;
}

function recheck(status, archive, head, previous, pin, ...args) {
  const packet = json(status, "case", "recheck", archive, previous, ...args,
    "--expect-digest", head, "--expect-other-digest", pin);
  assert.equal(packet.review_digest, digest(packet.review));
  return packet;
}

test("counted gaps survive handoff and recheck reports partial, complete and regressing deliveries", t => {
  const f = workflow(t);
  const invalid = f.save("earlier-invalid.json", { observation: "unverified" });
  const priorScan = f.update(f.opened, "scan", "intake", invalid);
  const scanned = f.update(priorScan, "scan", "intake", original, original, original);
  const closed = f.update(scanned, "close", "lead", "All expected receipts present");
  const archive = f.archive(closed, "archive.json");
  const journalBefore = readdirSync(f.journal).sort();
  const initialFile = join(f.dir, "initial.json");
  const initial = gaps(1, archive, closed.head, "--out", initialFile);
  const need = initial.review.gaps.find(g => g.kind === "missing_bundle");
  assert.equal(need.quantity, 3);
  assert.equal(initial.review.scan_revision, scanned.revision);
  assert.equal(initial.review.source_verified, false);
  assert.equal(initial.review.closeout_verified, false);
  assert.deepEqual(JSON.parse(readFileSync(initialFile, "utf8")), initial.review);
  assert.ok(!JSON.stringify(initial.review).includes(f.dir));
  assert.ok(!JSON.stringify(initial.review).includes(original));
  assert.equal(gaps(1, archive, closed.head).review_digest, initial.review_digest);

  const partialFile = join(f.dir, "partial.json");
  const partial = recheck(1, archive, closed.head, initialFile, initial.review_digest,
    original, original, "--out", partialFile);
  const improved = partial.comparison.improved.find(row => row.id === need.id);
  assert.deepEqual([improved.kind, improved.before, improved.after], ["missing_bundle", 3, 1]);
  const steady = recheck(1, archive, closed.head, partialFile, partial.review_digest, original, original);
  assert.ok(steady.comparison.unchanged.some(row => row.id === need.id && row.before === 1 && row.after === 1));
  const less = recheck(1, archive, closed.head, partialFile, partial.review_digest, original);
  assert.ok(less.comparison.worsened.some(row => row.id === need.id && row.before === 1 && row.after === 2));

  const completeFile = join(f.dir, "complete.json");
  const complete = recheck(0, archive, closed.head, partialFile, partial.review_digest,
    original, original, original, "--out", completeFile);
  assert.equal(complete.review.source_verified, true);
  assert.equal(complete.review.support_verified, true);
  assert.equal(complete.review.closeout_verified, true);
  assert.ok(complete.comparison.cleared.some(row => row.id === need.id));
  assert.deepEqual(complete.review.gaps, []);
  assert.deepEqual(complete.review.scope.earlier_scans_with_unverified_inputs, [priorScan.revision]);
  assert.match(complete.review.scope.inventory, /latest scan/i);
  assert.match(complete.review.scope.support, /currently approved/i);
  assert.match(complete.review.scope.limits.join(" "), /rejected or superseded/i);
  const returned = recheck(1, archive, closed.head, completeFile, complete.review_digest,
    original, original);
  assert.ok(returned.comparison.added.some(row => row.id === need.id && row.after === 1));
  assert.deepEqual(readdirSync(f.journal).sort(), journalBefore);
  assert.equal(json(0, "case", "status", f.journal, "--expect-digest", closed.head).phase, "closed");
});

test("independent archive and packet pins reject stale or changed records before writing any output", t => {
  const f = workflow(t);
  const scanned = f.update(f.opened, "scan", "intake", original);
  const closed = f.update(scanned, "close", "lead", "Closed");
  const archive = f.archive(closed, "closed.json");
  const prior = join(f.dir, "prior.json"), dest = join(f.dir, "refused.json");
  const initial = gaps(1, archive, closed.head, "--out", prior);
  const bytes = readFileSync(prior);
  const flags = ["--expect-digest", closed.head, "--expect-other-digest", initial.review_digest];
  refuse("case", "gaps", archive, original, "--out", dest);
  refuse("case", "recheck", archive, prior, original, "--expect-digest", closed.head, "--out", dest);
  refuse("case", "recheck", archive, prior, original, "--expect-other-digest", initial.review_digest, "--out", dest);
  refuse("case", "recheck", archive, prior, original, "--expect-digest", scanned.head,
    "--expect-other-digest", initial.review_digest, "--out", dest);
  refuse("case", "recheck", archive, prior, original, "--expect-digest", closed.head,
    "--expect-other-digest", digest("different packet"), "--out", dest);
  const tampered = f.save("edited.json", { ...initial.review, gaps: [] });
  refuse("case", "recheck", archive, tampered, original, ...flags, "--out", dest);
  for (const contradiction of [
    { ...initial.review, source_verified: true },
    { ...initial.review, status: "closed_handoff_verified", closeout_verified: true },
  ]) {
    const matchingPin = digest(contradiction);
    const changed = f.save("contradictory.json", contradiction);
    refuse("case", "recheck", archive, changed, original, "--expect-digest", closed.head,
      "--expect-other-digest", matchingPin, "--out", dest);
  }
  assert.equal(existsSync(dest), false);

  refuse("case", "gaps", archive, original, "--expect-digest", closed.head, "--out", prior);
  assert.deepEqual(readFileSync(prior), bytes);
  const nested = join(f.journal, "gap-review.json");
  refuse("case", "recheck", archive, prior, original, ...flags, "--out", nested);
  assert.equal(existsSync(nested), false);
  const reopened = f.update(closed, "reopen", "lead", "Changed case");
  const later = f.archive(reopened, "later.json");
  refuse("case", "recheck", later, prior, original, "--expect-digest", reopened.head,
    "--expect-other-digest", initial.review_digest, "--out", dest);
  assert.equal(existsSync(dest), false);
});

test("verified sources still require a matching policy and an explicit operator close", t => {
  const f = workflow(t, { allowed_outcomes: ["compensated"] });
  const blocked = f.update(f.opened, "scan", "intake", original);
  const rejected = gaps(1, f.archive(blocked, "policy.json"), blocked.head, original).review;
  assert.equal(rejected.source_verified, true);
  assert.equal(rejected.closeout_verified, false);
  assert.ok(rejected.gaps.some(row => row.kind === "policy_defect"));

  const other = workflow(t);
  const open = other.update(other.opened, "scan", "intake", original);
  const archive = other.archive(open, "await-close.json"), saved = join(other.dir, "open-review.json");
  const packet = gaps(1, archive, open.head, original, "--out", saved);
  const approved = packet.review;
  assert.equal(approved.source_verified, true);
  assert.equal(approved.closeout_verified, false);
  const operator = approved.gaps.find(row => row.kind === "operator_close");
  assert.ok(operator);
  const withdrawn = recheck(1, archive, open.head, saved, packet.review_digest);
  assert.ok(withdrawn.comparison.added.some(row => row.kind === "missing_bundle"));
  assert.ok(withdrawn.comparison.unchanged.some(row => row.id === operator.id));
  assert.ok(!withdrawn.comparison.cleared.some(row => row.id === operator.id));
  assert.equal(withdrawn.review.status, "evidence_needed");
});

test("a successor gap identifies the precise next predecessor checkpoint, and supplying it clears the gap", t => {
  const f = workflow(t);
  const parent = f.update(f.opened, "scan", "intake", original);
  const predecessor = f.archive(parent, "parent.json");
  const childDir = join(f.dir, "child"), archive = join(f.dir, "successor.json");
  const child = json(0, "case", "continue", childDir, f.journal, "lead", "--expect-digest", parent.head);
  const scanned = json(0, "case", "scan", childDir, "intake", original, "--expect-digest", child.head);
  const closed = json(0, "case", "close", childDir, "lead", "Reviewed successor", "--expect-digest", scanned.head);
  json(0, "case", "export", childDir, "--out", archive, "--expect-digest", closed.head);
  const saved = join(f.dir, "ancestor-gap.json");
  const initial = gaps(1, archive, closed.head, original, "--out", saved);
  const missing = initial.review.gaps.find(row => row.kind === "missing_predecessor");
  assert.equal(missing.target.expected_head, parent.head);
  assert.equal(initial.review.source_verified, false);
  const exchanged = recheck(1, archive, closed.head, saved, initial.review_digest,
    "--predecessor-archive", predecessor);
  assert.ok(exchanged.comparison.cleared.some(row => row.id === missing.id));
  assert.ok(exchanged.comparison.added.some(row => row.kind === "missing_bundle"));
  assert.equal(exchanged.review.source_verified, false);
  assert.equal(exchanged.review.closeout_verified, false);
  const complete = recheck(0, archive, closed.head, saved, initial.review_digest, original,
    "--predecessor-archive", predecessor);
  assert.equal(complete.review.closeout_verified, true);
  assert.ok(complete.comparison.cleared.some(row => row.id === missing.id));
});

test("only the support document matching the approved active disposition satisfies a closed receipt review", t => {
  const f = workflow(t, { minimum_profile: "receipt" });
  const projection = join(f.dir, "private-projection.json");
  json(0, "bundle", "receipt", original, "--out", projection);
  const scanned = f.update(f.opened, "scan", "intake", projection);
  const issue = scanned.issues.find(row => row.reason === "semantics_not_checked");
  assert.ok(issue);
  const assigned = f.update(scanned, "assign", "lead", issue.id, "owner");
  const expiredDoc = f.save("first-note.json", { note: "Private first review" });
  const proposed = f.update(assigned, "propose", "owner", issue.id, expiredDoc, "Initial review");
  const rejected = f.update(proposed, "decide", "checker", issue.id, "reject", "Needs independent corroboration");
  const supportValue = { citation: "ticket-17", note: "Private independently reviewed detail" };
  const support = f.save("private-support.json", supportValue);
  const revised = f.update(rejected, "propose", "owner", issue.id, support, "Provide corroboration");
  const decided = f.update(revised, "decide", "checker", issue.id, "approve", "Ticket examined");
  const closed = f.update(decided, "close", "lead", "Completed receipt review");
  const archive = f.archive(closed, "approved.json"), packetPath = join(f.dir, "support-gap.json");
  const initial = gaps(1, archive, closed.head, projection, "--out", packetPath);
  assert.equal(initial.review.source_verified, true);
  assert.equal(initial.review.support_verified, false);
  const missing = initial.review.gaps.filter(row => row.kind === "missing_support");
  assert.equal(missing.length, 1);
  assert.ok(JSON.stringify(missing[0].target).includes(digest(supportValue)));
  const stale = recheck(1, archive, closed.head, packetPath, initial.review_digest,
    projection, "--supporting-document", expiredDoc);
  assert.equal(stale.review.support_verified, false);
  const corrected = recheck(0, archive, closed.head, packetPath, initial.review_digest,
    projection, "--supporting-document", support);
  assert.equal(corrected.review.support_verified, true);
  assert.equal(corrected.review.closeout_verified, true);
  assert.ok(corrected.comparison.cleared.some(row => row.id === missing[0].id));
  const serialized = JSON.stringify(corrected);
  assert.ok(!serialized.includes(supportValue.note));
  assert.ok(!serialized.includes(support));
});
