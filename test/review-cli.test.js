import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runRefundDemo } from "../src/demo.js";
import { runRecoveryPreflightDemo } from "../src/recovery-demo.js";
import { digest } from "../src/canonical.js";
import { MAX_ARTIFACT_BYTES } from "../src/artifact-files.js";
import { receiptBundle } from "../src/review.js";
import { demoTrustedKeys, demoConnectorTrustedKeys } from "../src/signing.js";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = args => spawnSync(process.execPath, [join(root, "cmd/crctl.js"), ...args], { cwd: root, encoding: "utf8", timeout: 10000 });

test("receipt exports round-trip at the byte boundary and preserve destinations when serialization exceeds it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rail-export-bound-"));
  const audit = (await runRefundDemo()).bundle;
  const pad = artifact => {
    artifact.trust_hint.warning = "";
    artifact.trust_hint.warning = "x".repeat(MAX_ARTIFACT_BYTES - Buffer.byteLength(JSON.stringify(artifact)));
    return JSON.stringify(artifact);
  };
  const input = join(dir, "audit.json"), output = join(dir, "receipt.json");
  writeFileSync(input, pad(audit));
  assert.equal(cli(["bundle", "receipt", input, "--out", output]).status, 0);
  assert(readFileSync(output).byteLength <= MAX_ARTIFACT_BYTES);
  assert.equal(cli(["bundle", "review", output]).status, 0);
  const receipt = receiptBundle(audit, { trustedKeys: demoTrustedKeys(), trustedConnectorKeys: demoConnectorTrustedKeys() });
  writeFileSync(input, pad(receipt));
  const before = readFileSync(output);
  const failed = cli(["bundle", "receipt", input, "--out", output]);
  assert.equal(failed.status, 1); assert.equal(failed.stdout, "");
  assert.equal(JSON.parse(failed.stderr).code, "ARTIFACT_TOO_LARGE");
  assert.deepEqual(readFileSync(output), before);
  const absent = join(dir, "not-created.json");
  assert.equal(cli(["bundle", "receipt", input, "--out", absent]).status, 1);
  assert.equal(existsSync(absent), false);
});

test("all offline report inputs support independent digest pins before report or export", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rail-review-pin-"));
  const settlement = (await runRefundDemo()).bundle, recovery = (await runRecoveryPreflightDemo()).bundle;
  const audit = join(dir, "audit.json"), drill = join(dir, "drill.json");
  writeFileSync(audit, JSON.stringify(settlement)); writeFileSync(drill, JSON.stringify(recovery));
  for (const command of ["review", "evidence", "timing", "timeline"]) {
    const good = cli(["bundle", command, audit, "--expect-digest", digest(settlement), "--json"]);
    assert.equal(good.status, 0, good.stderr);
    const bad = cli(["bundle", command, audit, "--expect-digest", digest({}), "--json"]);
    assert.equal(bad.status, 1); assert.equal(bad.stdout, "");
    assert.equal(JSON.parse(bad.stderr).code, "DIGEST_PIN_MISMATCH");
  }
  const output = join(dir, "receipt.json");
  const refused = cli(["bundle", "receipt", audit, "--out", output, "--expect-digest", digest({})]);
  assert.equal(refused.status, 1); assert.equal(existsSync(output), false);
  for (const [group, command, left, right, leftDigest, rightDigest] of [
    ["bundle", "compare", audit, audit, digest(settlement), digest(settlement)],
    ["recovery-preflight", "compare", drill, drill, digest(recovery), digest(recovery)],
    ["recovery-preflight", "link", audit, drill, digest(settlement), digest(recovery)],
  ]) {
    const args = [group, command, left, right, "--expect-digest", leftDigest, "--expect-other-digest"];
    assert.equal(cli([...args, rightDigest]).status, 0);
    const bad = cli([...args, digest({})]); assert.equal(bad.status, 1); assert.equal(bad.stdout, "");
    const failure = JSON.parse(bad.stderr);
    assert.equal(failure.code, "DIGEST_PIN_MISMATCH");
    assert.equal(failure.comparison_side, command === "compare" ? "right" : undefined);
    if (command !== "compare") continue;
    const stale = cli([group, command, left, right, "--expect-digest", digest({})]);
    assert.equal(stale.status, 1);
    assert.equal(stale.stdout, "");
    assert.deepEqual(JSON.parse(stale.stderr), { ...failure, comparison_side: "left" });
    const missing = join(dir, "missing.json");
    const single = JSON.parse(cli([group, "review", missing]).stderr);
    assert.equal(single.code, "USAGE_INVALID");
    assert.equal(single.comparison_side, undefined);
    for (const [a, b, side] of [[missing, right, "left"], [left, missing, "right"]]) {
      const unreadable = cli([group, command, a, b]);
      assert.equal(unreadable.status, 1);
      assert.equal(unreadable.stdout, "");
      assert.deepEqual(JSON.parse(unreadable.stderr), { ...single, comparison_side: side });
    }
  }
});

