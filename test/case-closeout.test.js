import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { promisify } from "node:util";
import { demoTrustConfig } from "../src/trust-config.js";
import { runRefundDemo } from "../src/demo.js";

const cli = fileURLToPath(new URL("../cmd/crctl.js", import.meta.url));

async function fixture(t, options = {}, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "rail-operator-case-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (name, value) => {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  const bundle = (await runRefundDemo(options)).bundle;
  const artifact = save("operator-private-artifact.json", bundle);
  const manifest = save("expectations.json", {
    format: "rail-closeout/v1",
    actions: [{
      action_digest: bundle.action.action_digest,
      allowed_outcomes: ["settled"],
      minimum_profile: "audit",
      require_enforced: true,
      ...overrides,
    }],
  });
  return { dir, save, artifact, manifest, bundle };
}

function run(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  assert.ifError(result.error);
  return result;
}

function success(...args) {
  const { status, stderr, stdout } = run(...args);
  assert.equal(status, 0, stderr || stdout);
  return JSON.parse(stdout);
}

function rejected(...args) {
  const { status, stdout, stderr } = run(...args);
  assert.notEqual(status, 0, stdout || stderr);
  return stderr || stdout;
}

function openCase(dir, manifest, ...flags) {
  const workspace = join(dir, "review");
  const result = success("case", "open", workspace, "batch-17", manifest, "coordinator", ...flags);
  assert.equal(typeof result.head, "string");
  const status = () => success("case", "status", workspace);
  const queue = () => success("case", "queue", workspace).issues;
  const mutate = (verb, ...args) =>
    success("case", verb, workspace, ...args, "--expect-digest", status().head);
  const refuse = (verb, ...args) => {
    const before = status().head;
    rejected("case", verb, workspace, ...args, "--expect-digest", before);
    assert.equal(status().head, before, "refusal must preserve the prior journal head");
  };
  return { workspace, status, queue, mutate, refuse };
}

test("a hard exception needs new evidence; rescanning, closing and reopening survive CLI restarts", async t => {
  const { dir, save, manifest, artifact } = await fixture(t);
  const { workspace, status, queue, mutate, refuse } = openCase(dir, manifest);
  assert.equal(status().phase, "open");
  assert.equal(status().ready_to_close, false);
  refuse("close", "lead", "Unreviewed");

  // The case captures the expectations at intake. A path may point elsewhere tomorrow.
  writeFileSync(manifest, "{}");
  mutate("scan", "analyst");
  const missing = queue().find(issue => issue.reason === "missing_action");
  assert.ok(missing?.blocking);
  mutate("assign", "lead", missing.id, "analyst");
  const evidence = save("desk-ticket.json", { reference: "case-17" });
  refuse("propose", "analyst", missing.id, evidence, "Reviewed");
  refuse("close", "lead", "Forced completion");

  const invalid = save("invalid-input", { unrecognized: true });
  mutate("scan", "analyst", artifact, invalid);
  assert.equal(status().ready_to_close, false);
  mutate("scan", "analyst", artifact);
  assert.equal(status().ready_to_close, true);
  mutate("close", "lead", "Matched the expected action");
  assert.equal(status().phase, "closed");
  refuse("scan", "analyst", artifact);
  mutate("reopen", "lead", "Late evidence arrived");
  assert.equal(status().phase, "open");
  refuse("close", "lead", "Reuse the old scan");
  mutate("scan", "analyst", invalid);
  assert.equal(status().ready_to_close, false);
  const history = success("case", "history", workspace);
  assert.equal(history.head, status().head);
  assert.doesNotMatch(JSON.stringify(history), /operator-private-artifact|operator-case-.*review[/\\]/);
});

test("compensation attention requires assigned evidence and independent review; changed evidence returns to review", async t => {
  const { dir, save, artifact, manifest } = await fixture(t, { fault: "duplicate" }, {
    allowed_outcomes: ["compensated"],
  });
  const { workspace, queue, mutate, refuse, status } = openCase(dir, manifest);
  mutate("scan", "analyst", artifact);
  const compensation = queue().find(issue => issue.reason === "compensation_recorded");
  assert.ok(compensation);
  assert.equal(status().ready_to_close, false);

  const evidence = save("private-review.json", { reference: "local-17", note: "private-evidence-body" });
  mutate("assign", "coordinator", compensation.id, "owner");
  refuse("propose", "other", compensation.id, evidence, "Compensation examined");
  mutate("propose", "owner", compensation.id, evidence, "Compensation examined");
  refuse("decide", "owner", compensation.id, "approve", "Self-review");
  refuse("decide", "OWNER", compensation.id, "approve", "Changed capitalization");
  mutate("decide", "reviewer", compensation.id, "reject", "More detail needed");
  assert.equal(status().ready_to_close, false);
  mutate("propose", "owner", compensation.id, evidence, "Addressed review request");
  mutate("decide", "reviewer", compensation.id, "approve", "Evidence is sufficient");
  assert.equal(status().ready_to_close, true);
  mutate("scan", "analyst", artifact, artifact);
  assert.equal(status().ready_to_close, true, "duplicate copies preserve the reviewed observation");
  const other = save("compensated-again.json", (await runRefundDemo({
    fault: "remedy-lost-response-after-commit",
  })).bundle);
  mutate("scan", "analyst", other);
  assert.equal(status().ready_to_close, false);
  const changed = queue().find(issue => issue.reason === "compensation_recorded");
  assert.ok(changed);
  assert.notEqual(changed.status, "approved");
  const history = JSON.stringify(success("case", "history", workspace));
  assert.ok(!history.includes("private-evidence-body"));
  assert.ok(!history.includes(dir));
});

