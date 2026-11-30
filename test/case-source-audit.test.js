import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { digest } from "../src/canonical.js";
import { runRefundDemo } from "../src/demo.js";
import { runTicketDemo } from "../src/ticket-demo.js";

const cli = fileURLToPath(new URL("../cmd/crctl.js", import.meta.url));
// The fixed, published public verification key is independent of the demo fixtures.
const publicKey = "-----BEGIN PUBLIC KEY-----\n" +
  "MCowBQYDK2VwAyEA11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n" +
  "-----END PUBLIC KEY-----\n";

function invoke(...args) {
  const result = spawnSync(process.execPath, [cli, "case", ...args], { encoding: "utf8" });
  assert.ifError(result.error);
  assert.notEqual(result.status, null, result.stderr);
  return result;
}

function result(expectedExit, ...args) {
  const { status, stdout, stderr } = invoke(...args);
  assert.equal(status, expectedExit, stderr || stdout);
  assert.equal(stderr, "", stderr);
  return JSON.parse(stdout);
}

function refuses(...args) {
  const { status, stdout, stderr } = invoke(...args);
  assert.notEqual(status, 0, stdout);
  assert.ok(stderr.length, "command errors must be distinguishable from incomplete evidence reports");
}

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "rail-source-audit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (name, value) => {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  const refund = (await runRefundDemo()).bundle;
  const ticket = (await runTicketDemo()).bundle;
  const manifest = save("manifest.json", {
    format: "rail-closeout/v1",
    actions: [refund, ticket].map(bundle => ({
      action_digest: bundle.action.action_digest, allowed_outcomes: ["settled"],
      minimum_profile: "audit", require_enforced: true,
    })),
  });
  const workspace = join(dir, "case");
  function open(...flags) {
    return result(0, "open", workspace, "day-01", manifest, "registrar", ...flags);
  }
  function update(old, command, ...args) {
    return result(0, command, workspace, ...args, "--expect-digest", old.head);
  }
  function archive(old, name) {
    const path = join(dir, name);
    result(0, "export", workspace, "--out", path, "--expect-digest", old.head);
    return path;
  }
  return { dir, save, open, update, archive, workspace, manifest, refund, ticket,
    refundFile: save("private-refund-path.json", refund), ticketFile: save("private-ticket-path.json", ticket) };
}

test("closed handoff audits its exact counted originals in any order without altering the case or archive", async t => {
  const f = await fixture(t);
  const scanned = f.update(f.open(), "scan", "intake", f.refundFile, f.ticketFile, f.refundFile);
  const closed = f.update(scanned, "close", "lead", "Verified against expectations");
  const archive = f.archive(closed, "closed.json");
  const before = readFileSync(archive);
  const members = readdirSync(f.workspace).sort();
  const audit = (status, ...files) => result(status, "audit", archive, ...files, "--expect-digest", closed.head);

  const complete = audit(0, f.ticketFile, f.refundFile, f.refundFile);
  assert.equal(complete.verified_current_scope, true);
  assert.equal(complete.scan_evidence_matched, true);
  assert.equal(complete.current_scan, true);
  assert.equal(complete.scanned_revision, scanned.revision);
  assert.deepEqual(complete.missing, []);
  assert.deepEqual(complete.unexpected, []);

  const absent = audit(1, f.ticketFile);
  assert.deepEqual(absent.missing, [{ action_digest: f.refund.action.action_digest, bundle_digest: digest(f.refund), count: 2 }]);
  assert.equal(absent.scan_evidence_matched, false);
  assert.equal(absent.verified_current_scope, false);
  const excess = audit(1, f.ticketFile, f.ticketFile, f.refundFile, f.refundFile);
  assert.deepEqual(excess.unexpected, [{ action_digest: f.ticket.action.action_digest, bundle_digest: digest(f.ticket), count: 1 }]);

  const damaged = f.save("not-a-bundle.json", {});
  const invalid = audit(1, f.ticketFile, f.refundFile, f.refundFile, damaged);
  assert.equal(invalid.invalid_originals.length, 1);
  assert.equal(invalid.verified_current_scope, false);
  assert.ok(!JSON.stringify(invalid).includes(f.dir));
  assert.ok(!JSON.stringify(invalid).includes("not-a-bundle.json"));

  refuses("audit", archive, f.refundFile);
  refuses("audit", archive, "--expect-digest", scanned.head);
  assert.deepEqual(readFileSync(archive), before);
  assert.deepEqual(readdirSync(f.workspace).sort(), members);
  assert.equal(result(0, "status", f.workspace, "--expect-digest", closed.head).phase, "closed");
});

