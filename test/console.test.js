// The console page in docs: its recorded runs are current, its in-browser
// verifier agrees with the real one, and it loads nothing from elsewhere.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { webcrypto } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { deepClone } from "../src/canonical.js";
import { repoPath } from "../src/rail-test-helpers.js";
import { demoConnectorTrustedKeys, demoTrustedKeys } from "../src/signing.js";
import { verifyBundle } from "../src/verify.js";

const read = (...path) => readFileSync(repoPath("docs", ...path), "utf8");

function loadPage() {
  const window = {};
  const context = vm.createContext({ window, crypto: webcrypto, TextEncoder, atob, btoa, Uint8Array });
  for (const file of ["data.js", "verify.js"]) vm.runInContext(read("console", file), context);
  return { data: deepClone(JSON.parse(JSON.stringify(window.RAIL_DATA))), verifier: window.RailVerify };
}

const { data, verifier } = loadPage();
const recorded = data.runs.filter((run) => run.bundle);

test("the recorded runs match what the engine does now", () => {
  const result = spawnSync(process.execPath, [repoPath("scripts", "build-console-data.js"), "--check"], {
    encoding: "utf8",
    timeout: 20_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(data.runs.map((run) => [run.id, run.outcome]), [
    ["duplicate", "compensated"],
    ["none", "settled"],
    ["lost", "settled"],
    ["never-sent", null],
    ["stale", "disputed"],
    ["remedy-failure", "disputed"],
    ["irreversible", null],
  ]);
});

test("every recorded event has an explanation and a step", () => {
  const app = read("console", "app.js");
  for (const run of data.runs) {
    const events = run.bundle?.events ?? run.events;
    assert.equal(run.steps.length, events.length + (run.refusal ? 1 : 0), run.id);
    for (const { event_type: type, payload } of events) {
      const key = type === "STATE_TRANSITION" ? payload.reason_code : type;
      assert.ok(app.includes(`${key}: ["`), `${run.id} has no text for ${key}`);
    }
  }
});

test("the page verifier accepts what verifyBundle accepts", async () => {
  assert.equal(recorded.length, 5);
  for (const { id, bundle } of recorded) {
    const { valid, checks } = await verifier.verifyIntegrity(bundle, data.keys);
    assert.equal(valid, true, `${id}: ${JSON.stringify(checks)}`);
    assert.equal(verifyBundle(bundle, {
      trustedKeys: demoTrustedKeys(),
      trustedConnectorKeys: demoConnectorTrustedKeys(),
      requireSemantics: true,
    }).valid, true);
  }
});

test("the page verifier catches a change to every signed part", async () => {
  const failing = async (change, keys = data.keys) => {
    const bundle = deepClone(recorded[0].bundle);
    change(bundle);
    const { valid, checks } = await verifier.verifyIntegrity(bundle, keys);
    assert.equal(valid, false, change.toString());
    // Array.from brings the list out of the vm realm for deepEqual.
    return Array.from(checks).filter((check) => check.problem).map((check) => check.id);
  };
  assert.deepEqual(await failing((bundle) => { bundle.settlement_receipt.outcome = "settled"; }), ["receipt", "bindings"]);
  assert.deepEqual(await failing((bundle) => { bundle.action.proposal.parameters.body = "x"; }), ["bindings"]);
  assert.deepEqual(await failing((bundle) => { bundle.events.splice(4, 1); }), ["events"]);
  assert.deepEqual(await failing((bundle) => { bundle.events.pop(); }), ["bindings"]);
  assert.deepEqual(await failing((bundle) => { bundle.events[3].event_hash = "A".repeat(43); }), ["events"]);
  assert.deepEqual(await failing((bundle) => { bundle.outcome_evidence[0].facts.comment_count = 1; }), ["artifacts", "bindings"]);
  assert.deepEqual(await failing((bundle) => { bundle.outcome_evidence.pop(); }), ["bindings"]);
  assert.deepEqual(
    await failing((bundle) => { bundle.recourse_reservation.connector_commitment.max_quantity = 9; }),
    ["artifacts", "bindings"],
  );
  assert.deepEqual(await failing((bundle) => { bundle.approved_by = "CFO"; }), ["bindings"]);
  assert.deepEqual(await failing((bundle) => { delete bundle.action_permit; }), ["artifacts", "bindings"]);
  // A valid signature from a key in the wrong role is not enough.
  const swapped = Object.fromEntries(Object.entries(data.keys).map(([kid, key]) => [kid, { ...key, role: "rail" }]));
  assert.deepEqual(await failing(() => {}, swapped), ["artifacts"]);
  await assert.rejects(verifier.verifyIntegrity({}, data.keys));
});

test("the page verifier refuses every edit that verifyBundle refuses", async () => {
  const refused = (bundle, requireSemantics) => {
    try {
      return verifyBundle(bundle, {
        trustedKeys: demoTrustedKeys(),
        trustedConnectorKeys: demoConnectorTrustedKeys(),
        requireSemantics,
      }).valid !== true;
    } catch {
      return true;
    }
  };
  // Every place in the bundle, except the key hint that neither one trusts.
  const places = (value, path = []) => (value !== null && typeof value === "object"
    ? [path, ...Object.keys(value).flatMap((key) => (path.length === 0 && key === "trust_hint" ? [] : places(value[key], [...path, key])))]
    : [path]);
  const edits = {
    change: (parent, key) => { parent[key] = typeof parent[key] === "string" ? `${parent[key]}x` : typeof parent[key] === "number" ? parent[key] + 1 : !parent[key]; },
    remove: (parent, key) => { if (Array.isArray(parent)) parent.splice(key, 1); else delete parent[key]; },
    add: (parent, key) => {
      if (parent[key] === null || typeof parent[key] !== "object" || Array.isArray(parent[key])) return false;
      parent[key].note = "added";
      return true;
    },
    // The last character of an Ed25519 signature has four unused bits.
    respell: (parent, key) => {
      if (key !== "value" || !parent.algorithm) return false;
      parent[key] = parent[key].slice(0, -1) + String.fromCharCode(parent[key].charCodeAt(85) + 1);
      return true;
    },
  };
  const audit = recorded[0].bundle;
  const receipt = deepClone(audit);
  receipt.profile = "receipt";
  receipt.outcome_evidence = [];
  delete receipt.action.proposal;
  delete receipt.simulation_result;
  for (const original of [audit, receipt]) {
    const semantics = original === audit;
    assert.equal(refused(original, semantics), false);
    assert.equal((await verifier.verifyIntegrity(original, data.keys)).valid, true);
    const missed = [];
    const last = original.events.length - 1;
    for (const path of places(original).slice(1)) {
      // The events are alike, so edit the inside of the first two and the last.
      if (path[0] === "events" && path.length > 2 && ![0, 1, last].includes(Number(path[1]))) continue;
      for (const [name, edit] of Object.entries(edits)) {
        const bundle = deepClone(original);
        if (edit(path.slice(0, -1).reduce((value, key) => value[key], bundle), path.at(-1)) === false) continue;
        const { valid } = await verifier.verifyIntegrity(bundle, data.keys).catch(() => ({ valid: false }));
        if (valid && refused(bundle, semantics)) missed.push(`${name} ${path.join(".")}`);
      }
    }
    assert.deepEqual(missed, []);
  }
});

test("the pages in docs load only local files, and their local links resolve", () => {
  for (const page of ["index.html", "architecture-atlas.html"]) {
    const html = read(page);
    for (const [, target] of html.matchAll(/<(?:script|link|img)[^>]*?(?:src|href)="([^"]+)"/g)) {
      assert.doesNotMatch(target, /^(?:https?:)?\/\//, `${page} loads ${target}`);
    }
    for (const [, target] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
      const source = /^https:\/\/github\.com\/EauDoon\/consequence-rail\/blob\/main\/(.+)$/.exec(target);
      if (source) assert.ok(existsSync(repoPath(source[1].split("#")[0])), `${page} links to a missing ${source[1]}`);
      else if (!/^[a-z]+:/.test(target)) {
        // Only docs is served, so a link may not climb out of it.
        assert.ok(!target.startsWith(".."), `${page} links outside docs: ${target}`);
        assert.ok(existsSync(repoPath("docs", target)), `${page} links to a missing ${target}`);
      }
    }
    assert.doesNotMatch(html, /[\u2013\u2014]/);
  }
});
