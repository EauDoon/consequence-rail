#!/usr/bin/env node

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkConnector } from "../src/connector-check.js";
import { DEMO_FAULTS, runIrreversibleDemo, runRefundDemo } from "../src/demo.js";
import {
  INVENTORY_DEMO_FAULTS,
  runInventoryDemo,
} from "../src/inventory-demo.js";
import { TICKET_DEMO_FAULTS, runTicketDemo } from "../src/ticket-demo.js";
import { runPlanDemo } from "../src/plan-demo.js";
import { ASSURANCE_MODES } from "../src/rail.js";
import { RailError } from "../src/errors.js";
import {
  RECOVERY_DEMO_FAULTS,
  runRecoveryPreflightDemo,
} from "../src/recovery-demo.js";
import { verifyRecoveryPreflight } from "../src/recovery-preflight.js";
import {
  demoConnectorTrustedKeys,
  demoRecoveryTrustedKeys,
  demoTrustedKeys,
} from "../src/signing.js";
import { parseChainCheckpoint, verifyBundleTimeline, verifyChainCheckpoint, verifySettlementArtifact } from "../src/verify.js";

import { assertArtifactDigest, readArtifactFile, serializeArtifact, writeExclusiveArtifactText as writeExclusiveText } from "../src/artifact-files.js";
import { compareBundles, reviewBundle, receiptBundle, evidenceInventory, lifecycleTiming } from "../src/review.js";
import { reconcileSettlementFiles } from "../src/reconciliation.js";
import { verifyArtifactFiles, verifyRecoveryFiles } from "../src/batch.js";
import { DEMO_ASSURANCE_MODES, findExercises, scenarioCatalog } from "../src/scenarios.js";
import { runScenarioMatrix, summarizeScenarioMatrix } from "../src/scenario-matrix.js";
import { digest } from "../src/canonical.js";
import { reviewRecovery, compareRecovery, linkRecovery } from "../src/recovery-review.js";
import { settlementMarkdown, recoveryMarkdown } from "../src/review-markdown.js";
import { parseCliArgs, usage } from "../src/cli-args.js";
import { demoTrustConfig, loadTrustedKeysFile } from "../src/trust-config.js";
import { runCase } from "../src/case-cli.js";
import { VERSION } from "../src/version.js";

function assertFlags(options, allowed) {
  for (const name of Object.keys(options)) {
    if (!allowed.has(name)) {
      throw usage(`Flag --${name} is not valid for this command.`);
    }
  }
}

async function runConnectorCheck(file, options) {
  const path = resolve(file);
  if (!existsSync(path)) {
    throw new RailError("ARTIFACT_NOT_FOUND", "The connector module was not found.", { file });
  }
  let harness;
  try {
    ({ default: harness } = await import(pathToFileURL(path).href));
  } catch (error) {
    throw new RailError("CONNECTOR_MODULE_INVALID", `The connector module did not load: ${error?.message ?? error}`, { file });
  }
  if (typeof harness !== "function") {
    throw new RailError("CONNECTOR_MODULE_INVALID", "The connector module must export a harness function as default.", { file });
  }
  const report = await checkConnector(harness);
  if (!report.passed) process.exitCode = 1;
  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  for (const { status, title, detail } of report.checks) {
    process.stdout.write(`${status.padEnd(7)} ${title}${detail ? `\n        ${detail}` : ""}\n`);
  }
  process.stdout.write(`connector_check: ${report.passed ? "pass" : "fail"}\n`);
}