test("a verified same-action substitute cannot satisfy an archived digest; invalid scan rows keep a coverage gap", async t => {
  const f = await fixture(t);
  const scanned = f.update(f.open(), "scan", "intake", f.refundFile);
  const archive = f.archive(scanned, "original-scan.json");
  const accounted = result(0, "audit", archive, f.refundFile, "--expect-digest", scanned.head);
  assert.equal(accounted.verified_current_scope, true);
  assert.equal(accounted.selected_scan_reconciled, false, "second expected action is missing");
  assert.equal(accounted.recorded_case.mandatory_defects, 1);
  assert.equal(accounted.recorded_case.ready_to_close, false);
  const replacement = (await runRefundDemo({ fault: "duplicate" })).bundle;
  const other = f.save("other-receipt.json", replacement);
  const changed = result(1, "audit", archive, other, "--expect-digest", scanned.head);
  assert.equal(changed.scan_evidence_matched, false);
  assert.deepEqual(changed.substitutions, [{
    action_digest: f.refund.action.action_digest, missing_bundle_digests: [digest(f.refund)],
    supplied_bundle_digests: [digest(replacement)],
  }]);
  const invalid = f.save("invalid.json", { reason: "not a settlement artifact" });
  const partial = f.update(scanned, "scan", "intake", f.refundFile, invalid);
  const newest = f.archive(partial, "partial-scan.json");
  const replay = result(1, "audit", newest, f.refundFile, "--expect-digest", partial.head);
  assert.equal(replay.verified_current_scope, false);
  assert.equal(replay.scan_evidence_matched, false);
  assert.equal(replay.unverified_archived_inputs.length, 1);
});

test("a historical or reopened scan stays distinguishable from current evidence even when every original matches", async t => {
  const f = await fixture(t);
  const first = f.update(f.open(), "scan", "intake", f.refundFile, f.ticketFile);
  const second = f.update(first, "scan", "intake", f.ticketFile, f.refundFile);
  const closed = f.update(second, "close", "lead", "Complete");
  const archive = f.archive(closed, "current.json");
  const audit = (code, revision) => result(code, "audit", archive, f.refundFile, f.ticketFile,
    "--expect-digest", closed.head, "--scan-revision", String(revision));
  const historical = audit(1, first.revision);
  assert.equal(historical.scan_evidence_matched, true);
  assert.equal(historical.verified_current_scope, false);
  assert.equal(historical.current_scan, false);
  assert.equal(historical.scanned_revision, first.revision);
  assert.equal(audit(0, second.revision).current_scan, true);
  refuses("audit", archive, "--scan-revision", "0", "--expect-digest", closed.head);
  refuses("audit", archive, "--scan-revision", String(closed.revision), "--expect-digest", closed.head);

  const reopened = f.update(closed, "reopen", "lead", "Late report");
  const stale = f.archive(reopened, "reopened.json");
  const waiting = result(1, "audit", stale, f.refundFile, f.ticketFile, "--expect-digest", reopened.head);
  assert.equal(waiting.current_scan, false);
  assert.equal(waiting.verified_current_scope, false);
  assert.equal(waiting.scan_evidence_matched, true);
});

test("registered caller trust is mandatory for handoff replay", async t => {
  const f = await fixture(t);
  const keyFile = key_id => f.save(key_id + ".json", { schema_version: "consequence-rail/trusted-keys/v0.1",
    rail: [{ key_id, public_key_pem: publicKey }] });
  const expected = keyFile("desk-key"), other = keyFile("different-binding");
  const opened = f.open("--trusted-keys", expected);
  const scanned = f.update(opened, "scan", "intake", f.refundFile, "--trusted-keys", expected);
  const archive = f.archive(scanned, "caller-trust.json");
  refuses("audit", archive, "--expect-digest", scanned.head);
  refuses("audit", archive, "--expect-digest", scanned.head, "--trusted-keys", other);
  const refusedSource = result(1, "audit", archive, f.refundFile, "--expect-digest", scanned.head,
    "--trusted-keys", expected);
  assert.equal(refusedSource.verified_current_scope, false);
  assert.equal(refusedSource.unverified_archived_inputs.length, 1);
  assert.equal(refusedSource.invalid_originals.length, 1);
});

