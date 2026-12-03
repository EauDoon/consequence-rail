import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { digest } from "../src/canonical.js";

const cli = fileURLToPath(new URL("../cmd/crctl.js", import.meta.url));
const original = fileURLToPath(new URL("../conformance/archive-audit-refund.json", import.meta.url));
const read = file => JSON.parse(readFileSync(file, "utf8"));
const bundle = read(original);
const actor = "intake";

function run(...args) {
  const result = spawnSync(process.execPath, [cli, "case", ...args], { encoding: "utf8" });
  assert.ifError(result.error);
  assert.notEqual(result.status, null, result.stderr);
  return result;
}
function ok(...args) {
  const { status, stdout, stderr } = run(...args);
  assert.equal(status, 0, stderr || stdout);
  return JSON.parse(stdout);
}
function refused(...args) {
  const { status, stdout, stderr } = run(...args);
  assert.notEqual(status, 0, stdout);
  assert.equal(stdout, "");
  assert.ok(stderr);
}
function fixture(t, extraAction) {
  const root = mkdtempSync(join(tmpdir(), "rail-prescan-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = name => join(root, name);
  const dir = path("working");
  const expected = [bundle.action.action_digest];
  if (extraAction) expected.push(extraAction);
  const actions = expected.map(action_digest => ({
    action_digest, allowed_outcomes: ["settled"], minimum_profile: "audit", require_enforced: true,
  }));
  const manifest = path("expectations.json");
  writeFileSync(manifest, JSON.stringify({ format: "rail-closeout/v1", actions }));
  const state = ok("open", dir, "refund-case", manifest, "registrar");
  return { dir, path, head: state.head };
}
function preview(dir, head, ...inputs) {
  return ["preview-scan", dir, actor, ...inputs, "--expect-digest", head];
}
function apply(dir, head, file, pin, ...inputs) {
  return ["apply-scan", dir, actor, file, ...inputs, "--expect-digest", head, "--expect-other-digest", pin];
}
function journalBytes(dir) {
  return readdirSync(dir).sort().map(name => [name, readFileSync(join(dir, name), "utf8")]);
}

test("a reviewed count reduction matches an ordinary scan in a separately restored journal", t => {
  const f = fixture(t);
  const before = ok("scan", f.dir, actor, original, original, original, "--expect-digest", f.head);
  const baseline = f.path("baseline.json"), second = f.path("restored");
  ok("export", f.dir, "--expect-digest", before.head, "--out", baseline);
  ok("restore", second, baseline, "--expect-digest", before.head);
  const initial = journalBytes(f.dir), file = f.path("plan.json");
  const { plan, plan_digest } = ok(...preview(f.dir, before.head, original), "--out", file);
  assert.equal(plan_digest, digest(read(file)));
  assert.deepEqual(plan, read(file));
  assert.deepEqual(journalBytes(f.dir), initial);
  assert.equal(ok(...preview(second, before.head, original)).plan_digest, plan_digest);
  assert.equal(plan.inventory.length, 1);
  const item = plan.inventory[0];
  assert.deepEqual([item.action_digest, item.bundle_digest, item.before, item.after],
    [bundle.action.action_digest, digest(bundle), 3, 1]);
  assert.equal(plan.before.snapshot_digest, before.snapshot_digest);
  assert.equal(plan.before.scan_revision, before.revision);
  assert.equal(plan.after.scan_revision, before.revision + 1);
  assert.equal(plan.after.ready_to_close, true);
  assert.deepEqual(plan.after.issues, []);

  const committed = ok(...apply(second, before.head, file, plan_digest, original));
  const native = ok("scan", f.dir, actor, original, "--expect-digest", before.head);
  assert.equal(committed.plan_digest, plan_digest);
  assert.equal(committed.snapshot_digest, plan.after.snapshot_digest);
  assert.equal(committed.revision, before.revision + 1);
  for (const key of ["reconciliation", "issues", "delta", "ready_to_close", "snapshot_digest", "scan_count"]) {
    assert.deepEqual(committed[key], native[key], key);
  }
  const history = ok("history", second, "--expect-digest", committed.head);
  const nativeHistory = ok("history", f.dir, "--expect-digest", native.head);
  assert.deepEqual(history.events.slice(0, -1), read(baseline).events);
  const { event } = history.events.at(-1);
  assert.equal(event.previous, before.head);
  assert.equal(event.type, "scan");
  assert.equal(event.actor, actor);
  assert.deepEqual(event.data, nativeHistory.events.at(-1).event.data);
  const bytes = journalBytes(second);
  refused(...apply(second, before.head, file, plan_digest, original));
  assert.deepEqual(journalBytes(second), bytes);
});

test("a first scan forecasts readiness and shows which assigned missing actions survive the next scan", t => {
  const missing = digest("another synthetic action");
  const { dir, path, head } = fixture(t, missing);
  const first = ok(...preview(dir, head, original)).plan;
  assert.equal(first.before.snapshot_digest, null);
  assert.equal(first.after.ready_to_close, false);
  assert.deepEqual(first.inventory.map(row => [row.before, row.after]), [[0, 1]]);
  assert.deepEqual(first.after.issues.map(row => [row.action_digest, row.reason]), [[missing, "missing_action"]]);
  const historical = ok("scan", dir, actor, path("unreadable.json"), "--expect-digest", head);
  let pinned = historical.head;
  for (const issue of historical.issues) {
    pinned = ok("assign", dir, "coordinator", issue.id, "clerk", "--expect-digest", pinned).head;
  }
  const file = path("assignment-plan.json");
  const { plan, plan_digest } = ok(...preview(dir, pinned, original), "--out", file);
  assert.equal(plan.before.scan_revision, historical.revision);
  assert.deepEqual(plan.before.invalid_inputs, historical.reconciliation.invalid_inputs);
  assert.deepEqual(plan.after.invalid_inputs, []);
  assert.equal(plan.before.issues.length, 3);
  assert.ok(plan.before.issues.every(issue => issue.owner === "clerk" && issue.status === "assigned"));
  assert.deepEqual(plan.after.issues.map(issue => [issue.action_digest, issue.owner, issue.status]),
    [[missing, "clerk", "assigned"]]);
  const queued = ok(...apply(dir, pinned, file, plan_digest, original));
  assert.equal(queued.ready_to_close, false);
  assert.deepEqual(queued.issues.map(issue => issue.id), plan.after.issues.map(issue => issue.id));
  assert.equal(queued.delta.cleared.length, 2);
  assert.equal(queued.delta.retained.length, 1);
});

test("stale heads, tampered plans, changed inputs and unsafe destinations leave the journal intact", t => {
  const { dir, path, head } = fixture(t);
  const initial = journalBytes(dir), file = path("review.json"), nested = join(dir, "review.json");
  const { plan, plan_digest } = ok(...preview(dir, head, original), "--out", file);
  const oldFile = readFileSync(file);
  refused(...preview(dir, head, original), "--out", file);
  assert.deepEqual(readFileSync(file), oldFile);
  refused(...preview(dir, head, original), "--out", nested);
  assert.equal(existsSync(nested), false);
  const wrong = path("tampered.json");
  const altered = { ...plan, inventory: [] };
  writeFileSync(wrong, JSON.stringify(altered));
  refused(...apply(dir, head, wrong, plan_digest, original));
  refused(...apply(dir, head, wrong, digest(altered), original));
  refused(...apply(dir, head, file, digest("unrelated pin"), original));
  refused(...apply(dir, head, file, plan_digest, original, original));
  refused("apply-scan", dir, "replacement", file, original, "--expect-digest", head, "--expect-other-digest", plan_digest);
  refused(...apply(dir, head, file, plan_digest, path("absent")));
  for (const inputs of [[], [path("absent")], [original, path("absent")]]) {
    refused(...preview(dir, head, ...inputs), "--out", path("refused.json"));
  }
  assert.equal(existsSync(path("refused.json")), false);
  assert.deepEqual(journalBytes(dir), initial);
  const advanced = ok("scan", dir, actor, original, "--expect-digest", head);
  const advancedBytes = journalBytes(dir);
  refused(...apply(dir, head, file, plan_digest, original));
  refused(...apply(dir, advanced.head, file, plan_digest, original));
  assert.deepEqual(journalBytes(dir), advancedBytes);
  const closed = ok("close", dir, "lead", "One complete fixture", "--expect-digest", advanced.head);
  refused(...preview(dir, closed.head, original), "--out", path("refused.json"));
  assert.equal(existsSync(path("refused.json")), false);
  const reopened = ok("reopen", dir, "lead", "Check original again", "--expect-digest", closed.head);
  const next = ok(...preview(dir, reopened.head, original)).plan;
  assert.equal(next.before.scan_revision, advanced.revision);
  assert.equal(next.before.current_scan, false);
  assert.equal(next.after.current_scan, true);
});

test("the 64-input boundary and concurrent confirmations preserve one native scan revision", async t => {
  const { dir, path, head } = fixture(t);
  const inputs = Array(64).fill(original);
  const bounded = ok(...preview(dir, head, ...inputs));
  assert.equal(bounded.plan.inventory[0].after, 64);
  refused(...preview(dir, head, ...inputs, original), "--out", path("too-many.json"));
  assert.equal(existsSync(path("too-many.json")), false);
  const file = path("plan.json");
  const { plan_digest } = ok(...preview(dir, head, original), "--out", file);
  const args = [cli, "case", ...apply(dir, head, file, plan_digest, original)];
  const execute = promisify(execFile);
  const results = await Promise.allSettled([execute(process.execPath, args), execute(process.execPath, args)]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const { value } = results.find(result => result.status === "fulfilled");
  const committed = JSON.parse(value.stdout);
  const history = ok("history", dir, "--expect-digest", committed.head);
  assert.equal(history.events.length, 2);
  assert.equal(history.events.at(-1).event.type, "scan");
});