function printHelp() {
  process.stdout.write(`Consequence Rail CLI ${VERSION}

Usage:
  crctl demo list [--json]
  crctl demo find [search terms] [--fault <name>] [--scenario <name>] [--result <label>] [--json]
  crctl demo matrix [all|refund|inventory|ticket|recovery-preflight|irreversible] [--summary] [--json]
  crctl demo inventory [--fault <name>] [--assurance <mode>] [--json] [--out <file>]
  crctl demo refund [--fault <name>] [--assurance <mode>] [--json] [--out <file>]
  crctl demo ticket [--fault <name>] [--assurance <mode>] [--json] [--out <file>]
  crctl demo plan [--commit | --compare] [--json]
  crctl demo irreversible [--json]
  crctl demo recovery-preflight [--fault <name>] [--json] [--out <file>]
  crctl bundle verify <file> [--expect-digest <digest>] [--expect-checkpoint <count>:<head>]
                       [--allow-receipt-profile] [--json]
  crctl bundle reconcile <manifest> <file>... [--trusted-keys <file>] [--json]
  crctl bundle verify-many <file>... [--allow-receipt-profile] [--json]
  crctl bundle timeline <file> [--expect-checkpoint <count>:<head>] [--json]
  crctl bundle review <file> [--expect-checkpoint <count>:<head>] [--json|--markdown] [--out <new-report>]
  crctl bundle receipt <file> --out <new-file> [--expect-checkpoint <count>:<head>] [--json]
  crctl bundle evidence <file> [--expect-checkpoint <count>:<head>] [--json]
  crctl bundle timing <audit-file> [--expect-checkpoint <count>:<head>] [--json]
  crctl bundle compare <left> <right> [--json]
  crctl recovery-preflight verify <file> [--at <ISO timestamp>] [--expect-digest <digest>] [--json]
  crctl recovery-preflight review <file> [--at <ISO timestamp>] [--json|--markdown] [--out <new-report>]
  crctl recovery-preflight compare <left> <right> [--at <ISO timestamp>] [--json]
  crctl recovery-preflight link <settlement> <drill> [--at <ISO timestamp>] [--json]
  crctl recovery-preflight verify-many <file>... [--at <ISO timestamp>] [--json]
  crctl case open <dir> <case-id> <manifest> <actor> [--trusted-keys <file>]
  crctl case scan <dir> <actor> [artifact...] --expect-digest <head> [--trusted-keys <file>]
  crctl case preview-scan <dir> <actor> <original>... --expect-digest <head> [--trusted-keys <file>] [--out <new-plan>]
  crctl case apply-scan <dir> <actor> <plan> <original>... --expect-digest <head>
                     --expect-other-digest <plan-digest> [--trusted-keys <file>]
  crctl case queue <dir> [--since-revision <n>] [--next-for <label>] [--unassigned] [--expect-digest <head>]
  crctl case status|history <dir> [--expect-digest <head>]
  crctl case assign <dir> <actor> <issue> <owner> --expect-digest <head>
  crctl case propose <dir> <owner> <issue> <evidence.json> <reason> --expect-digest <head>
  crctl case decide <dir> <reviewer> <issue> approve|reject <reason> --expect-digest <head>
  crctl case close|reopen <dir> <actor> <reason> --expect-digest <head>
  crctl case export <dir> --out <archive.json> [--expect-digest <head>]
  crctl case audit <archive.json> [original...] --expect-digest <case-head> [--trusted-keys <file>]
                   [--scan-revision <n>] [--predecessor-archive <file> ...]
  crctl case gaps <archive> [original...] --expect-digest <case-head> [--out <new-packet>]
  crctl case recheck <archive> <prior-packet> [original...] --expect-digest <case-head>
                     --expect-other-digest <packet-digest> [--out <new-packet>]
  crctl case advance <later-archive> <prior-packet> [original...] --from-head <prior-case-head>
                     --expect-digest <later-case-head> --expect-other-digest <prior-packet-digest>
                     [--out <new-packet>]
  crctl case adopt <archive> <prior-packet> [original...] --from-head <prior-head>
                   --expect-digest <candidate-head> --expect-other-digest <prior-packet-digest>
                   --owner-record <decision.json> --expect-owner-digest <decision-digest> [--out <new-receipt>]
  crctl case followup <later-archive> <adoption-receipt> [original...] --from-head <adopted-head>
                      --expect-digest <later-head> --expect-other-digest <receipt-digest>
                      --owner-record <decision.json> --expect-owner-digest <decision-digest> [--out <new-packet>]
  crctl case lineage <later-archive> <lineage-index> [original...] --from-head <first-head>
                     --expect-digest <later-head> --expect-other-digest <index-digest>
                     --chain-receipt <receipt> --chain-decision <decision> ... [--out <new-packet>]
  crctl case extend-adoption <later-archive> <lineage-index> [original...] (same pins and chain files)
                     --owner-record <fresh-decision> --expect-owner-digest <fresh-decision-digest> [--out <new-receipt>]
  crctl case recover-adoption <archive> <lineage-index> [adopted-original...] --link <1-based-index>
                     --from-head <first-head> --expect-digest <archive-head> --expect-other-digest <index-digest>
                     --owner-record <original-decision> [--prior-original <file> ...] [--prior-support <file> ...]
                     [--supporting-document <adopted-support> ...] [--out <recovered-receipt>]
  crctl case audit-withdrawal <archive> <adoption-receipt> [after-original...] --change-id <change-digest>
                     --from-head <adopted-head> --expect-digest <archive-head> --expect-other-digest <receipt-digest>
                     --owner-record <original-decision> --expect-owner-digest <decision-digest>
                     [--prior-original <before-file> ...] [--prior-support <before-document> ...]
                     [--supporting-document <after-document> ...] [--out <new-audit>]
  crctl case review-scope <candidate> <prior-packet> [current-original...] --from-head <prior-head>
                     --expect-digest <candidate-head> --expect-other-digest <prior-packet-digest>
                     [--at-original <revision>=<file> ...] [--at-support <revision>=<file> ...] [--out <new-review>]
  crctl case adopt-reviewed <candidate> <prior-packet> [current-original...] (same pins and revision evidence)
                     --owner-record <reviewed-decision> --expect-owner-digest <reviewed-decision-digest> [--out <new-handoff>]
  crctl case receive-reviewed <later-archive> <reviewed-handoff> [later-original...] --from-head <adopted-head>
                     --expect-digest <later-head> --expect-other-digest <handoff-digest>
                     --owner-record <reviewed-decision> --expect-owner-digest <reviewed-decision-digest>
                     [--at-original <revision>=<file> ...] [--at-support <revision>=<file> ...]
                     [--adopted-original <file> ...] [--adopted-support <file> ...] [--out <new-gap-packet>]
    These evidence review commands accept --trusted-keys <file>, repeated --predecessor-archive <file> and
    repeated --supporting-document <file> for evidence linked to current approvals.
  crctl case salvage <old-dir> --expect-digest <case-head> --out <external-archive.json>
  crctl case restore <new-dir> <archive.json> --expect-digest <head>
  crctl case continue <new-dir> <prior-dir> <actor> --expect-digest <head>
  crctl trust demo [--out <new-file>]
  crctl connector check <module.js> [--json]
  crctl --help
  crctl --version

Refund demo faults:
  ${DEMO_FAULTS.join(", ")}

Inventory demo faults:
  ${INVENTORY_DEMO_FAULTS.join(", ")}

Ticket demo faults (a registered non-money action class):
  ${TICKET_DEMO_FAULTS.join(", ")}

Recovery-preflight demo faults:
  ${RECOVERY_DEMO_FAULTS.join(", ")}

Assurance modes for refund, inventory and ticket demos:
  ${DEMO_ASSURANCE_MODES.join(", ")} (default: enforced)

Flags:
  --scenario <name>     Match a demo find scenario exactly, ignoring case (including plan)
  --result <label>      Match a demo find result exactly, ignoring case (with or without terms)
  --fault <name>        Synthetic fault to inject
  --assurance <mode>    Assurance mode for the refund, inventory and ticket demos
  --json                Print machine-readable JSON
  --compare             Plan demo: compare unwind and commit in separate synthetic runs
  --commit              Plan demo: keep the steps instead of halting and unwinding
  --markdown            Print a readable settlement or recovery review
  --out <file>          Write a demo bundle, receipt projection, review report or trust file
                        (must not exist)
  --at <ISO timestamp>  Require recovery qualification to be current at this instant
  --expect-digest <digest> Require the recorded canonical artifact digest
  --expect-other-digest <digest> Pin the second input of compare or link
  --require-outcome <outcome> Require settled, compensated or disputed (bundle verify/verify-many)
  --allow-receipt-profile Let bundle verify and verify-many accept receipt-profile bundles
                        with integrity-only verification (audit bundles still get full
                        lifecycle semantics)
  --require-qualified   Require QUALIFIED_EXACT (recovery verify/verify-many; add --at for freshness)
  --trusted-keys <file> Trust only the keys in this trusted-keys file (every bundle and
                        recovery-preflight command)
  --expect-checkpoint <count>:<head> Require the bundle's event chain to extend a
                        checkpoint recorded during the lifecycle (bundle verify, timeline,
                        review, receipt, evidence and timing)
  -h, --help            Show this help
  --version             Print the implementation version

  Every value flag also accepts the --name=value form, for example
  --expect-digest=<digest>. A digest pin may begin with a dash.

Trust:
  Without --trusted-keys, bundle and recovery-preflight commands trust only the
  public demonstration keys. With it, they trust only the keys the file lists
  for each role (rail, connector, recovery), and report trust_profile
  caller_supplied_keys with the file's trust_config_digest. The file format is
  consequence-rail/trusted-keys/v0.1. crctl trust demo prints the demonstration
  keys in that format, as a template.

Connector check:
  connector check imports the module and calls its default export, a harness
  that returns { connector, resource_id, parameters, cleanup } on a scratch
  target. It then performs and undoes real effects there under injected faults.
  Importing runs the module's code, so check only modules you trust. The guide
  is docs/connector-guide.md, with a working module in examples/.

Receipt profiles:
  bundle verify and verify-many demand the audit profile and refuse a receipt
  with SEMANTIC_INVALID. --allow-receipt-profile accepts receipts with
  integrity-only verification (signatures, chain, and the outcome, close-time
  and action-type bindings) and adds profile, verification_scope and
  limitations to the result. --require-outcome applies to both profiles.

Checkpoints:
  Every lifecycle response and GET /v0/actions/{id} returns event_count and
  event_chain_head. Record them as <event_count>:<event_chain_head> somewhere
  the rail operator does not control. --expect-checkpoint then fails with
  CHECKPOINT_MISMATCH unless event number <event_count> of the bundle has that
  hash, so a rewrite of any of the first <event_count> events is refused.
  Later events are not covered: record the checkpoint from the final lifecycle
  response to pin the outcome.

Examples:
  All single-artifact review, evidence, timing, timeline and receipt commands
  accept --expect-digest. Compare and link accept both digest pin flags.
  node ./cmd/crctl.js demo refund
  node ./cmd/crctl.js demo refund --fault duplicate
  node ./cmd/crctl.js demo refund --fault lost-response-after-commit
  node ./cmd/crctl.js demo irreversible
  node ./cmd/crctl.js demo recovery-preflight
`);
}

