import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runRefundDemo } from "../src/demo.js";
import { receiptBundle } from "../src/review.js";
import { demoTrustedKeys, demoConnectorTrustedKeys } from "../src/signing.js";
import { digest } from "../src/canonical.js";
import { reconcileSettlementFiles } from "../src/reconciliation.js";
const trust = { trustedKeys: demoTrustedKeys(), trustedConnectorKeys: demoConnectorTrustedKeys() };
test("independent manifest closes only for matching verified evidence; path-free handoff and CLI", async t => {
  const dir = mkdtempSync(join(tmpdir(),"closeout-")); t.after(() => rmSync(dir,{recursive:true,force:true}));
  const save = (name,data) => { const file=join(dir,name); writeFileSync(file,JSON.stringify(data)); return file; };
  const bundle = (await runRefundDemo()).bundle;
  const audit=save("audit",bundle), receipt=save("receipt",receiptBundle(bundle,trust));
  const other=save("other",(await runRefundDemo({fault:"duplicate"})).bundle), invalid=save("invalid",{});
  const row={action_digest:bundle.action.action_digest, allowed_outcomes:["settled"],minimum_profile:"audit",require_enforced:true};
  const manifest = (...actions) => ({format:"rail-closeout/v1", actions});
  const check=(r,files)=>reconcileSettlementFiles(manifest(r),files,trust);
  const good = check({...row,receipt_digest:digest(bundle.settlement_receipt)},[audit,receipt,audit]);
  assert.equal(good.reconciled,true); assert.equal(good.actions[0].has_complementary_profiles,true);
  assert.equal(good.actions[0].repeated_artifacts,1);
  assert.deepEqual(check(row,[receipt]).actions[0].reasons,["audit_required"]);
  assert.equal(check({...row,minimum_profile:"receipt"},[receipt]).reconciled,true);
  assert.deepEqual(check(row,[audit,other]).actions[0].reasons,["conflicting_receipts"]);
  assert.deepEqual(check(row,[other]).actions[0].reasons,["unexpected_outcome"]);
  assert.equal(check({...row,allowed_outcomes:["compensated"]},[other]).reconciled,true);
  assert.deepEqual(check({...row,receipt_digest:digest("different")},[audit]).actions[0].reasons,["receipt_pin_mismatch"]);
  const absent=check({...row,action_digest:digest("other")},[audit,invalid]);
  assert.deepEqual(absent.actions[0].reasons,["missing_action"]); assert.deepEqual(absent.unexpected_actions,[row.action_digest]);
  assert.equal(absent.invalid_inputs[0].index,1); assert.ok(!JSON.stringify(absent).includes(dir));
  for(const m of [null,{},manifest(),manifest(row,row),manifest({...row,foo:true}),manifest({...row,allowed_outcomes:[]}),
    manifest({...row,receipt_digest:"x"}),manifest({...row,minimum_profile:"none"}),manifest({...row,require_enforced:0})]) {
    assert.throws(()=>reconcileSettlementFiles(m,[audit],trust),{code:"MANIFEST_INVALID"});
  }
  const f=save("manifest",manifest(row));
  const run=(...paths)=>spawnSync(process.execPath,["cmd/crctl.js","bundle","reconcile",f,...paths],{encoding:"utf8"});
  assert.equal(run(audit).status,0); assert.equal(run(receipt).status,1);
  assert.equal(JSON.parse(run(audit).stdout).trust_profile,"public_demo_keys_only");
});
