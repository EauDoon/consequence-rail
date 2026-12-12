import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function runCli(script, args, { timeout = 5_000, env } = {}) {
  return spawnSync(process.execPath, [join(root, "cmd", script), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout,
    env: env === undefined ? process.env : { ...process.env, ...env },
  });
}

function stderrJson(result) {
  return JSON.parse(result.stderr.trim());
}

test("crctl help lists commands, faults, and flags", () => {
  const result = runCli("crctl.js", ["--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /crctl demo refund/);
  assert.match(result.stdout, /--fault <name>/);
  assert.match(result.stdout, /lost-response-after-commit/);
  assert.match(result.stdout, /missing-checkpoint/);
  assert.match(result.stdout, /enforced, cooperative \(default: enforced\)/);
  assert.match(result.stdout, /-h, --help/);
});

test("crctl rejects unknown commands and incomplete usage", () => {
  const unknown = runCli("crctl.js", ["explode"]);
  assert.equal(unknown.status, 1);
  assert.deepEqual(stderrJson(unknown), {
    code: "USAGE_INVALID",
    message: "Unknown command 'explode'. Run with --help.",
  });

  const demoOnly = runCli("crctl.js", ["demo"]);
  assert.equal(demoOnly.status, 1);
  assert.match(stderrJson(demoOnly).message, /Missing demo scenario/);

  const unknownDemo = runCli("crctl.js", ["demo", "nope"]);
  assert.equal(unknownDemo.status, 1);
  assert.match(stderrJson(unknownDemo).message, /Unknown demo scenario 'nope'/);
  // Both demo usage errors name every demo subcommand, not only the four fixtures.
  for (const message of [stderrJson(demoOnly).message, stderrJson(unknownDemo).message]) {
    assert.match(message, /Expected refund, inventory, ticket, plan, irreversible, recovery-preflight, list, find, or matrix\./);
  }

  const verifyNoFile = runCli("crctl.js", ["bundle", "verify"]);
  assert.equal(verifyNoFile.status, 1);
  assert.match(stderrJson(verifyNoFile).message, /Missing bundle file/);
});

test("crctl rejects missing flag values, flag-shaped values, and unknown flags", () => {
  const missingFault = runCli("crctl.js", ["demo", "refund", "--fault"]);
  assert.equal(missingFault.status, 1);
  assert.deepEqual(stderrJson(missingFault), {
    code: "USAGE_INVALID",
    message: "--fault requires a value. Run with --help.",
  });

  const flagAsValue = runCli("crctl.js", ["demo", "refund", "--fault", "--json"]);
  assert.equal(flagAsValue.status, 1);
  assert.deepEqual(stderrJson(flagAsValue), {
    code: "USAGE_INVALID",
    message: "--fault requires a value. Run with --help.",
  });

  const missingOut = runCli("crctl.js", ["demo", "refund", "--out"]);
  assert.equal(missingOut.status, 1);
  assert.match(stderrJson(missingOut).message, /--out requires a value/);

  const unknownFlag = runCli("crctl.js", ["demo", "irreversible", "--fault", "duplicate"]);
  assert.equal(unknownFlag.status, 1);
  assert.match(stderrJson(unknownFlag).message, /Flag --fault is not valid/);

  const unknownName = runCli("crctl.js", ["demo", "refund", "--typo"]);
  assert.equal(unknownName.status, 1);
  assert.match(stderrJson(unknownName).message, /Unknown flag --typo/);
});

test("crctl lists valid names when a demo fault is unknown", () => {
  const fault = runCli("crctl.js", ["demo", "refund", "--fault", "not-a-fault"]);
  assert.equal(fault.status, 1);
  const faultError = stderrJson(fault);
  assert.equal(faultError.code, "USAGE_INVALID");
  assert.match(faultError.message, /Unknown refund demo fault 'not-a-fault'/);
  assert.match(faultError.message, /duplicate/);

  const recoveryFault = runCli("crctl.js", [
    "demo",
    "recovery-preflight",
    "--fault",
    "duplicate",
  ]);
  assert.equal(recoveryFault.status, 1);
  assert.match(
    stderrJson(recoveryFault).message,
    /Unknown recovery-preflight demo fault 'duplicate'/,
  );
});

test("demo text distinguishes execution, reservation and remedy lookups", () => {
  for (const demo of ["refund", "inventory", "ticket"]) {
    for (const [fault, outcome, lookups] of [
      ["none", "settled", 0],
      ["duplicate", "compensated", 0],
      ["remedy-lost-response-after-commit", "compensated", 1],
      ["remedy-lost-response-before-commit", "disputed", 1],
    ]) {
      const args = ["demo", demo, "--fault", fault];
      const text = runCli("crctl.js", args);
      const json = runCli("crctl.js", [...args, "--json"]);
      assert.equal(text.status, 0, text.stderr);
      assert.equal(json.status, 0, json.stderr);
      const lines = Object.fromEntries(text.stdout.trim().split("\n").map((line) => line.split(": ")));
      const summary = JSON.parse(json.stdout);
      assert.equal(lines.outcome, outcome);
      assert.equal(lines.remedy_status_calls, String(lookups));
      for (const field of ["status_calls", "recourse_reservation_calls", "recourse_status_calls",
        "remedy_calls", "remedy_status_calls"]) {
        assert.equal(lines[field], String(summary[field]), `${demo} ${fault} ${field}`);
      }
      assert.equal(lines.execution_calls, String(summary.execute_calls));
    }
  }
});

test("demo assurance errors suggest only executable modes", () => {
  for (const name of ["refund", "inventory", "ticket"]) {
    const typo = runCli("crctl.js", ["demo", name, "--assurance", "prevented"]);
    assert.equal(typo.status, 1);
    assert.equal(stderrJson(typo).code, "USAGE_INVALID");
    assert.match(stderrJson(typo).message, /Unknown assurance mode 'prevented'\. Expected one of: enforced, cooperative\./);
    const observed = runCli("crctl.js", ["demo", name, "--assurance", "observed"]);
    assert.equal(observed.status, 1);
    assert.equal(stderrJson(observed).code, "MODE_NOT_EXECUTABLE");
  }
});

test("crctl maps missing, empty, and invalid JSON files to usage errors", () => {
  const dir = mkdtempSync(join(tmpdir(), "consequence-rail-cli-"));
  const missingPath = join(dir, "missing.json");
  const emptyPath = join(dir, "empty.json");
  const invalidPath = join(dir, "invalid.json");
  writeFileSync(emptyPath, "\n");
  writeFileSync(invalidPath, "{not-json");

  const missing = runCli("crctl.js", ["bundle", "verify", missingPath]);
  assert.equal(missing.status, 1);
  assert.equal(stderrJson(missing).code, "USAGE_INVALID");
  assert.match(stderrJson(missing).message, /File not found/);

  const empty = runCli("crctl.js", ["bundle", "verify", emptyPath]);
  assert.equal(empty.status, 1);
  assert.match(stderrJson(empty).message, /File is empty/);

  const invalid = runCli("crctl.js", ["recovery-preflight", "verify", invalidPath]);
  assert.equal(invalid.status, 1);
  assert.match(stderrJson(invalid).message, /File is not valid JSON/);
});

test("rail --help prints usage and does not start the sidecar", () => {
  const result = runCli("rail.js", ["--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage:/);
  assert.match(result.stdout, /--port <number>/);
  assert.match(result.stdout, /--clock <system\|demo>/);
  assert.match(result.stdout, /CONSEQUENCE_RAIL_PORT/);
  assert.match(result.stdout, /CONSEQUENCE_RAIL_CLOCK/);
  assert.doesNotMatch(result.stdout, /listening/);
  assert.equal(result.stderr, "");
});

test("rail rejects missing --port values and unknown arguments", () => {
  const missingPort = runCli("rail.js", ["--port"]);
  assert.equal(missingPort.status, 1);
  assert.deepEqual(stderrJson(missingPort), {
    code: "USAGE_INVALID",
    message: "--port requires an integer between 0 and 65535.",
  });

  const unknown = runCli("rail.js", ["--help-me"]);
  assert.equal(unknown.status, 1);
  assert.deepEqual(stderrJson(unknown), {
    code: "USAGE_INVALID",
    message: "Unknown argument --help-me.",
  });
});

test("rail reports a refused bind in the structured error form", async () => {
  const blocker = createServer();
  await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const { port } = blocker.address();
  try {
    const result = runCli("rail.js", ["--port", String(port)]);
    assert.equal(result.status, 1);
    const failure = stderrJson(result);
    assert.equal(failure.code, "LISTEN_FAILED");
    assert.match(failure.message, new RegExp(`could not bind 127\\.0\\.0\\.1:${port}`));
    assert.doesNotMatch(result.stderr, /at Server\.setupListenHandle/);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
});

test("rail rejects invalid --clock values and CONSEQUENCE_RAIL_* defaults", () => {
  const missingClock = runCli("rail.js", ["--clock"]);
  assert.equal(missingClock.status, 1);
  assert.deepEqual(stderrJson(missingClock), {
    code: "USAGE_INVALID",
    message: "--clock requires a value of system or demo.",
  });

  const unknownClock = runCli("rail.js", ["--clock", "production"]);
  assert.equal(unknownClock.status, 1);
  assert.deepEqual(stderrJson(unknownClock), {
    code: "USAGE_INVALID",
    message: "--clock must be one of: system, demo.",
  });

  const duplicateClock = runCli("rail.js", ["--clock", "demo", "--clock", "system"]);
  assert.equal(duplicateClock.status, 1);
  assert.deepEqual(stderrJson(duplicateClock), {
    code: "USAGE_INVALID",
    message: "Flag --clock was supplied more than once.",
  });

  const envPort = runCli("rail.js", [], { env: { CONSEQUENCE_RAIL_PORT: "70000" } });
  assert.equal(envPort.status, 1);
  assert.deepEqual(stderrJson(envPort), {
    code: "USAGE_INVALID",
    message: "CONSEQUENCE_RAIL_PORT must be an integer between 0 and 65535.",
  });

  const envClock = runCli("rail.js", [], { env: { CONSEQUENCE_RAIL_CLOCK: "frozen" } });
  assert.equal(envClock.status, 1);
  assert.deepEqual(stderrJson(envClock), {
    code: "USAGE_INVALID",
    message: "CONSEQUENCE_RAIL_CLOCK must be one of: system, demo.",
  });

  const emptyEnvUsesFlags = runCli("rail.js", ["--clock"], {
    env: { CONSEQUENCE_RAIL_PORT: "", CONSEQUENCE_RAIL_CLOCK: "" },
  });
  assert.equal(emptyEnvUsesFlags.status, 1);
  assert.equal(
    stderrJson(emptyEnvUsesFlags).message,
    "--clock requires a value of system or demo.",
  );

  const flagOverridesInvalidEnv = runCli("rail.js", ["--help"], {
    env: { CONSEQUENCE_RAIL_PORT: "not-a-port", CONSEQUENCE_RAIL_CLOCK: "frozen" },
  });
  assert.equal(flagOverridesInvalidEnv.status, 0);
});
import { rmSync } from "node:fs";
import { runRecoveryPreflightDemo } from "../src/recovery-demo.js";

test("recovery CLI checks explicit time with exclusive expiry and future drill rejection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rail-freshness-"));
  try {
    const { bundle } = await runRecoveryPreflightDemo();
    const file = join(dir, "drill.json");
    writeFileSync(file, JSON.stringify(bundle));
    const run = (at) => runCli("crctl.js", ["recovery-preflight", "verify", file, "--json", ...(at ? ["--at", at] : [])]);
    assert.equal(JSON.parse(run().stdout).freshness_checked, false);
    const current = run(bundle.drill_attestation.drilled_at);
    assert.equal(current.status, 0);
    assert.equal(JSON.parse(current.stdout).current, true);
    assert.equal(stderrJson(run(bundle.drill_attestation.expires_at)).code, "RECOVERY_ATTESTATION_EXPIRED");
    assert.equal(stderrJson(run("2000-01-01T00:00:00.000Z")).code, "RECOVERY_ATTESTATION_EXPIRED");
    assert.equal(run("yesterday").status, 1);
    assert.equal(runCli("crctl.js", ["demo", "refund", "--at", bundle.drill_attestation.drilled_at]).status, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
import { runRefundDemo } from "../src/demo.js";
import { digest } from "../src/canonical.js";

test("CLI verifies pinned bytes and fails closed for another otherwise valid artifact", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rail-pin-"));
  try {
    const { bundle } = await runRefundDemo();
    const file = join(dir, "audit.json");
    writeFileSync(file, JSON.stringify(bundle));
    const run = (pin) => runCli("crctl.js", ["bundle", "verify", file, "--expect-digest", pin, "--json"]);
    assert.equal(JSON.parse(run(digest(bundle)).stdout).bundle_digest, digest(bundle));
    assert.equal(stderrJson(run(digest({}))).code, "DIGEST_PIN_MISMATCH");
    assert.equal(stderrJson(run("invalid")).code, "DIGEST_PIN_INVALID");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("CLI and batch reject duplicate members before accepting an otherwise valid signature", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rail-duplicate-"));
  try {
    const { bundle } = await runRefundDemo();
    const file = join(dir, "duplicate.json");
    const original = JSON.stringify(bundle);
    writeFileSync(file, '{"profile":"receipt",' + original.slice(1));
    const single = runCli("crctl.js", ["bundle", "verify", file, "--json"]);
    assert.equal(single.status, 1);
    assert.equal(stderrJson(single).code, "JSON_DUPLICATE_KEY");
    writeFileSync(file, '{"\\u0070rofile":"receipt",' + original.slice(1));
    const batch = runCli("crctl.js", ["bundle", "verify-many", file, "--json"]);
    assert.equal(batch.status, 1);
    assert.equal(JSON.parse(batch.stdout).results[0].code, "JSON_DUPLICATE_KEY");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("new CLI workflows exercise verified review, comparison, batch, catalog and matrix", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rail-workflows-"));
  try {
    const first = join(dir, "first.json"), second = join(dir, "second.json");
    const { bundle } = await runRefundDemo();
    writeFileSync(first, JSON.stringify(bundle));
    writeFileSync(second, JSON.stringify((await runRefundDemo({ fault: "duplicate" })).bundle));
    const review = runCli("crctl.js", ["bundle", "review", first, "--json"]);
    assert.equal(review.status, 0);
    assert.equal(JSON.parse(review.stdout).verification_scope, "integrity_and_lifecycle_semantics");
    assert.equal(JSON.parse(review.stdout).trust_profile, "public_demo_keys_only");
    const compare = runCli("crctl.js", ["bundle", "compare", first, second, "--json"]);
    assert.equal(compare.status, 0);
    assert.equal(JSON.parse(compare.stdout).same_receipt, false);
    const batch = runCli("crctl.js", ["bundle", "verify-many", first, second, "--json"]);
    assert.equal(batch.status, 1);
    assert.equal(JSON.parse(batch.stdout).passed, 2);
    assert.equal(JSON.parse(batch.stdout).review_required, true);
    assert.equal(JSON.parse(runCli("crctl.js", ["demo", "list", "--json"]).stdout).scenarios.length, 5);
    // The matrix runs 41 fixtures in one process. Under the parallel suite on
    // a small or Windows runner it can pass the 5 second default and be killed.
    const matrix = runCli("crctl.js", ["demo", "matrix", "--json"], { timeout: 60_000 });
    assert.equal(matrix.status, 0);
    assert.equal(JSON.parse(matrix.stdout).passed, 41);
    for (const args of [["bundle", "compare", first], ["demo", "matrix", "bogus"], ["bundle", "review", first, "--fault", "duplicate"]]) {
      assert.equal(runCli("crctl.js", args).status, 1);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
import { DEMO_FAULTS } from "../src/demo.js";
import { INVENTORY_DEMO_FAULTS, runInventoryDemo } from "../src/inventory-demo.js";

async function findDashDigestBundle() {
  for (const [run, faults] of [[runRefundDemo, DEMO_FAULTS], [runInventoryDemo, INVENTORY_DEMO_FAULTS]]) {
    for (const fault of faults) {
      const { bundle } = await run({ fault });
      if (bundle && digest(bundle).startsWith("-")) return bundle;
    }
  }
  return null;
}

test("crctl pins a dash-leading digest as the next argument or with --name=value", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rail-dash-pin-"));
  try {
    const { bundle } = await runRefundDemo();
    const file = join(dir, "audit.json");
    writeFileSync(file, JSON.stringify(bundle));
    const absent = runCli("crctl.js", ["bundle", "verify", file, "--expect-digest", `-${"A".repeat(42)}`]);
    assert.equal(absent.status, 1);
    assert.equal(stderrJson(absent).code, "DIGEST_PIN_MISMATCH");
    const equalsForm = runCli("crctl.js", ["bundle", "verify", file, `--expect-digest=${digest(bundle)}`, "--json"]);
    assert.equal(equalsForm.status, 0);
    assert.equal(JSON.parse(equalsForm.stdout).bundle_digest, digest(bundle));

    const dashBundle = await findDashDigestBundle();
    assert.ok(
      dashBundle,
      "No refund or inventory demo bundle has a dash-leading digest; demo bytes changed, so pick another dash-leading fixture.",
    );
    const dashFile = join(dir, "dash.json");
    writeFileSync(dashFile, JSON.stringify(dashBundle));
    const pin = digest(dashBundle);
    for (const args of [["--expect-digest", pin], [`--expect-digest=${pin}`]]) {
      const result = runCli("crctl.js", ["bundle", "verify", dashFile, ...args, "--json"]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).bundle_digest, pin);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("crctl help lists inventory demo faults and the --name=value form", () => {
  const result = runCli("crctl.js", ["--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Inventory demo faults:/);
  for (const fault of INVENTORY_DEMO_FAULTS) {
    assert.ok(result.stdout.includes(fault), `help omits inventory fault ${fault}`);
  }
  assert.match(result.stdout, /--name=value/);
});

test("rail accepts only plain decimal ports and its help ends cleanly", () => {
  for (const value of ["0x1F90", "1e3", " 8080", "8080.0", "+80", "65536", "08080", ""]) {
    const result = runCli("rail.js", ["--port", value]);
    assert.equal(result.status, 1, `--port ${JSON.stringify(value)}`);
    assert.equal(stderrJson(result).code, "USAGE_INVALID", `--port ${JSON.stringify(value)}`);
    assert.doesNotMatch(result.stdout, /listening/);
  }
  const env = runCli("rail.js", [], { env: { CONSEQUENCE_RAIL_PORT: "0x1F90" } });
  assert.equal(env.status, 1);
  assert.deepEqual(stderrJson(env), {
    code: "USAGE_INVALID",
    message: "CONSEQUENCE_RAIL_PORT must be an integer between 0 and 65535.",
  });
  const help = runCli("rail.js", ["--help"]);
  assert.ok(help.stdout.endsWith("  1  invalid usage, or the port could not be bound\n"));
});

test("crctl reports a malformed --at as usage before reading any artifact", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rail-at-"));
  try {
    const { bundle } = await runRecoveryPreflightDemo();
    const drill = join(dir, "drill.json");
    writeFileSync(drill, JSON.stringify(bundle));
    const settlement = join(dir, "settlement.json");
    writeFileSync(settlement, JSON.stringify((await runRefundDemo()).bundle));
    for (const args of [
      ["recovery-preflight", "verify", drill],
      ["recovery-preflight", "review", drill],
      ["recovery-preflight", "compare", drill, drill],
      ["recovery-preflight", "link", settlement, drill],
      ["recovery-preflight", "verify-many", drill, drill],
    ]) {
      for (const at of [["--at", "2035-01-01"], ["--at=yesterday"]]) {
        const result = runCli("crctl.js", [...args, ...at, "--json"]);
        assert.equal(result.status, 1, args.join(" "));
        assert.equal(result.stdout, "", args.join(" "));
        assert.deepEqual(stderrJson(result), {
          code: "USAGE_INVALID",
          message: "--at must be an exact ISO UTC timestamp, for example 2035-01-01T00:00:00.000Z. Run with --help.",
        });
      }
    }
    const current = runCli("crctl.js", ["recovery-preflight", "verify-many", drill, "--at", bundle.drill_attestation.drilled_at]);
    assert.equal(current.status, 0, current.stderr);
    assert.equal(JSON.parse(current.stdout).passed, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("crctl verifies --help, -h and --version after -- as files instead of exiting 0", async () => {
  // Automation such as `crctl bundle verify -- "$file" && accept` must not
  // pass because a file name matched a help or version flag.
  for (const name of ["--help", "-h", "--version"]) {
    const missing = runCli("crctl.js", ["bundle", "verify", "--", name]);
    assert.equal(missing.status, 1, name);
    assert.equal(missing.stdout, "", name);
    assert.deepEqual(stderrJson(missing), {
      code: "USAGE_INVALID",
      message: `File not found: ${name}. Run with --help.`,
    });
  }
  const dir = mkdtempSync(join(tmpdir(), "crctl-end-of-options-"));
  try {
    writeFileSync(join(dir, "--help"), JSON.stringify((await runRefundDemo()).bundle));
    const verified = spawnSync(
      process.execPath,
      [join(root, "cmd", "crctl.js"), "bundle", "verify", "--", "--help"],
      { cwd: dir, encoding: "utf8", timeout: 5_000 },
    );
    assert.equal(verified.status, 0, verified.stderr);
    assert.match(verified.stdout, /^bundle_verification: pass\n/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.match(runCli("crctl.js", ["bundle", "verify", "--help", "--", "f"]).stdout, /^Consequence Rail CLI /);
  assert.equal(runCli("crctl.js", ["-h"]).status, 0);
  assert.match(runCli("crctl.js", ["--version", "--"]).stdout, /^consequence-rail \d/);
});

test("crctl recovery-preflight review usage errors name the review command", () => {
  const missing = runCli("crctl.js", ["recovery-preflight", "review"]);
  assert.equal(missing.status, 1);
  assert.deepEqual(stderrJson(missing), {
    code: "USAGE_INVALID",
    message: "Missing recovery-preflight file. Usage: crctl recovery-preflight review <file> [--json]. Run with --help.",
  });
  const extra = runCli("crctl.js", ["recovery-preflight", "review", "a.json", "b.json"]);
  assert.equal(extra.status, 1);
  assert.deepEqual(stderrJson(extra), {
    code: "USAGE_INVALID",
    message: "Unexpected extra argument for recovery-preflight review. Run with --help.",
  });
  const verifyExtra = runCli("crctl.js", ["recovery-preflight", "verify", "a.json", "b.json"]);
  assert.equal(stderrJson(verifyExtra).message, "Unexpected extra argument for recovery-preflight verify. Run with --help.");
});