function printRefund(summary, asJson) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return;
  }
  const lines = [
    `scenario: ${summary.scenario}`,
    `fault: ${summary.fault}`,
    `action: ${summary.action_id}`,
    `assurance: ${summary.assurance_mode}`,
    `state: ${summary.state}`,
    `outcome: ${summary.outcome ?? "none"}`,
    `execution_calls: ${summary.execute_calls}`,
    `status_calls: ${summary.status_calls}`,
    `recourse_reservation_calls: ${summary.recourse_reservation_calls}`,
    `recourse_status_calls: ${summary.recourse_status_calls}`,
    `remedy_calls: ${summary.remedy_calls}`,
    `remedy_status_calls: ${summary.remedy_status_calls}`,
    ...(summary.scenario === "synthetic-inventory-allocation"
      ? [
          `active_allocations: ${summary.active_allocations}`,
          `allocated_quantity: ${summary.allocated_quantity}`,
          `inventory_on_hand: ${summary.inventory_on_hand}`,
        ]
      : summary.scenario === "synthetic-ticket-comment"
        ? [
            `action_type: ${summary.action_type}`,
            `active_comments: ${summary.active_comments}`,
            `deleted_comments: ${summary.deleted_comments}`,
          ]
        : [`active_refunds: ${summary.active_refunds}`]),
    `bundle_verification: ${summary.bundle_verification}`,
  ];
  if (summary.expected_rejection) {
    lines.push(`expected_rejection: ${summary.expected_rejection.code}`);
  }
  if (summary.tamper_detection) {
    lines.push(`tamper_detection: ${summary.tamper_detection.detected ? "pass" : "fail"}`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

function printRecoveryPreflight(summary, asJson) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    [
      `scenario: ${summary.scenario}`,
      `fault: ${summary.fault}`,
      `fixture_fidelity: ${summary.fixture_fidelity}`,
      `recovery_class: ${summary.recovery_class}`,
      `qualification: ${summary.qualification}`,
      `bundle_verification: ${summary.bundle_verification}`,
      `permit_without_preflight: ${summary.permit_without_preflight}`,
      `permit_after_preflight: ${summary.permit_after_preflight}`,
      `live_connector_execute_calls: ${summary.live_connector_execute_calls}`,
      `live_connector_remedy_calls: ${summary.live_connector_remedy_calls}`,
      `production_recovery_claimed: ${summary.production_recovery_claimed}`,
    ].join("\n") + "\n",
  );
}