test("trust and revision pins survive handoff; tampering or stale writers cannot advance the case", async t => {
  const { dir, save, artifact, manifest } = await fixture(t);
  const trust = demoTrustConfig();
  const keys = save("desk-keys.json", trust);
  const changed = save("different-keys.json", { ...trust, rail: [] });
  const { workspace, status, mutate, refuse } = openCase(dir, manifest, "--trusted-keys", keys);
  const initial = status().head;
  refuse("scan", "analyst", artifact, "--trusted-keys", changed);
  rejected("case", "scan", workspace, "analyst", artifact, "--trusted-keys", keys);
  assert.equal(status().head, initial);

  const scan = ["case", "scan", workspace, "analyst", artifact, "--trusted-keys", keys, "--expect-digest", initial];
  const runAsync = promisify(execFile);
  const race = await Promise.allSettled([
    runAsync(process.execPath, [cli, ...scan]), runAsync(process.execPath, [cli, ...scan]),
  ]);
  assert.equal(race.filter(result => result.status === "fulfilled").length, 1, "one writer must win");
  assert.notEqual(status().head, initial);
  assert.equal(status().ready_to_close, true);

  mutate("close", "lead", "Ready for transfer");
  const finalHead = status().head;
  const archive = join(dir, "handoff.json");
  success("case", "export", workspace, "--out", archive);
  const bytes = readFileSync(archive, "utf8");
  rejected("case", "export", workspace, "--out", archive);
  assert.equal(readFileSync(archive, "utf8"), bytes);
  assert.ok(!bytes.includes(dir));

  const restored = join(dir, "restored");
  rejected("case", "restore", restored, archive, "--expect-digest", initial);
  assert.equal(existsSync(restored), false);
  const edited = join(dir, "edited.json");
  const tamperedBytes = bytes.replace("Ready for transfer", "Ready after edits");
  assert.notEqual(tamperedBytes, bytes);
  writeFileSync(edited, tamperedBytes);
  rejected("case", "restore", restored, edited, "--expect-digest", finalHead);
  assert.equal(existsSync(restored), false);

  success("case", "restore", restored, archive, "--expect-digest", finalHead);
  const restoredStatus = success("case", "status", restored);
  assert.equal(restoredStatus.phase, "closed");
  assert.equal(restoredStatus.head, finalHead);
  rejected("case", "restore", restored, archive, "--expect-digest", finalHead);
  assert.equal(success("case", "status", restored).head, finalHead);
});

test("competing receipts and unexpected actions stay visible and cannot be disposed by a reviewer", async t => {
  const { dir, save, artifact, manifest } = await fixture(t);
  const { workspace, status, queue, mutate, refuse } = openCase(dir, manifest);
  const competing = save("second-receipt.json", (await runRefundDemo({ fault: "duplicate" })).bundle);
  const unlisted = save("unlisted-action.json", (await runRefundDemo({ assuranceMode: "cooperative" })).bundle);
  const note = save("opinion.json", { decision: "prefer first receipt" });

  mutate("scan", "operator", artifact);
  mutate("scan", "operator", competing, unlisted);
  const conflict = queue().find(issue => issue.reason === "conflicting_receipts");
  const unexpected = queue().find(issue => issue.reason === "unexpected_action");
  assert.ok(conflict?.blocking);
  assert.ok(unexpected?.blocking);
  mutate("assign", "lead", conflict.id, "owner");
  refuse("propose", "owner", conflict.id, note, "Choose the first receipt");
  refuse("close", "lead", "Override");
  mutate("scan", "operator", artifact, unlisted);
  assert.equal(status().ready_to_close, false);
  mutate("scan", "operator", artifact);
  assert.equal(status().ready_to_close, false);
  assert.ok(queue().some(issue => issue.reason === "conflicting_receipts"));
  refuse("close", "lead", "Omit the competing receipt");
  const priorHead = status().head;
  const next = join(dir, "continued");
  const successor = success("case", "continue", next, workspace, "lead", "--expect-digest", priorHead);
  const observed = success("case", "scan", next, "operator", artifact, "--expect-digest", successor.head);
  assert.equal(observed.ready_to_close, false);
  assert.ok(observed.issues.some(issue => issue.reason === "conflicting_receipts"));
});

