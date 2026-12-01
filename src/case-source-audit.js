import { readArtifactFile } from "./artifact-files.js";
import { digest } from "./canonical.js";
import { MAX_BATCH_FILES } from "./batch.js";
import { pinnedArchive } from "./case-journal.js";
import { applyRecord, freshState, insist, readyToClose, receiptMemory, verifyObservations } from "./closeout-case.js";

import { reconcileObservations } from "./reconciliation.js";

export const MAX_AUDIT_ORIGINALS = 3 * MAX_BATCH_FILES;
const binding = row => row.action_digest + "/" + row.receipt_digest;
const registration = journal => journal.events[0].event.data;

export function readPredecessors(current, paths) {
  const predecessors = [];
  for (const path of paths) {
    const child = registration(predecessors.at(-1) ?? current);
    insist(child.predecessor_head, "The supplied chain extends beyond the first case.", "CASE_LINEAGE_MISMATCH");
    const prior = pinnedArchive(readArtifactFile(path), child.predecessor_head);
    insist(child.case_id === prior.state.case_id && digest(child.manifest) === prior.state.manifest_digest &&
      digest(child.trust) === digest(prior.state.trust) &&
      digest(child.prior_receipts) === digest(receiptMemory(prior.state)),
    "The predecessor registration or receipt commitments differ.", "CASE_LINEAGE_MISMATCH");
    predecessors.push(prior);
  }
  return predecessors;
}

function verifiedFiles(paths, trust) {
  insist(paths.length <= MAX_AUDIT_ORIGINALS, "Supply at most 192 local originals.");
  const rows = [];
  for (let start = 0; start < paths.length; start += MAX_BATCH_FILES) {
    rows.push(...verifyObservations(paths.slice(start, start + MAX_BATCH_FILES), trust));
  }
  return rows;
}

function bundleCounts(rows) {
  const counts = new Map();
  for (const row of rows) {
    const key = row.bundle_digest;
    const item = counts.get(key) ?? { action_digest: row.action_digest, bundle_digest: key, count: 0 };
    item.count++;
    counts.set(key, item);
  }
  return [...counts.values()].sort((a, b) => a.bundle_digest.localeCompare(b.bundle_digest, "en"));
}

function selectScan(journal, revision) {
  const scans = journal.events.map(row => row.event).filter(event => event.type === "scan");
  if (revision === undefined) return { selected: scans.at(-1), scans };
  insist(typeof revision === "string" && /^[1-9][0-9]{0,2}$/.test(revision),
    "Supply a positive scan revision.", "CASE_SCAN_INVALID");
  const selected = scans.find(event => event.revision === Number(revision));
  insist(selected, "The requested revision does not record a scan.", "CASE_SCAN_INVALID");
  return { selected, scans };
}

/** Collect the exact bundles at the first recorded observation of each needed receipt.
 * A predecessor pin only reveals earlier receipt digests until its archive is supplied. */
function rememberOrigins(events, origin, needed) {
  for (const { event } of events) {
    if (event.type !== "scan") continue;
    const first = new Map();
    for (const row of event.data.observations) {
      if (!row.valid) continue;
      const key = binding(row);
      if (!needed.has(key) || origin.has(key)) continue;
      if (!first.has(key)) first.set(key, new Set());
      first.get(key).add(row.bundle_digest);
    }
    for (const [key, bundles] of first) origin.set(key, bundles);
  }
}

function commitments(inventory) {
  return inventory.flatMap(({ action_digest, receipt_digests }) =>
    receipt_digests.map(receipt_digest => ({ action_digest, receipt_digest })));
}

function sourceCoverage(journal, predecessors, selected, available, consumed) {
  const genesis = registration(journal);
  const inherited = commitments(genesis.prior_receipts ?? []);
  const inheritedKeys = new Set(inherited.map(binding));
  const origin = new Map();
  // If the oldest supplied series is itself a successor, its inherited commitments
  // cannot be attributed to a particular original in the missing ancestor.
  const oldest = predecessors.at(-1) ?? journal;
  for (const row of commitments(registration(oldest).prior_receipts ?? [])) origin.set(binding(row), null);
  for (const prior of [...predecessors].reverse()) rememberOrigins(prior.events, origin, inheritedKeys);

  const state = freshState(), before = [];
  for (const record of journal.events) {
    if (selected && record.event.revision > selected.revision) break;
    applyRecord(state, record);
    if (!selected || record.event.revision < selected.revision) before.push(record);
  }
  const memory = commitments(receiptMemory(state));
  const local = new Map();
  rememberOrigins(before, local, new Set(memory.map(binding)));
  const historical = memory.filter(row => !inheritedKeys.has(binding(row)) && local.has(binding(row)));
  function inspect(row, originals) {
    const key = binding(row);
    const matches = available.filter(item => item.row.valid && binding(item.row) === key);
    // Prefer an already counted current-scan original. A distinct extra file can
    // cover one historical source; repeating that extra remains visible as surplus.
    const candidates = matches.filter(item => originals?.has(item.row.bundle_digest));
    const match = candidates.find(item => consumed.has(item.index)) ?? candidates[0];
    if (match) consumed.add(match.index);
    return { ...row, receipt_verified: matches.length > 0, verified: Boolean(match),
      original_source_known: Boolean(originals?.size), verified_original_digest: match?.row.bundle_digest ?? null,
      original_bundle_digests: [...(originals ?? [])].sort() };
  }
  return {
    inherited_receipts: inherited.map(row => inspect(row, origin.get(binding(row)))),
    historical_receipts: historical.map(row => inspect(row, local.get(binding(row)))),
  };
}