function writeExclusiveJson(path, value) {
  writeExclusiveText(path, serializeArtifact(value));
}

function printReport(text, path) {
  if (path !== undefined) writeExclusiveText(path, text);
  process.stdout.write(text);
}

function readPinnedArtifact(path, expected) {
  const bundle = readArtifactFile(path);
  if (expected !== undefined) assertArtifactDigest(bundle, expected);
  return bundle;
}

function readComparisonInput(path, expected, side) {
  try {
    return readPinnedArtifact(path, expected);
  } catch (error) {
    if (!(error instanceof RailError)) throw error;
    throw new RailError(error.code, error.message, { ...error.details, comparison_side: side });
  }
}

// Without --trusted-keys every command trusts the public demonstration keys,
// exactly as before. With it, only the listed keys are trusted, and the file
// is loaded and validated before any artifact is read.
function loadTrust(options) {
  if (options["trusted-keys"] === undefined) {
    return {
      supplied: false,
      rail: demoTrustedKeys(),
      connector: demoConnectorTrustedKeys(),
      recovery: demoRecoveryTrustedKeys(),
      profile: { trust_profile: "public_demo_keys_only" },
    };
  }
  const config = loadTrustedKeysFile(options["trusted-keys"]);
  return {
    supplied: true,
    rail: config.rail,
    connector: config.connector,
    recovery: config.recovery,
    profile: { trust_profile: "caller_supplied_keys", trust_config_digest: config.trust_config_digest },
  };
}

function settlementTrust(trust) {
  return { trustedKeys: trust.rail, trustedConnectorKeys: trust.connector };
}

// Outputs that never reported a trust profile gain one only under the flag.
function suppliedProfile(trust) {
  return trust.supplied ? trust.profile : {};
}

function suppliedProfileLines(trust) {
  return trust.supplied
    ? [`trust_profile: ${trust.profile.trust_profile}`, `trust_config_digest: ${trust.profile.trust_config_digest}`]
    : [];
}

// Checked after the command's own verification, so its errors keep priority,
// and before any output is written.
function checkCheckpoint(bundle, checkpoint, trust) {
  return checkpoint === undefined ? undefined : verifyChainCheckpoint(bundle, checkpoint, settlementTrust(trust));
}

function checkpointFields(checked) {
  return checked === undefined ? {} : { checkpoint: checked };
}

function checkpointLines(checked) {
  return checked === undefined ? [] : [
    `checkpoint: ${checked.event_count}:${checked.event_chain_head} extended by ${checked.events_after_checkpoint} later events`,
  ];
}

function requireNoExtra(positional, count, command) {
  if (positional.length > count) {
    throw usage(`Unexpected extra argument for ${command}.`);
  }
}

function applyOutcomeExpectation(result, expected) {
  if (expected === undefined) return;
  result.expected_outcome = expected;
  result.outcome_expectation_met = (result.results ?? [result]).every(row => row.valid && row.outcome === expected);
  if (!result.outcome_expectation_met) process.exitCode = 1;
}

function applyQualificationExpectation(result, required) {
  if (!required) return;
  result.expected_qualification = "QUALIFIED_EXACT";
  result.qualification_expectation_met = (result.results ?? [result]).every(row => row.valid && row.qualification === "QUALIFIED_EXACT");
  if (!result.qualification_expectation_met) process.exitCode = 1;
}