test("comparisons identify a valid file of the other report type in either position", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rail-comparison-type-"));
  const audit = join(dir, "audit.json"), drill = join(dir, "drill.json");
  writeFileSync(audit, JSON.stringify((await runRefundDemo()).bundle));
  writeFileSync(drill, JSON.stringify((await runRecoveryPreflightDemo()).bundle));
  for (const [group, correct, other] of [["bundle", audit, drill], ["recovery-preflight", drill, audit]]) {
    assert.equal(cli([group, "compare", correct, correct]).status, 0);
    const single = JSON.parse(cli([group, "review", other]).stderr);
    assert.equal(single.comparison_side, undefined);
    assert.equal(single.checked_at, undefined);
    for (const [a, b, side] of [[other, correct, "left"], [correct, other, "right"], [other, other, "left"]]) {
      const result = cli([group, "compare", a, b]);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.deepEqual(JSON.parse(result.stderr), { ...single, comparison_side: side });
    }
  }
});

test("offline CLI supports receipt round-trip, recovery diagnosis, batches and Markdown", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rail-review-flow-"));
  const audit = join(dir, "audit.json"), receipt = join(dir, "receipt.json"), drill = join(dir, "drill.json");
  assert.equal(cli(["demo", "refund", "--fault", "duplicate", "--out", audit]).status, 0);
  assert.equal(cli(["bundle", "receipt", audit, "--out", receipt]).status, 0);
  const before = readFileSync(receipt);
  assert.equal(cli(["bundle", "receipt", audit, "--out", receipt]).status, 1);
  assert.deepEqual(readFileSync(receipt), before);
  assert.equal(JSON.parse(cli(["bundle", "review", receipt, "--json"]).stdout).verification_scope, "integrity_only");
  assert.equal(cli(["bundle", "timing", receipt]).status, 1);
  assert.equal(cli(["demo", "recovery-preflight", "--fault", "remedy-failure", "--out", drill]).status, 0);
  const report = JSON.parse(cli(["recovery-preflight", "review", drill]).stdout);
  assert.equal(report.qualification, "NOT_QUALIFIED"); assert(report.failed_checks.includes("oracle_satisfied"));
  assert.equal(cli(["recovery-preflight", "verify-many", drill, join(dir, "missing.json")]).status, 1);
  for (const [group, file] of [["bundle", audit], ["bundle", receipt], ["recovery-preflight", drill]]) {
    const rendered = cli([group, "review", file, "--markdown"]);
    assert.equal(rendered.status, 0); assert.match(rendered.stdout, /^# /); assert.match(rendered.stdout, /## Limits/);
    assert.match(rendered.stdout, /^Verified with public demonstration keys only\.$/m);
    assert.doesNotMatch(rendered.stdout, /caller-supplied keys/);
    assert.equal(cli([group, "review", file, "--markdown", "--json"]).status, 1);
  }
});