/** Read-only attestation comparison. Paths and raw operator evidence stay outside the report. */
export function auditCaseSources(...args) {
  return inspectCaseSources(...args).report;
}

export function inspectCaseSources(archiveFile, paths, expected, revision, predecessorPaths, trustProfile, trust) {
  const journal = readRegisteredArchive(archiveFile, expected, trustProfile);
  return inspectRegisteredSources(journal, paths, revision, predecessorPaths, trust);
}

export function readRegisteredArchive(file, expected, profile) {
  const journal = pinnedArchive(readArtifactFile(file), expected);
  insist(digest(profile) === digest(journal.state.trust), "Supply the original case verification profile and keys.",
    "CASE_TRUST_MISMATCH");
  return journal;
}

export function inspectRegisteredSources(journal, paths, revision, predecessorPaths, trust) {
  return inspectVerifiedJournal(journal, paths, revision, readPredecessors(journal, predecessorPaths), trust);
}

/** Internal replay of a journal already checked against its archive pin. */
export function inspectVerifiedJournal(journal, paths, revision, predecessors, trust) {
  const { selected, scans } = selectScan(journal, revision);
  const required = selected?.data.observations ?? [];
  const available = verifiedFiles(paths, trust).map((row, index) => ({ row, index }));
  const consumed = new Set(), absent = [], mismatches = [], unverified = [];
  for (const [index, record] of required.entries()) {
    if (!record.valid) {
      unverified.push({ index, code: record.code });
      continue;
    }
    const candidates = available.filter(item => !consumed.has(item.index) &&
      item.row.valid && item.row.bundle_digest === record.bundle_digest);
    const matched = candidates.find(item => digest(item.row) === digest(record));
    if (matched) consumed.add(matched.index);
    else if (candidates.length) {
      mismatches.push({ index, bundle_digest: record.bundle_digest });
      consumed.add(candidates[0].index);
    } else absent.push(record);
  }
  const coverage = sourceCoverage(journal, predecessors, selected, available, consumed);
  const extra = available.filter(item => item.row.valid && !consumed.has(item.index)).map(item => item.row);
  const invalid = available.filter(item => !item.row.valid).map(({ row, index }) => ({ index, code: row.code }));
  const missing = bundleCounts(absent), unexpected = bundleCounts(extra);
  const substitutions = [];
  for (const action of new Set(missing.map(row => row.action_digest))) {
    const alternatives = unexpected.filter(row => row.action_digest === action);
    if (alternatives.length) substitutions.push({ action_digest: action,
      missing_bundle_digests: missing.filter(row => row.action_digest === action).map(row => row.bundle_digest),
      supplied_bundle_digests: alternatives.map(row => row.bundle_digest) });
  }
  const current = Boolean(selected && selected.revision === scans.at(-1).revision && !journal.state.needs_scan);
  const scanMatched = required.some(row => row.valid) && !unverified.length && !missing.length &&
    !mismatches.length && !invalid.length && !unexpected.length;
  const scopeVerified = scanMatched && current && [...coverage.inherited_receipts, ...coverage.historical_receipts]
    .every(row => row.verified);
  const report = { format: "rail-operator-source-audit/v1", case_id: journal.state.case_id, head: journal.state.head,
    phase: journal.state.phase, trust: journal.state.trust, archive_chain_verified: true,
    selected_scan_reconciled: selected ? reconcileObservations(journal.state.manifest, required).reconciled : null,
    recorded_case: { ready_to_close: readyToClose(journal.state), scan_required: journal.state.needs_scan,
      mandatory_defects: [...journal.state.issues.values()].filter(row => row.blocking).length,
      attention_awaiting_approval: [...journal.state.issues.values()].filter(row => !row.blocking && row.status !== "approved").length },
    scanned_revision: selected?.revision ?? null, latest_scan_revision: scans.at(-1)?.revision ?? null,
    current_scan: current, scan_evidence_matched: scanMatched, verified_current_scope: scopeVerified,
    recorded_inputs: required.length, supplied_inputs: available.length, missing, unexpected, substitutions,
    observation_mismatches: mismatches, invalid_originals: invalid, unverified_archived_inputs: unverified,
    other_scans_with_unverified_inputs: scans.filter(event => event !== selected &&
      event.data.observations.some(row => !row.valid)).map(event => event.revision),
    predecessor_archives_verified: predecessors.length,
    next_predecessor_head: registration(predecessors.at(-1) ?? journal).predecessor_head ?? null, ...coverage,
    limits: ["The external head pins the unsigned journal contents. It does not authenticate local operator identities.",
      "This verifies the selected scan and retained receipt commitments only. Earlier inventories and operator supporting documents are outside this result.",
      "Receipt profiles receive integrity checks. Audit profiles also receive lifecycle semantic replay.",
      "Substitution candidates share an action with a missing original. This does not establish intent or decide a settlement."] };
  return { report, state: journal.state, observations: required, journal };
}