test("linked handoff proves the predecessor's exact originals through independently pinned ancestry", async t => {
  const f = await fixture(t);
  const parent = f.update(f.open(), "scan", "intake", f.refundFile, f.ticketFile);
  const parentArchive = f.archive(parent, "parent.json");
  function successorFrom(previous, previousHead, name) {
    const dir = join(f.dir, name), archive = join(f.dir, name + ".json");
    const child = result(0, "continue", dir, previous, "lead", "--expect-digest", previousHead);
    const scanned = result(0, "scan", dir, "analyst", f.ticketFile, "--expect-digest", child.head);
    result(0, "export", dir, "--out", archive, "--expect-digest", scanned.head);
    return { dir, archive, head: scanned.head };
  }
  const child = successorFrom(f.workspace, parent.head, "child");
  const grandchild = successorFrom(child.dir, child.head, "grandchild");
  const audit = (code, ...args) => result(code, "audit", grandchild.archive, ...args, "--expect-digest", grandchild.head);
  const refundCommitment = report => {
    const row = report.inherited_receipts.find(item => item.action_digest === f.refund.action.action_digest);
    assert.ok(row);
    assert.equal(row.receipt_digest, digest(f.refund.settlement_receipt));
    return row;
  };
  const withheld = audit(1, f.ticketFile, f.refundFile);
  assert.equal(withheld.verified_current_scope, false);
  assert.equal(refundCommitment(withheld).verified, false);
  assert.equal(refundCommitment(withheld).receipt_verified, true);

  const parents = ["--predecessor-archive", child.archive, "--predecessor-archive", parentArchive];
  const outOfOrder = invoke("audit", grandchild.archive, f.refundFile, f.ticketFile,
    "--predecessor-archive", parentArchive, "--expect-digest", grandchild.head);
  assert.notEqual(outOfOrder.status, 0);
  const partial = audit(1, f.ticketFile, f.refundFile, "--predecessor-archive", child.archive);
  assert.equal(partial.verified_current_scope, false);
  assert.equal(refundCommitment(partial).verified, false);

  const projection = join(f.dir, "private-projection.json");
  const project = spawnSync(process.execPath, [cli, "bundle", "receipt", f.refundFile, "--out", projection],
    { encoding: "utf8" });
  assert.equal(project.status, 0, project.stderr);
  const substitute = audit(1, f.ticketFile, projection, ...parents);
  assert.equal(refundCommitment(substitute).receipt_verified, true);
  assert.equal(refundCommitment(substitute).verified, false);
  assert.equal(substitute.verified_current_scope, false);

  const complete = audit(0, f.ticketFile, f.refundFile, ...parents);
  assert.equal(complete.inherited_receipts.every(row => row.verified && row.receipt_verified), true);
  assert.equal(complete.verified_current_scope, true);
  assert.ok(!JSON.stringify(complete).includes(f.dir));
});

test("replaying the current scan preserves evidence gaps for conflicting receipts from earlier scans", async t => {
  const f = await fixture(t);
  const first = f.update(f.open(), "scan", "intake", f.refundFile, f.ticketFile);
  const replacement = f.save("competing-receipt.json", (await runRefundDemo({ fault: "duplicate" })).bundle);
  const scanned = f.update(first, "scan", "intake", replacement, f.ticketFile);
  assert.equal(scanned.ready_to_close, false);
  const archive = f.archive(scanned, "conflicted.json");
  const audit = (exit, ...files) => result(exit, "audit", archive, replacement, f.ticketFile,
    ...files, "--expect-digest", scanned.head);
  const withheld = audit(1);
  assert.equal(withheld.scan_evidence_matched, true);
  assert.equal(withheld.verified_current_scope, false);
  const firstReceipt = withheld.historical_receipts.find(row => row.receipt_digest === digest(f.refund.settlement_receipt));
  assert.ok(firstReceipt);
  assert.equal(firstReceipt.verified, false);
  const accounted = audit(0, f.refundFile);
  assert.equal(accounted.verified_current_scope, true);
  assert.equal(accounted.historical_receipts.every(row => row.verified), true);
  assert.equal(result(0, "status", f.workspace, "--expect-digest", scanned.head).ready_to_close, false);
  const repeated = audit(1, f.refundFile, f.refundFile);
  assert.equal(repeated.unexpected.find(row => row.bundle_digest === digest(f.refund))?.count, 1);

  const later = f.update(scanned, "scan", "intake", f.refundFile, f.ticketFile);
  const matchingInventory = f.archive(later, "matching-current-inventory.json");
  const conflict = result(0, "audit", matchingInventory, f.refundFile, f.ticketFile, replacement,
    "--expect-digest", later.head);
  assert.equal(conflict.verified_current_scope, true);
  assert.equal(conflict.selected_scan_reconciled, true);
  assert.equal(conflict.recorded_case.mandatory_defects, 1, "competing receipt persists in journal history");
  assert.equal(conflict.recorded_case.ready_to_close, false);
});