async function main() {
  const args = process.argv.slice(2);
  // Arguments after "--" are positional. A file named --help, -h or
  // --version must be read, not answered with help and exit status 0.
  const end = args.indexOf("--");
  const flags = end === -1 ? args : args.slice(0, end);
  if (args.length === 0 || flags.includes("--help") || flags.includes("-h")) {
    printHelp();
    return;
  }
  if (flags.includes("--version")) {
    process.stdout.write(`consequence-rail ${VERSION}\n`);
    return;
  }

  const { positional, options } = parseCliArgs(args);
  if (options.at !== undefined) {
    const at = Date.parse(options.at);
    if (!Number.isFinite(at) || new Date(at).toISOString() !== options.at) {
      throw usage("--at must be an exact ISO UTC timestamp, for example 2035-01-01T00:00:00.000Z.");
    }
  }
  if (options["require-outcome"] !== undefined && !["settled", "compensated", "disputed"].includes(options["require-outcome"])) {
    throw usage("Expected outcome must be settled, compensated or disputed.");
  }
  if (options.json && options.markdown) throw usage("Choose --json or --markdown, not both.");
  let checkpoint;
  if (options["expect-checkpoint"] !== undefined) {
    try {
      checkpoint = parseChainCheckpoint(options["expect-checkpoint"]);
    } catch {
      throw usage("--expect-checkpoint must be <event_count>:<event_chain_head>, a positive count without leading zeros and an unpadded 43-character SHA-256 base64url digest.");
    }
  }
  const [command, subcommand, target] = positional;

  if (command === "case") {
    const result = runCase(subcommand, positional.slice(2), options, loadTrust);
    if (subcommand === "receive-reviewed" && result.reception_status !== "received") process.exitCode = 1;
    if (subcommand === "review-scope" && result.reviewed_status !== "ready_for_owner") process.exitCode = 1;
    if (subcommand === "adopt-reviewed" && result.reviewed_status !== "adopted") process.exitCode = 1;
    if (subcommand === "audit-withdrawal" && result.report.status !== "withdrawal_evidence_verified") process.exitCode = 1;
    if (subcommand === "recover-adoption" && result.recovery_status !== "recovered") process.exitCode = 1;
    if (subcommand === "audit" && !result.verified_current_scope) process.exitCode = 1;
    if (["advance", "followup", "lineage"].includes(subcommand) && result.advance.status !== "verified_extension") process.exitCode = 1;
    if (["adopt", "extend-adoption"].includes(subcommand) && result.adoption_status !== "adopted") process.exitCode = 1;
    if (["gaps", "recheck"].includes(subcommand) && !result.review.closeout_verified) process.exitCode = 1;
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return;
  }

  if (command === "demo") {
    if (subcommand === "find") {
      assertFlags(options, new Set(["json", "scenario", "result", "fault"]));
      const query = positional.slice(2).join(" ").trim();
      const label = options.result?.trim();
      if (label === "") throw usage("--result requires a nonblank result label.");
      const scenario = options.scenario?.trim();
      if (scenario === "") throw usage("--scenario requires a nonblank scenario name.");
      const fault = options.fault?.trim();
      if (fault === "") throw usage("--fault requires a nonblank fault name.");
      if (!query && !label && !scenario && !fault) throw usage("demo find requires a search term, --fault, --scenario or --result.");
      const result = findExercises(query, label, scenario, fault);
      if (options.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        const lines = result.matches.map((row) =>
          `${row.scenario} / ${row.mode ?? row.fault} (${row.result})\n  ${row.purpose}\n  ${row.command}`);
        process.stdout.write(`${result.case_count} matching exercises\n${lines.join("\n")}${lines.length ? "\n" : ""}`);
      }
      return;
    }
    if (subcommand === "matrix") {
      requireNoExtra(positional, 3, "demo matrix");
      assertFlags(options, new Set(["json", "summary"]));
      const result = await runScenarioMatrix(target ?? "all");
      process.stdout.write(`${JSON.stringify(options.summary ? summarizeScenarioMatrix(result) : result, null, 2)}\n`);
      if (!result.valid) process.exitCode = 1;
      return;
    }
    if (subcommand === "list") {
      requireNoExtra(positional, 2, "demo list");
      assertFlags(options, new Set(["json"]));
      process.stdout.write(`${JSON.stringify(scenarioCatalog(), null, 2)}\n`);
      return;
    }
    if (!subcommand) {
      throw usage("Missing demo scenario. Expected refund, inventory, ticket, plan, irreversible, recovery-preflight, list, find, or matrix.");
    }
    if (subcommand === "refund") {
      requireNoExtra(positional, 2, "demo refund");
      assertFlags(options, new Set(["fault", "assurance", "json", "out"]));
      const fault = options.fault ?? "none";
      const assuranceMode = options.assurance ?? "enforced";
      if (!DEMO_FAULTS.includes(fault)) {
        throw usage(
          `Unknown refund demo fault '${fault}'. Expected one of: ${DEMO_FAULTS.join(", ")}.`,
        );
      }
      if (!ASSURANCE_MODES.includes(assuranceMode)) {
        throw usage(
          `Unknown assurance mode '${assuranceMode}'. Expected one of: ${DEMO_ASSURANCE_MODES.join(", ")}.`,
        );
      }
      const result = await runRefundDemo({ fault, assuranceMode });
      if (options.out) {
        if (!result.bundle) {
          throw new RailError("RECEIPT_NOT_AVAILABLE", "This scenario did not produce a settlement bundle.");
        }
        writeExclusiveJson(options.out, result.bundle);
      }
      printRefund(result.summary, Boolean(options.json));
      return;
    }
    if (subcommand === "inventory") {
      requireNoExtra(positional, 2, "demo inventory");
      assertFlags(options, new Set(["fault", "assurance", "json", "out"]));
      const fault = options.fault ?? "none";
      const assuranceMode = options.assurance ?? "enforced";
      if (!INVENTORY_DEMO_FAULTS.includes(fault)) {
        throw usage(
          `Unknown inventory demo fault '${fault}'. Expected one of: ${INVENTORY_DEMO_FAULTS.join(", ")}.`,
        );
      }
      if (!ASSURANCE_MODES.includes(assuranceMode)) {
        throw usage(
          `Unknown assurance mode '${assuranceMode}'. Expected one of: ${DEMO_ASSURANCE_MODES.join(", ")}.`,
        );
      }
      const result = await runInventoryDemo({ fault, assuranceMode });
      if (options.out) {
        if (!result.bundle) {
          throw new RailError("RECEIPT_NOT_AVAILABLE", "This scenario did not produce a settlement bundle.");
        }
        writeExclusiveJson(options.out, result.bundle);
      }
      printRefund(result.summary, Boolean(options.json));
      return;
    }
    if (subcommand === "ticket") {
      requireNoExtra(positional, 2, "demo ticket");
      assertFlags(options, new Set(["fault", "assurance", "json", "out"]));
      const fault = options.fault ?? "none";
      const assuranceMode = options.assurance ?? "enforced";
      if (!TICKET_DEMO_FAULTS.includes(fault)) {
        throw usage(
          `Unknown ticket demo fault '${fault}'. Expected one of: ${TICKET_DEMO_FAULTS.join(", ")}.`,
        );
      }
      if (!ASSURANCE_MODES.includes(assuranceMode)) {
        throw usage(
          `Unknown assurance mode '${assuranceMode}'. Expected one of: ${DEMO_ASSURANCE_MODES.join(", ")}.`,
        );
      }
      const result = await runTicketDemo({ fault, assuranceMode });
      if (options.out) {
        if (!result.bundle) {
          throw new RailError("RECEIPT_NOT_AVAILABLE", "This scenario did not produce a settlement bundle.");
        }
        writeExclusiveJson(options.out, result.bundle);
      }
      printRefund(result.summary, Boolean(options.json));
      return;
    }
    if (subcommand === "plan") {
      requireNoExtra(positional, 2, "demo plan");
      assertFlags(options, new Set(["commit", "compare", "json"]));
      if (options.compare) {
        if (options.commit) throw usage("Choose either --compare or --commit.");
        const { summary: unwind } = await runPlanDemo({ mode: "unwind" });
        const { summary: commit } = await runPlanDemo({ mode: "commit" });
        const steps = unwind.steps.map((item, i) => ({
          step: item.step, unwind: item, commit: commit.steps[i],
        }));
        const comparison = { synthetic_only: true, steps, unwind, commit,
          additional_comments_if_committed: commit.active_comments - unwind.active_comments };
        const describe = (item) => item.state + " " + (item.outcome ?? "no receipt");
        process.stdout.write(options.json ? JSON.stringify(comparison, null, 2) + "\n" : [
          "Synthetic plan | unwind | commit",
          ...steps.map(row => "step " + row.step + " | " + describe(row.unwind) + " | " + describe(row.commit)),
          ...["active_comments", "execute_calls", "remedy_calls", "bundle_verification"]
            .map(key => [key, unwind[key], commit[key]].join(" | ")),
          "unwind order: " + unwind.unwind_order.join(", "),
        ].join("\n") + "\n");
        return;
      }
      const { summary } = await runPlanDemo({ mode: options.commit ? "commit" : "unwind" });
      if (options.json) {
        process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      } else {
        process.stdout.write([
          `scenario: ${summary.scenario}`,
          `mode: ${summary.mode}`,
          `plan: ${summary.plan_id}`,
          `plan_state: ${summary.plan_state}`,
          ...summary.steps.map((step) => `step_${step.step}: ${step.state} ${step.outcome ?? "no receipt"}`),
          `kill_switch: ${summary.kill_switch ?? "not used"}`,
          `unwind_order: ${summary.unwind_order.join(", ") || "none"}`,
          `active_comments: ${summary.active_comments}`,
          `bundle_verification: ${summary.bundle_verification}`,
        ].join("\n") + "\n");
      }
      return;
    }
    if (subcommand === "irreversible") {
      requireNoExtra(positional, 2, "demo irreversible");
      assertFlags(options, new Set(["json"]));
      const result = runIrreversibleDemo();
      if (options.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(
          [
            `scenario: ${result.scenario}`,
            `admitted: ${result.admitted}`,
            `decision: ${result.code}`,
            `reason: ${result.reason}`,
            `detail: ${result.detail ?? "none"}`,
          ].join("\n") + "\n",
        );
      }
      return;
    }
    if (subcommand === "recovery-preflight") {
      requireNoExtra(positional, 2, "demo recovery-preflight");
      assertFlags(options, new Set(["fault", "json", "out"]));
      const fault = options.fault ?? "none";
      if (!RECOVERY_DEMO_FAULTS.includes(fault)) {
        throw usage(
          `Unknown recovery-preflight demo fault '${fault}'. Expected one of: ${RECOVERY_DEMO_FAULTS.join(", ")}.`,
        );
      }
      const result = await runRecoveryPreflightDemo({ fault });
      if (options.out) {
        writeExclusiveJson(options.out, result.bundle);
      }
      printRecoveryPreflight(result.summary, Boolean(options.json));
      return;
    }
    throw usage(
      `Unknown demo scenario '${subcommand}'. Expected refund, inventory, ticket, plan, irreversible, recovery-preflight, list, find, or matrix.`,
    );
  }

  if (command === "bundle") {
    if (subcommand === "receipt") {
      requireNoExtra(positional, 3, "bundle receipt");
      assertFlags(options, new Set(["json", "out", "expect-digest", "trusted-keys", "expect-checkpoint"]));
      if (!target || !options.out) throw usage("Receipt export requires input and --out.");
      const trust = loadTrust(options);
      const input = readPinnedArtifact(target, options["expect-digest"]);
      const bundle = receiptBundle(input, settlementTrust(trust));
      const checked = checkCheckpoint(input, checkpoint, trust);
      writeExclusiveJson(options.out, bundle);
      process.stdout.write(`${JSON.stringify({ valid: true, profile: "receipt", bundle_digest: digest(bundle), ...trust.profile, ...checkpointFields(checked), semantics: "not_checked_in_exported_profile" }, null, 2)}\n`);
      return;
    }
    if (subcommand === "reconcile") {
      assertFlags(options, new Set(["json", "trusted-keys"]));
      if (!target || positional.length < 4) throw usage("Reconciliation requires a manifest and at least one artifact.");
      const trust = loadTrust(options);
      const result = reconcileSettlementFiles(readArtifactFile(target), positional.slice(3), settlementTrust(trust));
      process.stdout.write(`${JSON.stringify({ ...result, ...trust.profile }, null, 2)}\n`);
      if (!result.reconciled) process.exitCode = 1;
      return;
    }
    if (subcommand === "verify-many") {
      assertFlags(options, new Set(["json", "require-outcome", "trusted-keys", "allow-receipt-profile"]));
      const trust = loadTrust(options);
      const result = verifyArtifactFiles(positional.slice(2), {
        ...settlementTrust(trust),
        allowReceiptProfile: options["allow-receipt-profile"] === true,
      });
      applyOutcomeExpectation(result, options["require-outcome"]);
      process.stdout.write(`${JSON.stringify({ ...result, ...trust.profile }, null, 2)}\n`);
      if (!result.valid || result.review_required) process.exitCode = 1;
      return;
    }
    if (subcommand === "compare") {
      requireNoExtra(positional, 4, "bundle compare");
      assertFlags(options, new Set(["json", "expect-digest", "expect-other-digest", "trusted-keys"]));
      if (!target || !positional[3]) throw usage("Bundle comparison requires two files.");
      const trust = loadTrust(options);
      const result = compareBundles(
        readComparisonInput(target, options["expect-digest"], "left"),
        readComparisonInput(positional[3], options["expect-other-digest"], "right"),
        settlementTrust(trust));
      process.stdout.write(`${JSON.stringify({ ...result, ...trust.profile }, null, 2)}\n`);
      return;
    }
    if (!["verify", "timeline", "review", "evidence", "timing"].includes(subcommand)) {
      throw usage("Missing or unknown bundle command. Expected verify, verify-many, reconcile, timeline, review, receipt, evidence, timing, or compare.");
    }
    if (!target) {
      throw usage(`Missing bundle file. Usage: crctl bundle ${subcommand} <file> [--json].`);
    }
    requireNoExtra(positional, 3, `bundle ${subcommand}`);
    assertFlags(options, new Set(subcommand === "review" ? ["json", "markdown", "expect-digest", "out", "trusted-keys", "expect-checkpoint"] :
      subcommand === "verify" ? ["json", "expect-digest", "require-outcome", "trusted-keys", "expect-checkpoint", "allow-receipt-profile"] : ["json", "expect-digest", "trusted-keys", "expect-checkpoint"]));
    const trust = loadTrust(options);
    const bundle = readPinnedArtifact(target, options["expect-digest"]);
    if (subcommand === "review" && options.markdown) {
      // The checkpoint runs the same verification as the review (semantics
      // for audit bundles only), so a defective bundle fails the same way.
      const checked = checkCheckpoint(bundle, checkpoint, trust);
      printReport(settlementMarkdown(bundle, {
        ...settlementTrust(trust),
        trustProfile: trust.profile.trust_profile,
        ...(trust.supplied ? { trustConfigDigest: trust.profile.trust_config_digest } : {}),
        ...(checked === undefined ? {} : { checkpoint: checked }),
      }), options.out);
      return;
    }
    if (["review", "evidence", "timing"].includes(subcommand)) {
      const report = { review: reviewBundle, evidence: evidenceInventory, timing: lifecycleTiming }[subcommand];
      const result = report(bundle, settlementTrust(trust));
      Object.assign(result, trust.profile, checkpointFields(checkCheckpoint(bundle, checkpoint, trust)));
      printReport(serializeArtifact(result), options.out);
      return;
    }
    if (subcommand === "verify") {
      // Without --allow-receipt-profile this is the strict verifyBundle result.
      const allowReceiptProfile = options["allow-receipt-profile"] === true;
      const result = verifySettlementArtifact(bundle, { ...settlementTrust(trust), allowReceiptProfile });
      result.bundle_digest = digest(bundle);
      const checked = checkCheckpoint(bundle, checkpoint, trust);
      Object.assign(result, suppliedProfile(trust), checkpointFields(checked));
      applyOutcomeExpectation(result, options["require-outcome"]);
      if (options.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(
          [
            "bundle_verification: pass",
            `action: ${result.action_id}`,
            `outcome: ${result.outcome}`,
            `assurance: ${result.assurance_mode}`,
            `events: ${result.event_count}`,
            `semantics: ${result.semantics.status}`,
            ...(allowReceiptProfile ? [
              `profile: ${result.profile}`,
              `verification_scope: ${result.verification_scope}`,
              ...(result.limitations ?? []).map((limitation) => `limitation: ${limitation}`),
            ] : []),
            `trusted_key: ${result.trusted_key_id}`,
            ...suppliedProfileLines(trust),
            ...checkpointLines(checked),
            ...(options["require-outcome"] ? [`outcome_expectation_met: ${result.outcome_expectation_met}`] : []),
          ].join("\n") + "\n",
        );
      }
      return;
    }
    const result = verifyBundleTimeline(bundle, settlementTrust(trust));
    const checked = checkCheckpoint(bundle, checkpoint, trust);
    Object.assign(result, suppliedProfile(trust), checkpointFields(checked));
    if (options.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        [
          "bundle_verification: pass",
          `action: ${result.action_id}`,
          `outcome: ${result.outcome}`,
          `events: ${result.event_count}`,
          `event_chain_head: ${result.event_chain_head}`,
          `semantics: ${result.semantics.status}`,
          ...(result.semantics.status === "not_requested"
            ? ["limitation: Lifecycle replay requires the original audit bundle."]
            : []),
          ...suppliedProfileLines(trust),
          ...checkpointLines(checked),
          "timeline:",
          ...result.events.map((event) =>
            `${event.sequence} ${event.event_type} ${event.recorded_at}` +
            (event.to_state ? ` ${event.from_state}->${event.to_state}` : ""),
          ),
        ].join("\n") + "\n",
      );
    }
    return;
  }

  if (command === "recovery-preflight") {
    if (subcommand === "verify-many") {
      assertFlags(options, new Set(["json", "at", "require-qualified", "trusted-keys"]));
      const trust = loadTrust(options);
      const result = verifyRecoveryFiles(positional.slice(2), {
        trustedKeys: trust.recovery, requireCurrent: options.at !== undefined, now: options.at ?? null,
      });
      applyQualificationExpectation(result, options["require-qualified"]);
      process.stdout.write(`${JSON.stringify({ ...result, ...trust.profile }, null, 2)}\n`);
      if (!result.valid || result.review_required) process.exitCode = 1;
      return;
    }
    if (subcommand === "link") {
      requireNoExtra(positional, 4, "recovery-preflight link");
      assertFlags(options, new Set(["json", "at", "expect-digest", "expect-other-digest", "trusted-keys"]));
      if (!target || !positional[3]) throw usage("Recovery link requires a settlement and drill file.");
      const trust = loadTrust(options);
      const result = linkRecovery(readPinnedArtifact(target, options["expect-digest"]), readPinnedArtifact(positional[3], options["expect-other-digest"]), {
        ...settlementTrust(trust),
        trustedRecoveryKeys: trust.recovery, requireCurrent: options.at !== undefined, now: options.at ?? null,
      });
      process.stdout.write(`${JSON.stringify({ ...result, ...trust.profile }, null, 2)}\n`);
      if (!result.bindings_match) process.exitCode = 1;
      return;
    }
    if (subcommand === "compare") {
      requireNoExtra(positional, 4, "recovery-preflight compare");
      assertFlags(options, new Set(["json", "at", "expect-digest", "expect-other-digest", "trusted-keys"]));
      if (!target || !positional[3]) throw usage("Recovery comparison requires two files.");
      const trust = loadTrust(options);
      const result = compareRecovery(
        readComparisonInput(target, options["expect-digest"], "left"),
        readComparisonInput(positional[3], options["expect-other-digest"], "right"),
        { trustedKeys: trust.recovery, requireCurrent: options.at !== undefined, now: options.at ?? null },
      );
      process.stdout.write(`${JSON.stringify({ ...result, ...trust.profile }, null, 2)}\n`);
      return;
    }
    if (!["verify", "review"].includes(subcommand)) {
      throw usage("Missing or unknown recovery-preflight command. Expected verify, verify-many, review, compare, or link.");
    }
    if (!target) {
      throw usage(`Missing recovery-preflight file. Usage: crctl recovery-preflight ${subcommand} <file> [--json].`);
    }
    requireNoExtra(positional, 3, `recovery-preflight ${subcommand}`);
    assertFlags(options, new Set(subcommand === "review" ? ["json", "at", "expect-digest", "markdown", "out", "trusted-keys"] : ["json", "at", "expect-digest", "require-qualified", "trusted-keys"]));
    const trust = loadTrust(options);
    const bundle = readPinnedArtifact(target, options["expect-digest"]);
    if (subcommand === "review" && options.markdown) {
      printReport(recoveryMarkdown(bundle, {
        trustedKeys: trust.recovery, requireCurrent: options.at !== undefined, now: options.at ?? null,
        trustProfile: trust.profile.trust_profile,
        ...(trust.supplied ? { trustConfigDigest: trust.profile.trust_config_digest } : {}),
      }), options.out);
      return;
    }
    const result = (subcommand === "review" ? reviewRecovery : verifyRecoveryPreflight)(bundle, {
      trustedKeys: trust.recovery,
      requireCurrent: options.at !== undefined,
      now: options.at ?? null,
    });
    result.bundle_digest = digest(bundle);
    Object.assign(result, suppliedProfile(trust));
    applyQualificationExpectation(result, options["require-qualified"]);
    if (options.json || subcommand === "review") {
      printReport(serializeArtifact(result), options.out);
    } else {
      process.stdout.write(
        [
          "recovery_preflight_verification: pass",
          `qualification: ${result.qualification}`,
          `freshness: ${result.freshness_checked ? "current" : "not_checked"}`,
          `attestation: ${result.attestation_digest}`,
          `trusted_key: ${result.trusted_key_id}`,
          ...suppliedProfileLines(trust),
          ...(options["require-qualified"] ? [`qualification_expectation_met: ${result.qualification_expectation_met}`] : []),
        ].join("\n") + "\n",
      );
    }
    return;
  }

  if (command === "trust") {
    if (subcommand !== "demo") {
      throw usage("Missing or unknown trust command. Expected demo.");
    }
    requireNoExtra(positional, 2, "trust demo");
    assertFlags(options, new Set(["json", "out"]));
    printReport(serializeArtifact(demoTrustConfig()), options.out);
    return;
  }

  if (command === "connector") {
    if (subcommand !== "check") {
      throw usage("Missing or unknown connector command. Expected check.");
    }
    if (!target) throw usage("connector check needs a module file.");
    requireNoExtra(positional, 3, "connector check");
    assertFlags(options, new Set(["json"]));
    await runConnectorCheck(target, options);
    return;
  }

  throw usage(
    command
      ? `Unknown command '${command}'.`
      : "Missing command.",
  );
}

main().catch((error) => {
  const output =
    error instanceof RailError
      ? error.toJSON()
      : {
          code: "INTERNAL_ERROR",
          message: error.message,
        };
  process.stderr.write(`${JSON.stringify(output)}\n`);
  process.exitCode = 1;
});
