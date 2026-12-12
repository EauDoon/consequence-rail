import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runRefundDemo } from "../src/demo.js";
import { runRecoveryPreflightDemo } from "../src/recovery-demo.js";
import { digest } from "../src/canonical.js";
import { ManualClock } from "../src/clock.js";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = args => spawnSync(process.execPath, [join(root, "cmd/crctl.js"), ...args], { cwd: root, encoding: "utf8", timeout: 10000 });

test("settlement batch counts actions once and withholds conflicting receipts", async t => {
  const dir = mkdtempSync(join(tmpdir(), "rail-action-count-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const settled = join(dir, "settled.json");
  const compensated = join(dir, "compensated.json");
  writeFileSync(settled, JSON.stringify((await runRefundDemo()).bundle));
  writeFileSync(compensated, JSON.stringify((await runRefundDemo({ fault: "duplicate" })).bundle));
  const repeated = cli(["bundle", "verify-many", settled, settled]);
  assert.equal(repeated.status, 0, repeated.stderr);
  const repeatedReport = JSON.parse(repeated.stdout);
  assert.equal(repeatedReport.outcome_counts.settled, 2);
  assert.deepEqual(repeatedReport.action_summary, {
    verified_actions: 1, conflicting_actions: 0, outcome_counts: { settled: 1, compensated: 0, disputed: 0 },
  });
  const conflict = cli(["bundle", "verify-many", settled, compensated, settled, join(dir, "missing.json")]);
  assert.equal(conflict.status, 1);
  const report = JSON.parse(conflict.stdout);
  assert.equal(report.failed, 1);
  assert.deepEqual(report.action_summary, {
    verified_actions: 1, conflicting_actions: 1, outcome_counts: { settled: 0, compensated: 0, disputed: 0 },
  });
  assert.equal(report.differing_receipts.length, 1);
  const receipt = join(dir, "receipt.json");
  const inventory = join(dir, "inventory.json");
  assert.equal(cli(["bundle", "receipt", settled, "--out", receipt]).status, 0);
  assert.equal(cli(["demo", "inventory", "--out", inventory]).status, 0);
  const mixed = cli(["bundle", "verify-many", receipt, settled, inventory, "--allow-receipt-profile"]);
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.deepEqual(JSON.parse(mixed.stdout).action_summary, {
    verified_actions: 2, conflicting_actions: 0, outcome_counts: { settled: 2, compensated: 0, disputed: 0 },
  });
});

test("review exports verified JSON and Markdown without overwriting or creating failed reports", async t => {
  const dir = mkdtempSync(join(tmpdir(), "rail-report-export-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [group, bundle] of [["bundle", (await runRefundDemo()).bundle], ["recovery-preflight", (await runRecoveryPreflightDemo()).bundle]]) {
    const input = join(dir, `${group}.json`);
    writeFileSync(input, JSON.stringify(bundle));
    for (const format of ["json", "markdown"]) {
      const output = join(dir, `${group}-report.${format}`);
      const args = [group, "review", input, `--${format}`, "--out", output, "--expect-digest", digest(bundle)];
      const result = cli(args);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(output, "utf8"), result.stdout);
      assert.equal(cli(args).status, 1);
      assert.equal(readFileSync(output, "utf8"), result.stdout);
      const absent = join(dir, `${group}-${format}-failed`);
      const failed = cli([group, "review", input, `--${format}`, "--out", absent, "--expect-digest", digest({})]);
      assert.equal(failed.status, 1);
      assert.equal(failed.stdout, "");
      assert.equal(existsSync(absent), false);
    }
    assert.equal(cli([group, "verify", input, "--out", join(dir, "unexpected")]).status, 1);
  }
});

test("both batch commands count input failures separately from verified artifacts", t => {
  const dir = mkdtempSync(join(tmpdir(), "rail-batch-count-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const missing = join(dir, "absent.json");
  for (const group of ["bundle", "recovery-preflight"]) {
    const run = cli([group, "verify-many", missing, missing, "--json"]);
    assert.equal(run.status, 1, run.stderr);
    const report = JSON.parse(run.stdout);
    assert.equal(report.failed, 2);
    assert.deepEqual(report.failure_counts, { [report.results[0].code]: 2 });
    assert.equal(report.unique_bundle_count, 0);
  }
});

test("qualified-drill gates separate authentic failed drills from acceptance and freshness", async t => {
  const dir = mkdtempSync(join(tmpdir(), "rail-qualified-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const good = join(dir, "good.json"), failed = join(dir, "failed.json");
  const bundle = (await runRecoveryPreflightDemo()).bundle;
  writeFileSync(good, JSON.stringify(bundle));
  writeFileSync(failed, JSON.stringify((await runRecoveryPreflightDemo({ fault: "remedy-failure" })).bundle));
  for (const command of ["verify", "verify-many"]) {
    const accepted = cli(["recovery-preflight", command, good, "--require-qualified", "--json"]);
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(JSON.parse(accepted.stdout).qualification_expectation_met, true);
    const rejected = cli(["recovery-preflight", command, failed, "--require-qualified", "--json"]);
    assert.equal(rejected.status, 1);
    assert.equal(JSON.parse(rejected.stdout).valid, true);
    assert.equal(JSON.parse(rejected.stdout).qualification_expectation_met, false);
    assert.equal(cli(["recovery-preflight", command, good, "--require-qualified", "--at", bundle.drill_attestation.expires_at]).status, 1);
  }
  const conflict = cli(["recovery-preflight", "verify-many", good, failed, "--json"]);
  assert.equal(conflict.status, 1);
  assert.equal(JSON.parse(conflict.stdout).review_required, true);
  assert.equal(cli(["recovery-preflight", "review", good, "--require-qualified"]).status, 1);
});

test("expected-outcome gates keep valid compensated receipts distinct from settled requirements", async t => {
  const dir = mkdtempSync(join(tmpdir(), "rail-outcome-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "compensated.json");
  writeFileSync(file, JSON.stringify((await runRefundDemo({ fault: "duplicate" })).bundle));
  for (const command of ["verify", "verify-many"]) {
    const accepted = cli(["bundle", command, file, "--require-outcome", "compensated", "--json"]);
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(JSON.parse(accepted.stdout).outcome_expectation_met, true);
    const rejected = cli(["bundle", command, file, "--require-outcome", "settled", "--json"]);
    assert.equal(rejected.status, 1);
    assert.equal(JSON.parse(rejected.stdout).valid, true);
    assert.equal(JSON.parse(rejected.stdout).outcome_expectation_met, false);
  }
  assert.equal(cli(["bundle", "verify", file, "--require-outcome", "unknown"]).status, 1);
  assert.equal(cli(["bundle", "review", file, "--require-outcome", "settled"]).status, 1);
});

test("recovery batches count one action per agreed drill and explain contested checks", async t => {
  const dir = mkdtempSync(join(tmpdir(), "rail-drill-count-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [good, missed, failed] = ["none", "fault-not-observed", "remedy-failure"].map(fault => join(dir, fault + ".json"));
  const bundle = (await runRecoveryPreflightDemo()).bundle;
  writeFileSync(good, JSON.stringify(bundle));
  writeFileSync(missed, JSON.stringify((await runRecoveryPreflightDemo({ fault: "fault-not-observed" })).bundle));
  writeFileSync(failed, JSON.stringify((await runRecoveryPreflightDemo({ fault: "remedy-failure" })).bundle));
  function run(status, ...args) {
    const result = cli(["recovery-preflight", ...args]);
    assert.equal(result.status, status, result.stderr);
    return JSON.parse(result.stdout);
  }
  const repeated = run(0, "verify-many", good, good);
  assert.equal(repeated.qualification_counts.QUALIFIED_EXACT, 2);
  assert.equal(repeated.action_summary.verified_actions, 1);
  assert.equal(repeated.action_summary.qualification_counts.QUALIFIED_EXACT, 1);
  const expired = run(1, "verify-many", good, "--at", bundle.drill_attestation.expires_at);
  assert.equal(expired.action_summary.verified_actions, 0);
  assert.equal("failed_checks" in expired.results[0], false);
  for (const paths of [[missed, failed], [failed, missed, failed], [good, missed, join(dir, "missing")]]) {
    const batch = run(1, "verify-many", ...paths);
    assert.equal(batch.review_required, true);
    assert.deepEqual(batch.action_summary, {
      verified_actions: 1, conflicting_actions: 1,
      qualification_counts: { QUALIFIED_EXACT: 0, REVIEW_COMPENSATED: 0, NOT_QUALIFIED: 0, NOT_TESTABLE_LOCAL: 0 },
    });
  }
  const same = run(0, "compare", missed, missed);
  assert.equal(same.same_attestation, true);
  assert.deepEqual(same.check_changes, []);
  const comparison = run(0, "compare", missed, failed);
  assert.equal(comparison.same_coverage, true);
  assert.equal(comparison.same_attestation, false);
  assert.deepEqual(comparison.changes, []);
  assert.deepEqual(comparison.check_changes, [
    { field: "fault_observed", left: false, right: true },
    { field: "oracle_satisfied", left: true, right: false },
    { field: "exact_state_restored", left: true, right: false },
  ]);
  assert.deepEqual(run(0, "compare", failed, missed).check_changes,
    comparison.check_changes.map(({ field, left, right }) => ({ field, left: right, right: left })));
});

test("saved drill links retain the review instant and remaining validity", async t => {
  const dir = mkdtempSync(join(tmpdir(), "rail-link-window-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const settlement = join(dir, "settlement.json"), drill = join(dir, "drill.json");
  writeFileSync(settlement, JSON.stringify((await runRefundDemo()).bundle));
  writeFileSync(drill, JSON.stringify((await runRecoveryPreflightDemo()).bundle));
  const link = (...extra) => cli(["recovery-preflight", "link", settlement, drill, ...extra]);
  for (const [at, remaining] of [[null, null], ["2035-01-01T00:00:00.000Z", 300000], ["2035-01-01T00:04:59.999Z", 1]]) {
    const result = at ? link("--at", at) : link();
    assert.equal(result.status, 0, result.stderr);
    const row = JSON.parse(result.stdout);
    assert.equal(row.bindings_match, true);
    assert.equal(row.freshness_checked, at !== null);
    assert.equal(row.checked_at, at);
    assert.equal(row.remaining_validity_ms, remaining);
  }
  const expired = link("--at", "2035-01-01T00:05:00.000Z");
  assert.equal(expired.status, 1);
  assert.equal(expired.stdout, "");
  assert.equal(JSON.parse(expired.stderr).code, "RECOVERY_ATTESTATION_EXPIRED");
});

test("saved drill comparisons and batches distinguish unchecked, current and expired evidence", async t => {
  const dir = mkdtempSync(join(tmpdir(), "rail-drill-window-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const left = join(dir, "first.json"), right = join(dir, "later.json");
  const start = "2035-01-01T00:00:00.000Z", last = "2035-01-01T00:04:59.999Z", end = "2035-01-01T00:05:00.000Z";
  writeFileSync(left, JSON.stringify((await runRecoveryPreflightDemo()).bundle));
  const clock = new ManualClock("2035-01-01T00:00:01.000Z");
  writeFileSync(right, JSON.stringify((await runRecoveryPreflightDemo({ clock })).bundle));
  function compare(a, b, ...extra) {
    const result = cli(["recovery-preflight", "compare", a, b, ...extra]);
    assert.equal(result.status, 0, result.stderr);
    const row = JSON.parse(result.stdout);
    return [row.freshness_checked, row.checked_at, row.left_remaining_validity_ms, row.right_remaining_validity_ms];
  }
  assert.deepEqual(compare(left, left), [false, null, null, null]);
  assert.deepEqual(compare(left, left, "--at", start), [true, start, 300000, 300000]);
  assert.deepEqual(compare(left, right, "--at", last), [true, last, 1, 1001]);
  assert.deepEqual(compare(right, left, "--at", last), [true, last, 1001, 1]);
  for (const [a, b, at, side, reason] of [
    [left, right, end, "left", "expired"], [right, left, end, "right", "expired"],
    [left, right, start, "right", "not_yet_valid"], [right, left, start, "left", "not_yet_valid"],
    [left, left, end, "left", "expired"],
  ]) {
    const rejected = cli(["recovery-preflight", "compare", a, b, "--at", at]);
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, "");
    const error = JSON.parse(rejected.stderr);
    assert.equal(error.code, "RECOVERY_ATTESTATION_EXPIRED");
    assert.equal(error.freshness_failure, reason);
    assert.equal(error.comparison_side, side);
    assert.equal(error.checked_at, at);
  }
  const badTime = cli(["recovery-preflight", "compare", left, right, "--at", "invalid"]);
  assert.equal(badTime.status, 1);
  assert.equal("comparison_side" in JSON.parse(badTime.stderr), false);
  const batch = (...args) => cli(["recovery-preflight", "verify-many", ...args]);
  const unchecked = JSON.parse(batch(left).stdout);
  assert.equal(unchecked.checked_at, null);
  assert.equal(unchecked.results[0].remaining_validity_ms, null);
  const mixed = batch(left, right, "--at", end);
  assert.equal(mixed.status, 1);
  const report = JSON.parse(mixed.stdout);
  assert.equal(report.checked_at, end);
  assert.equal(report.failed, 1);
  assert.equal(report.results[1].remaining_validity_ms, 1000);
  assert.equal(report.freshness_checked_count, 1);
  assert.equal(report.action_summary.verified_actions, 1);
  const rejected = JSON.parse(batch(left, "--at", end).stdout);
  assert.equal(rejected.checked_at, end);
  assert.equal(rejected.freshness_checked_count, 0);
  assert.equal(rejected.results[0].freshness_failure, "expired");

  const early = batch(right, left, join(dir, "missing.json"), "--at", start);
  assert.equal(early.status, 1);
  const atStart = JSON.parse(early.stdout);
  assert.equal(atStart.results[0].code, "RECOVERY_ATTESTATION_EXPIRED");
  assert.equal(atStart.results[0].freshness_failure, "not_yet_valid");
  assert.equal(atStart.results[1].remaining_validity_ms, 300000);
  assert.equal(atStart.passed, 1);
  assert.equal(atStart.failure_counts.RECOVERY_ATTESTATION_EXPIRED, 1);
  for (const row of [atStart.results[1], atStart.results[2], unchecked.results[0]]) {
    assert.equal("freshness_failure" in row, false);
  }
});

test("recovery review distinguishes an absent checkpoint from a recorded mismatch", async t => {
  const dir = mkdtempSync(join(tmpdir(), "rail-drill-checkpoint-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = [];
  for (const fault of ["missing-checkpoint", "corrupt-checkpoint", undefined]) {
    const file = join(dir, (fault ?? "healthy") + ".json");
    files.push(file);
    writeFileSync(file, JSON.stringify((await runRecoveryPreflightDemo({ fault })).bundle));
  }
  function compare(left, right) {
    const result = cli(["recovery-preflight", "compare", left, right]);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const [absent, mismatch, healthy] = files;
  const forward = compare(absent, mismatch);
  assert.equal(forward.same_coverage, true);
  assert.equal(forward.same_attestation, false);
  assert.deepEqual(forward.check_changes, [{ field: "checkpoint_present", left: false, right: true }]);
  assert.deepEqual(forward.left_review, {
    qualification: "NOT_QUALIFIED", failed_checks: ["checkpoint_present", "checkpoint_intact"]
  });
  assert.deepEqual(forward.right_review, { qualification: "NOT_QUALIFIED", failed_checks: ["checkpoint_intact"] });
  assert.doesNotMatch(JSON.stringify(forward), /"checkpoint_state"|"baseline_state"/);
  const reverse = compare(mismatch, absent);
  assert.deepEqual(reverse.check_changes, [{ field: "checkpoint_present", left: true, right: false }]);
  assert.deepEqual(reverse.left_review, forward.right_review);
  assert.deepEqual(reverse.right_review, forward.left_review);
  const same = compare(healthy, healthy);
  assert.deepEqual(same.check_changes, []);
  assert.deepEqual(same.left_review, { qualification: "QUALIFIED_EXACT", failed_checks: [] });
  assert.deepEqual(same.right_review, same.left_review);
  const mixed = cli(["recovery-preflight", "verify-many", absent, mismatch, healthy, absent, join(dir, "missing.json")]);
  assert.equal(mixed.status, 1);
  const batch = JSON.parse(mixed.stdout);
  assert.equal(batch.passed, 4);
  assert.equal(batch.failed, 1);
  assert.deepEqual(batch.results.slice(0, 4).map(row => row.failed_checks),
    [["checkpoint_present", "checkpoint_intact"], ["checkpoint_intact"], [], ["checkpoint_present", "checkpoint_intact"]]);
  assert.equal("failed_checks" in batch.results[4], false);
  assert.doesNotMatch(mixed.stdout, /"checkpoint_state"|"baseline_state"/);
  for (const file of files) {
    const review = cli(["recovery-preflight", "review", file, "--json"]);
    assert.equal(review.status, 0, review.stderr);
    const report = JSON.parse(review.stdout);
    assert.equal(report.checks.checkpoint_present, file !== absent);
    assert.equal(report.checks.checkpoint_intact, file === healthy);
    assert.equal(report.qualification, file === healthy ? "QUALIFIED_EXACT" : "NOT_QUALIFIED");
    assert.doesNotMatch(review.stdout, /"checkpoint_state"|"baseline_state"/);
    const markdown = cli(["recovery-preflight", "review", file, "--markdown"]);
    assert.equal(markdown.status, 0, markdown.stderr);
    assert.ok(markdown.stdout.includes("checkpoint&#95;present: " + (file === absent ? "not satisfied" : "pass")));
  }
});