test("unscanned and empty inventories have no positive source verification; input bounds fail closed", async t => {
  const f = await fixture(t);
  const opened = f.open(), original = f.archive(opened, "unscanned.json");
  const unscanned = result(1, "audit", original, "--expect-digest", opened.head);
  assert.equal(unscanned.scanned_revision, null);
  assert.equal(unscanned.verified_current_scope, false);
  const empty = f.update(opened, "scan", "intake"), archive = f.archive(empty, "empty-scan.json");
  const report = result(1, "audit", archive, "--expect-digest", empty.head);
  assert.equal(report.scan_evidence_matched, false);
  assert.equal(report.verified_current_scope, false);
  refuses("audit", archive, ...Array(193).fill(f.refundFile), "--expect-digest", empty.head);
  const parents = Array.from({ length: 17 }, () => ["--predecessor-archive", original]).flat();
  refuses("audit", archive, ...parents, "--expect-digest", empty.head);
});

test("case outputs stay outside existing case journals and declined destinations leave pinned reads available", async t => {
  const f = await fixture(t);
  const opened = f.open();
  const archive = f.archive(opened, "sibling-backup.json");
  for (const [name, args] of [
    ["backup.json", ["export", f.workspace, "--out", join(f.workspace, "backup.json"), "--expect-digest", opened.head]],
    ["next", ["continue", join(f.workspace, "next"), f.workspace, "owner", "--expect-digest", opened.head]],
    ["nested", ["open", join(f.workspace, "nested"), "other", f.manifest, "owner"]],
    ["restored", ["restore", join(f.workspace, "restored"), archive, "--expect-digest", opened.head]],
  ]) {
    refuses(...args);
    assert.equal(existsSync(join(f.workspace, name)), false);
    assert.equal(result(0, "status", f.workspace, "--expect-digest", opened.head).head, opened.head);
  }
  if (process.platform !== "win32") {
    const alias = join(f.dir, "journal-alias");
    symlinkSync(f.workspace, alias, "dir");
    refuses("export", f.workspace, "--out", join(alias, "sibling.json"), "--expect-digest", opened.head);
    assert.equal(existsSync(join(f.workspace, "sibling.json")), false);
    assert.equal(result(0, "status", f.workspace).head, opened.head);
  }
});


test("salvage exports a pinned journal past legacy companion files without touching them", async t => {
  const f = await fixture(t);
  const opened = f.open();
  const scanned = f.update(opened, "scan", "intake", f.refundFile, f.ticketFile);
  const closed = f.update(scanned, "close", "lead", "Verified originals");
  const legacyFile = join(f.workspace, "old-export.json"), nested = join(f.workspace, "next-series");
  const note = "Retained old handoff";
  writeFileSync(legacyFile, note);
  mkdirSync(nested);
  writeFileSync(join(nested, "operator-note.txt"), note);
  refuses("status", f.workspace, "--expect-digest", closed.head);
  const snapshot = readdirSync(f.workspace).sort();

  const backup = join(f.dir, "salvage.json");
  refuses("salvage", f.workspace, "--expect-digest", scanned.head, "--out", backup);
  assert.equal(existsSync(backup), false);
  const trapped = join(f.workspace, "another-export.json");
  refuses("salvage", f.workspace, "--expect-digest", closed.head, "--out", trapped);
  assert.equal(existsSync(trapped), false);
  result(0, "salvage", f.workspace, "--expect-digest", closed.head, "--out", backup);
  const restored = result(0, "restore", join(f.dir, "clean"), backup, "--expect-digest", closed.head);
  assert.equal(restored.phase, "closed");
  assert.equal(restored.head, closed.head);
  assert.equal(readFileSync(legacyFile, "utf8"), note);
  assert.equal(readFileSync(join(nested, "operator-note.txt"), "utf8"), note);
  assert.deepEqual(readdirSync(f.workspace).sort(), snapshot);
  refuses("status", f.workspace, "--expect-digest", closed.head);

  const last = join(f.workspace, "revision-" + String(closed.revision).padStart(4, "0") + ".json");
  const bytes = readFileSync(last);
  writeFileSync(last, "{}");
  const failed = join(f.dir, "failed.json");
  refuses("salvage", f.workspace, "--expect-digest", closed.head, "--out", failed);
  assert.equal(existsSync(failed), false);
  writeFileSync(last, bytes);
  renameSync(last, join(f.dir, "omitted-revision.json"));
  refuses("salvage", f.workspace, "--expect-digest", closed.head, "--out", failed);
  assert.equal(existsSync(failed), false);
});
