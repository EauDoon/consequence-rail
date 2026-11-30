/** Read-only expected-vs-observed settlement closeout. No receipt is chosen on conflict. */
import { deepClone, digest } from "./canonical.js";
import { RailError } from "./errors.js";
import { verifyArtifactFiles, MAX_BATCH_FILES } from "./batch.js";

const outcomes = ["settled", "compensated", "disputed"];
export function isDigest(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value) &&
    Buffer.from(value, "base64url").toString("base64url") === value;
}
export function expectedActions(input) {
  const source = deepClone(input);
  const invalid = () => new RailError("MANIFEST_INVALID", "Expected a v1 manifest with 1 to 64 unique, bounded action expectations.");
  if (!source || source.format !== "rail-closeout/v1" || Object.keys(source).length !== 2 ||
      !Array.isArray(source.actions) || !source.actions.length || source.actions.length > MAX_BATCH_FILES) throw invalid();
  const seen = new Set();
  for (const action of source.actions) {
    if (!action || typeof action !== "object" || !isDigest(action.action_digest) || seen.has(action.action_digest) ||
        Object.keys(action).some(k => !["action_digest","allowed_outcomes","minimum_profile","receipt_digest","require_enforced"].includes(k)) ||
        !Array.isArray(action.allowed_outcomes) || !action.allowed_outcomes.length || action.allowed_outcomes.length > 3 ||
        new Set(action.allowed_outcomes).size !== action.allowed_outcomes.length || action.allowed_outcomes.some(o => !outcomes.includes(o)) ||
        !["receipt","audit"].includes(action.minimum_profile) || typeof action.require_enforced !== "boolean" ||
        (Object.hasOwn(action, "receipt_digest") && !isDigest(action.receipt_digest))) throw invalid();
    seen.add(action.action_digest);
  }
  return source;
}

const distinct = values => [...new Set(values)].sort();

/** Verify every artifact against caller trust; disclose indexes rather than local file names. */
export function reconcileSettlementFiles(manifest, paths, options = {}) {
  const expected = expectedActions(manifest);
  const batch = verifyArtifactFiles(paths, { trustedKeys: options.trustedKeys,
    trustedConnectorKeys: options.trustedConnectorKeys, allowReceiptProfile: true });
  return reconcileObservations(expected, batch.results);
}

/** Compare expected actions with already verified rows. Used by the local case journal during replay. */
export function reconcileObservations(expected, results) {
  const byAction = new Map(), invalid_inputs = [];
  for (const [index, row] of results.entries()) {
    if (!row.valid) { invalid_inputs.push({ index, code: row.code }); continue; }
    if (!byAction.has(row.action_digest)) byAction.set(row.action_digest, []);
    byAction.get(row.action_digest).push(row);
  }
  const actions = expected.actions.map(target => {
    const rows = byAction.get(target.action_digest) ?? [];
    const receipts = distinct(rows.map(row => row.receipt_digest));
    const profiles = distinct(rows.map(row => row.profile));
    const reasons = [];
    if (!rows.length) reasons.push("missing_action");
    // Only compare expectations to one unambiguous signed receipt.
    else if (receipts.length !== 1) reasons.push("conflicting_receipts");
    else {
      if (!target.allowed_outcomes.includes(rows[0].outcome)) reasons.push("unexpected_outcome");
      if (target.minimum_profile === "audit" && !profiles.includes("audit")) reasons.push("audit_required");
      if (target.require_enforced && rows[0].assurance_mode !== "enforced") reasons.push("enforcement_required");
      if (target.receipt_digest && receipts[0] !== target.receipt_digest) reasons.push("receipt_pin_mismatch");
    }
    return { action_digest: target.action_digest, matched: reasons.length === 0, reasons, profiles,
      verified_outcomes: distinct(rows.map(row => row.outcome)), receipt_digests: receipts,
      repeated_artifacts: rows.length - distinct(rows.map(row => row.bundle_digest)).length,
      has_complementary_profiles: receipts.length === 1 && profiles.length > 1,
      attention_reasons: distinct(rows.flatMap(row => row.attention_reasons)) };
  });
  const expectedIds = new Set(actions.map(row => row.action_digest));
  const unexpected_actions = distinct([...byAction.keys()].filter(key => !expectedIds.has(key)));
  return { format: "rail-closeout-report/v1", manifest_digest: digest(expected),
    reconciled: actions.every(row => row.matched) && !invalid_inputs.length && !unexpected_actions.length,
    actions, unexpected_actions, invalid_inputs, verified_input_count: results.filter(row => row.valid).length,
    scope: "Checks only the supplied expectations and artifacts. No settlement authority, remedy execution, or completeness beyond the manifest." };
}