test("a successor references the exact predecessor and repeats verification under its original expectations", async t => {
  const { dir, save, artifact, manifest } = await fixture(t);
  const keys = save("review-keys.json", demoTrustConfig());
  const { workspace, status, mutate } = openCase(dir, manifest, "--trusted-keys", keys);
  const first = status();
  mutate("scan", "analyst", artifact, "--trusted-keys", keys);
  mutate("close", "lead", "Completed original review");
  const prior = status();
  const successor = join(dir, "next-series");
  rejected("case", "continue", successor, workspace, "lead");
  rejected("case", "continue", successor, workspace, "lead", "--expect-digest", first.head);
  assert.equal(existsSync(successor), false);
  writeFileSync(manifest, "{}");

  const child = success("case", "continue", successor, workspace, "lead", "--expect-digest", prior.head);
  assert.equal(child.predecessor_head, prior.head);
  assert.equal(child.manifest_digest, prior.manifest_digest);
  assert.deepEqual(child.trust, prior.trust);
  assert.equal(child.scan_count, 0);
  assert.equal(child.phase, "open");
  assert.equal(child.ready_to_close, false);
  rejected("case", "close", successor, "lead", "Reuse prior approval", "--expect-digest", child.head);
  rejected("case", "scan", successor, "analyst", artifact, "--expect-digest", child.head);
  const reviewed = success("case", "scan", successor, "analyst", artifact,
    "--expect-digest", child.head, "--trusted-keys", keys);
  assert.equal(reviewed.ready_to_close, true);
  assert.equal(status().head, prior.head);
});

test("queue compares recorded revisions and routes only the next work for a label", async t => {
  const { dir, save, manifest, artifact } = await fixture(t, { fault: "duplicate" }, {
    allowed_outcomes: ["compensated"],
  });
  const { workspace, queue, mutate, status } = openCase(dir, manifest);
  const view = (...flags) => success("case", "queue", workspace, ...flags);
  const steps = actor => view("--next-for", actor).next_steps.map(row => row.action);
  assert.deepEqual(view("--unassigned").assignment_queue, []);
  mutate("scan", "reader");
  const missing = queue()[0];
  assert.deepEqual(steps("alex"), []);
  assert.equal(Object.hasOwn(view(), "assignment_queue"), false);
  const initial = status();
  const pending = view("--unassigned", "--since-revision", "1", "--next-for", "alex",
    "--expect-digest", initial.head);
  assert.deepEqual(pending.next_steps, []);
  assert.deepEqual(pending.assignment_queue, [{ id: missing.id, reason: missing.reason,
    blocking: true, owner: null, status: "open", action: "assign" }]);
  rejected("case", "queue", workspace, "--unassigned=false");
  rejected("case", "status", workspace, "--unassigned");
  assert.equal(status().head, initial.head);
  mutate("assign", "lead", missing.id, "alex");
  rejected("case", "queue", workspace, "--unassigned", "--expect-digest", initial.head);
  assert.deepEqual(view("--unassigned").assignment_queue, []);
  const pinned = status();
  assert.deepEqual(steps("alex"), ["correct_and_rescan"]);
  mutate("scan", "reader", artifact);
  const issue = queue().find(row => row.reason === "compensation_recorded");
  mutate("assign", "lead", issue.id, "alex");
  assert.deepEqual(steps("alex"), ["propose"]);
  mutate("propose", "alex", issue.id, save("review.json", { reviewed: true }), "Checked");
  const current = view();
  const report = view("--since-revision", "3", "--next-for", "peer", "--expect-digest", current.head);
  assert.equal(report.queue_changes.from_head, pinned.head);
  assert.deepEqual(report.queue_changes.cleared.map(row => row.id), [missing.id]);
  assert.deepEqual(report.queue_changes.opened.map(row => row.id), [issue.id]);
  assert.deepEqual(report.next_steps.map(row => row.action), ["review"]);
  assert.deepEqual(steps("ALEX"), []);
  const changes = view("--since-revision", "4").queue_changes;
  assert.deepEqual(changes.updated[0].fields, ["owner", "proposal", "status"]);
  assert.equal(changes.updated[0].before.status, "open");
  assert.equal(changes.updated[0].after.status, "proposed");
  assert.equal(view("--since-revision", "6").queue_changes.unchanged_count, 1);
  for (const bad of ["0", "01", "1.5", "7"]) rejected("case", "queue", workspace, "--since-revision", bad);
  rejected("case", "queue", workspace, "--next-for", "invalid label");
  rejected("case", "queue", workspace, "--since-revision", "3", "--expect-digest", pinned.head);
  assert.deepEqual(view(), current);
  mutate("decide", "peer", issue.id, "reject", "More detail needed");
  assert.deepEqual(steps("alex"), ["propose"]);
  assert.deepEqual(steps("peer"), []);
});
