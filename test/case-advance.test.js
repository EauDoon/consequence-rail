import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../cmd/crctl.js", import.meta.url));
const original = fileURLToPath(new URL("../conformance/archive-audit-refund.json", import.meta.url));
const raw = file => JSON.parse(readFileSync(file, "utf8"));
const bundle = raw(original);

// Independent journal oracle for the plain JSON fixture and CLI archive. It imports
// neither the production canonicalizer nor a replay, gap or advance implementation.
function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}
const hash = value => createHash("sha256").update(canonical(value)).digest("base64url");

function checkedEvents(file) {
  const archive = raw(file);
  let previous = null;
  for (const [index, { event, hash: recorded }] of archive.events.entries()) {
    assert.equal(event.revision, index + 1);
    assert.equal(event.previous, previous);
    assert.equal(recorded, hash(event));
    previous = recorded;
  }
  assert.equal(archive.head, previous);
  return archive.events;
}

function invoke(...args) {
  const response = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  assert.ifError(response.error);
  assert.notEqual(response.status, null, response.stderr);
  return response;
}
function output(code, ...args) {
  const { status, stdout, stderr } = invoke(...args);
  assert.equal(status, code, stderr || stdout);
  assert.equal(stderr, "");
  return JSON.parse(stdout);
}
function reject(...args) {
  const { status, stdout, stderr } = invoke(...args);
  assert.notEqual(status, 0);
  assert.equal(stdout, "");
  assert.ok(stderr.length);
}
function fixture(t, profile = "audit") {
  const root = mkdtempSync(join(tmpdir(), "rail-advance-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = name => join(root, name);
  const save = (name, value) => {
    const file = path(name);
    writeFileSync(file, JSON.stringify(value));
    return file;
  };
  const manifest = save("expectations.json", { format: "rail-closeout/v1", actions: [{
    action_digest: bundle.action.action_digest, allowed_outcomes: ["settled"],
    minimum_profile: profile, require_enforced: true,
  }] });
  const journal = path("ledger");
  const opened = output(0, "case", "open", journal, "intake", manifest, "clerk");
  function update(state, command, ...args) {
    return output(0, "case", command, journal, ...args, "--expect-digest", state.head);
  }
  function exportTo(state, name, dir = journal) {
    const archive = path(name);
    output(0, "case", "export", dir, "--expect-digest", state.head, "--out", archive);
    return archive;
  }
  function snapshot(state, code, name, ...args) {
    const archive = exportTo(state, name + "-archive.json");
    const packet = path(name + "-review.json");
    const result = output(code, "case", "gaps", archive, ...args, "--expect-digest", state.head, "--out", packet);
    assert.equal(hash(raw(packet)), result.review_digest);
    return { head: state.head, archive, packet, pin: result.review_digest, review: result.review };
  }
  return { path, save, manifest, journal, opened, update, exportTo, snapshot };
}

function advanceArgs(prior, candidateFile, candidateHead, ...args) {
  return ["case", "advance", candidateFile, prior.packet, ...args, "--from-head", prior.head,
    "--expect-digest", candidateHead, "--expect-other-digest", prior.pin];
}

function advance(code, prior, candidateFile, candidateHead, ...args) {
  const result = output(code, ...advanceArgs(prior, candidateFile, candidateHead, ...args));
  const oldEvents = checkedEvents(prior.archive), allEvents = checkedEvents(candidateFile);
  assert.deepEqual(allEvents.slice(0, oldEvents.length), oldEvents);
  const later = allEvents.slice(oldEvents.length);
  assert.ok(later.length > 0);
  assert.equal(result.advance.baseline_head, oldEvents.at(-1).hash);
  assert.equal(result.advance.candidate_head, allEvents.at(-1).hash);
  assert.equal(result.advance.baseline_revision, oldEvents.length);
  assert.equal(result.advance.candidate_revision, allEvents.length);
  assert.deepEqual(result.advance.appended_events.map(row => [row.revision, row.type, row.event_hash]),
    later.map(({ event, hash }) => [event.revision, event.type, hash]));
  function latestInventory(events) {
    const scan = events.filter(row => row.event.type === "scan").at(-1);
    const counts = new Map();
    for (const row of scan?.event.data.observations ?? []) {
      if (row.valid) counts.set(row.bundle_digest, (counts.get(row.bundle_digest) ?? 0) + 1);
    }
    return counts;
  }
  const before = latestInventory(oldEvents), after = latestInventory(allEvents);
  const allDigests = [...new Set([...before.keys(), ...after.keys()])].sort();
  assert.deepEqual(result.advance.inventory.map(row => row.bundle_digest).sort(), allDigests);
  for (const row of result.advance.inventory) {
    assert.equal(row.required_before, before.get(row.bundle_digest) ?? 0);
    assert.equal(row.required_after, after.get(row.bundle_digest) ?? 0);
  }
  assert.equal(result.review_digest, hash(result.review));
  assert.equal(result.review.case_head, candidateHead);
  return result;
}

function inventory(result, before, after, change) {
  const row = result.advance.inventory.find(item => item.bundle_digest === hash(bundle));
  assert.ok(row);
  assert.equal(row.action_digest, bundle.action.action_digest);
  assert.deepEqual([row.required_before, row.required_after, row.change], [before, after, change]);
  assert.equal(row.required_added, Math.max(0, after - before));
  assert.equal(row.required_withdrawn, Math.max(0, before - after));
  return row;
}

test("an unchanged counted obligation advances only after recovered evidence and a recorded close", t => {
  const f = fixture(t);
  const scanned = f.update(f.opened, "scan", "analyst", original, original);
  const baseline = f.snapshot(scanned, 1, "await-receipts", original);
  const candidate = f.update(scanned, "close", "lead", "All inputs reconciled");
  const archive = f.exportTo(candidate, "closed.json"), promoted = f.path("promoted.json");
  const files = readdirSync(f.journal).sort(), bytes = readFileSync(baseline.packet);
  const complete = advance(0, baseline, archive, candidate.head, original, original, "--out", promoted);
  assert.equal(complete.advance.status, "verified_extension");
  assert.equal(complete.review.closeout_verified, true);
  const row = inventory(complete, 2, 2, "recovered");
  assert.deepEqual([row.unverified_before, row.unverified_after], [1, 0]);
  assert.deepEqual(raw(promoted), complete.review);
  const direct = output(0, "case", "gaps", archive, original, original, "--expect-digest", candidate.head);
  assert.equal(direct.review_digest, complete.review_digest);
  assert.deepEqual(direct.review, raw(promoted));

  reject(...advanceArgs(baseline, archive, candidate.head, original, original, "--out", promoted));
  const unsafe = join(f.journal, "promotion.json");
  reject(...advanceArgs(baseline, archive, candidate.head, original, original, "--out", unsafe));
  assert.equal(existsSync(unsafe), false);
  assert.deepEqual(readdirSync(f.journal).sort(), files);
  assert.deepEqual(readFileSync(baseline.packet), bytes);
});

test("a smaller inventory cannot manufacture recovery credit or publish a promoted packet after reclosure", t => {
  const f = fixture(t);
  const scanned = f.update(f.opened, "scan", "analyst", original, original, original);
  const closed = f.update(scanned, "close", "lead", "Original scope");
  const baseline = f.snapshot(closed, 1, "three-required", original);
  const reopened = f.update(closed, "reopen", "clerk", "Review intake count");
  const changed = f.update(reopened, "scan", "analyst", original);
  const reclosed = f.update(changed, "close", "lead", "Smaller source scope");
  const archive = f.exportTo(reclosed, "reclosed.json"), heldFile = f.path("held.json");
  const held = advance(1, baseline, archive, reclosed.head, original, "--out", heldFile);
  assert.equal(held.review.closeout_verified, true);
  assert.equal(held.advance.status, "scope_review_required");
  const row = inventory(held, 3, 1, "withdrawn_requirement");
  assert.deepEqual([row.unverified_before, row.unverified_after], [2, 0]);
  assert.deepEqual(held.advance.appended_events.map(event => event.type), ["reopen", "scan", "close"]);
  assert.equal(existsSync(heldFile), false);
});

test("reopened, larger and less evidenced descendants cannot inherit a closed baseline's proof", t => {
  const f = fixture(t);
  const scanned = f.update(f.opened, "scan", "analyst", original, original);
  const closed = f.update(scanned, "close", "lead", "Verified");
  const baseline = f.snapshot(closed, 0, "baseline", original, original);
  const reopened = f.update(closed, "reopen", "clerk", "Late input");
  const stale = advance(1, baseline, f.exportTo(reopened, "reopened.json"), reopened.head, original, original);
  assert.equal(stale.advance.status, "candidate_not_verified");
  assert.equal(stale.review.phase, "open");
  assert.ok(stale.review.gaps.some(row => row.kind === "fresh_scan"));
  const same = f.update(reopened, "scan", "analyst", original, original);
  const sameClosed = f.update(same, "close", "lead", "Current review");
  const sameArchive = f.exportTo(sameClosed, "same-closed.json");
  const missing = advance(1, baseline, sameArchive, sameClosed.head, original);
  const lost = inventory(missing, 2, 2, "lost_evidence");
  assert.deepEqual([lost.unverified_before, lost.unverified_after], [0, 1]);
  assert.equal(missing.advance.status, "candidate_not_verified");
  const matched = advance(0, baseline, sameArchive, sameClosed.head, original, original);
  inventory(matched, 2, 2, "unchanged");
  assert.equal(matched.advance.status, "verified_extension");

  const again = f.update(sameClosed, "reopen", "clerk", "Recount");
  const bigger = f.update(again, "scan", "analyst", original, original, original);
  const final = f.update(bigger, "close", "lead", "Expanded intake");
  const heldFile = f.path("unverified.json");
  const added = advance(1, baseline, f.exportTo(final, "expanded.json"), final.head,
    original, original, "--out", heldFile);
  inventory(added, 2, 3, "added_requirement");
  assert.equal(added.advance.status, "candidate_not_verified");
  assert.equal(existsSync(heldFile), false);
});

test("only strict same-series descendants qualify, independently of matching identities or linked predecessors", t => {
  const f = fixture(t);
  const genesis = f.exportTo(f.opened, "genesis-handoff.json");
  const scanned = f.update(f.opened, "scan", "desk-a", original);
  const baseline = f.snapshot(scanned, 1, "desk-a", original);
  const closed = f.update(scanned, "close", "lead", "Checked");
  const next = f.exportTo(closed, "desk-a-closed.json");
  const dest = f.path("refused.json");
  const decline = (...args) => {
    reject("case", "advance", ...args, "--out", dest);
    assert.equal(existsSync(dest), false);
  };
  const pins = (head, to, packet) => ["--from-head", head, "--expect-digest", to, "--expect-other-digest", packet];
  decline(baseline.archive, baseline.packet, original, ...pins(baseline.head, baseline.head, baseline.pin));
  decline(genesis, baseline.packet, original, ...pins(baseline.head, f.opened.head, baseline.pin));
  const fork = f.path("desk-b");
  output(0, "case", "restore", fork, genesis, "--expect-digest", f.opened.head);
  const sibling = output(0, "case", "scan", fork, "desk-b", original, "--expect-digest", f.opened.head);
  const siblingClosed = output(0, "case", "close", fork, "lead", "Checked", "--expect-digest", sibling.head);
  const siblingArchive = f.exportTo(siblingClosed, "desk-b.json", fork);
  const a = checkedEvents(baseline.archive), b = checkedEvents(siblingArchive);
  assert.equal(a[0].hash, b[0].hash);
  assert.notEqual(a.at(-1).hash, b[a.length - 1].hash);
  decline(siblingArchive, baseline.packet, original, ...pins(baseline.head, siblingClosed.head, baseline.pin));
  const childDir = f.path("next-series");
  const child = output(0, "case", "continue", childDir, f.journal, "lead", "--expect-digest", closed.head);
  const childArchive = f.exportTo(child, "child.json", childDir);
  decline(childArchive, baseline.packet, original, ...pins(baseline.head, child.head, baseline.pin));
  decline(next, baseline.packet, original, ...pins(f.opened.head, closed.head, baseline.pin));
  decline(next, baseline.packet, original, ...pins(baseline.head, hash("incorrect candidate"), baseline.pin));
  decline(next, baseline.packet, original, ...pins(baseline.head, closed.head, hash("incorrect packet")));
  decline(next, baseline.packet, original, "--expect-digest", closed.head, "--expect-other-digest", baseline.pin);
});

test("a new approval evidence document at the same exception reserves promotion for independent scope review", t => {
  const f = fixture(t, "receipt"), projection = f.path("receipt.json");
  output(0, "bundle", "receipt", original, "--out", projection);
  const scanned = f.update(f.opened, "scan", "desk", projection);
  const issue = scanned.issues.find(row => row.reason === "semantics_not_checked").id;
  function decide(input, source, note) {
    const assigned = f.update(input, "assign", "lead", issue, "owner");
    const proposed = f.update(assigned, "propose", "owner", issue, source, note);
    return f.update(proposed, "decide", "checker", issue, "approve", "Reviewed");
  }
  const oldSupport = f.save("old-support.json", { docket: 31 });
  const newSupport = f.save("new-support.json", { docket: 32 });
  const approved = decide(scanned, oldSupport, "Reviewed first docket");
  const closed = f.update(approved, "close", "lead", "First decision");
  const baseline = f.snapshot(closed, 0, "first-decision", projection, "--supporting-document", oldSupport);
  const reopened = f.update(closed, "reopen", "lead", "Reconsider support");
  const rescan = f.update(reopened, "scan", "desk", projection);
  const changed = decide(rescan, newSupport, "Reviewed replacement docket");
  const reclosed = f.update(changed, "close", "lead", "Second decision");
  const archive = f.exportTo(reclosed, "second-decision.json"), dest = f.path("held-approval.json");
  const result = advance(1, baseline, archive, reclosed.head, projection,
    "--supporting-document", newSupport, "--out", dest);
  assert.equal(result.review.closeout_verified, true);
  assert.equal(result.advance.status, "scope_review_required");
  assert.equal(result.advance.approval_changes.length, 1);
  const replacement = result.advance.approval_changes[0];
  assert.equal(replacement.issue_id, issue);
  assert.equal(replacement.change, "replaced_approval");
  assert.equal(replacement.before.evidence_digest, hash(raw(oldSupport)));
  assert.equal(replacement.after.evidence_digest, hash(raw(newSupport)));
  for (const [field, source] of [["before", baseline.archive], ["after", archive]]) {
    const decision = checkedEvents(source).filter(({ event }) =>
      event.type === "decide" && event.data.issue === issue && event.data.decision === "approve").at(-1);
    assert.equal(replacement[field].decision_hash, decision.hash);
    assert.equal(replacement[field].decision_revision, decision.event.revision);
  }
  assert.equal(existsSync(dest), false);
});

test("withdrawing unverifiable inputs is a scope change even when the candidate now verifies", t => {
  const f = fixture(t);
  const bad = f.save("unverified.json", { note: "unverified input" });
  const scanned = f.update(f.opened, "scan", "analyst", original, bad);
  const baseline = f.snapshot(scanned, 1, "uncertain-input", original);
  const originalRows = checkedEvents(baseline.archive).at(-1).event.data.observations;
  const code = originalRows.find(row => row.valid === false).code;
  const repaired = f.update(scanned, "scan", "analyst", original);
  const closed = f.update(repaired, "close", "lead", "New scan verified");
  const candidate = f.exportTo(closed, "new-scan.json"), promoted = f.path("unverified-withdrawal.json");
  const result = advance(1, baseline, candidate, closed.head, original, "--out", promoted);
  assert.equal(result.review.closeout_verified, true);
  assert.equal(result.advance.status, "scope_review_required");
  const difference = result.advance.invalid_inventory.find(row => row.code === code);
  assert.deepEqual([difference.before, difference.after], [1, 0]);
  assert.match(difference.change, /withdraw/);
  assert.equal(result.advance.scope_review_required, true);
  assert.deepEqual(result.advance.scan_transitions[0].invalid_changes, [difference]);
  assert.equal(existsSync(promoted), false);
});

test("intermediate withdrawal remains visible when endpoint inventories are identical", t => {
  const f = fixture(t);
  const scanned = f.update(f.opened, "scan", "desk", original, original);
  const initiallyClosed = f.update(scanned, "close", "lead", "Two copies accounted for");
  const baseline = f.snapshot(initiallyClosed, 0, "two-copies", original, original);
  const reopened = f.update(initiallyClosed, "reopen", "lead", "Investigate count");
  const reduced = f.update(reopened, "scan", "desk", original);
  const expanded = f.update(reduced, "scan", "desk", original, original);
  const closed = f.update(expanded, "close", "lead", "Reconciled final inventory");
  const archive = f.exportTo(closed, "same-endpoints.json"), dest = f.path("held-intermediate.json");
  const held = advance(1, baseline, archive, closed.head, original, original, "--out", dest);
  inventory(held, 2, 2, "unchanged");
  assert.equal(held.review.closeout_verified, true);
  assert.equal(held.advance.status, "scope_review_required");
  assert.equal(existsSync(dest), false);
  const events = checkedEvents(archive).slice(checkedEvents(baseline.archive).length);
  const counts = events.filter(({ event }) => event.type === "scan")
    .map(({ event }) => [event.revision, event.data.observations.filter(row => row.valid).length]);
  assert.deepEqual(counts, [[reduced.revision, 1], [expanded.revision, 2]]);
  const history = held.advance.scan_transitions;
  assert.deepEqual(history.map(row => row.revision), counts.map(([revision]) => revision));
  assert.deepEqual(history.map(row => row.withdrawn.map(item => [item.bundle_digest, item.count])),
    [[[hash(bundle), 1]], []]);
  assert.deepEqual(history.map(row => row.added.map(item => [item.bundle_digest, item.count])),
    [[], [[hash(bundle), 1]]]);
  assert.equal(held.advance.scope_review_required, true);
});

test("correcting a recorded outcome for identical signed bytes is a changed observation, not recovered evidence", t => {
  const f = fixture(t);
  const beforeBytes = readFileSync(original);
  const registration = checkedEvents(f.exportTo(f.opened, "registration.json"))[0];
  const historicalObservation = {
    valid: true, action_digest: bundle.action.action_digest, bundle_digest: hash(bundle),
    receipt_digest: hash(bundle.settlement_receipt), outcome: "compensated", profile: "audit",
    assurance_mode: "enforced", attention_reasons: [],
  };
  // Model an older local importer's erroneous outcome claim. This synthetic journal
  // is unsigned. The independent external head is computed only for this fixture.
  const event = {
    revision: 2, previous: registration.hash, at: registration.event.at, actor: "legacy-import",
    type: "scan", data: { observations: [historicalObservation], trust: registration.event.data.trust },
  };
  const head = hash(event);
  const archive = f.save("historical-import.json", {
    format: "rail-operator-case/v2", head, events: [registration, { event, hash: head }],
  });
  const packet = f.path("historical-review.json");
  const priorReview = output(1, "case", "gaps", archive, original, "--expect-digest", head, "--out", packet);
  assert.ok(priorReview.review.gaps.some(row => row.kind === "observation_mismatch"));
  const prior = { archive, head, packet, pin: hash(raw(packet)) };

  const journal = f.path("review-import");
  output(0, "case", "restore", journal, archive, "--expect-digest", head);
  const current = output(0, "case", "scan", journal, "analyst", original, "--expect-digest", head);
  const closed = output(0, "case", "close", journal, "lead", "Fresh settlement verification",
    "--expect-digest", current.head);
  const candidate = f.exportTo(closed, "verified-current.json", journal);
  const freshObservation = checkedEvents(candidate).find(row => row.event.revision === current.revision)
    .event.data.observations[0];
  assert.equal(freshObservation.outcome, "settled");
  assert.deepEqual({ ...historicalObservation, outcome: freshObservation.outcome }, freshObservation);

  const promoted = f.path("held-metadata-change.json");
  const result = advance(1, prior, candidate, closed.head, original, "--out", promoted);
  assert.equal(result.review.closeout_verified, true);
  assert.equal(result.advance.status, "scope_review_required");
  assert.equal(result.advance.scope_review_required, true);
  const row = inventory(result, 1, 1, "changed_observation");
  assert.deepEqual([row.unverified_before, row.unverified_after], [1, 0]);
  const expectedVariants = { before: [[hash(historicalObservation), 1]], after: [[hash(freshObservation), 1]] };
  assert.deepEqual(row.recorded_variants, expectedVariants);
  assert.deepEqual(result.advance.scan_transitions[0].metadata_changes, [{
    action_digest: bundle.action.action_digest, bundle_digest: hash(bundle), ...expectedVariants,
  }]);
  assert.equal(existsSync(promoted), false);
  assert.deepEqual(readFileSync(original), beforeBytes);
});
