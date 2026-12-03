import { assertArtifactDigest, readArtifactFile, serializeArtifact } from "./artifact-files.js";
import { digest } from "./canonical.js";
import { appendCase, prepareCaseRecord, writeCaseArtifact } from "./case-journal.js";
import { caseQueue, insist, readyToClose } from "./closeout-case.js";

// Bundle identity alone cannot show withdrawals of repeated submissions.
function countedInventory(before, after) {
  const rows = new Map();
  for (const [side, observations] of [["before", before], ["after", after]]) {
    for (const { valid, action_digest, bundle_digest } of observations) {
      if (!valid) continue;
      const key = action_digest + ":" + bundle_digest;
      if (!rows.has(key)) rows.set(key, { action_digest, bundle_digest, before: 0, after: 0 });
      rows.get(key)[side]++;
    }
  }
  return [...rows.keys()].sort().map(key => rows.get(key));
}

function scanImpact(state, revision, observations) {
  return {
    scan_revision: revision,
    current_scan: !state.needs_scan,
    snapshot_digest: state.snapshot_digest,
    input_count: observations.length,
    invalid_inputs: observations.flatMap((row, index) => row.valid ? [] : [{ index, code: row.code }]),
    ready_to_close: readyToClose(state),
    issues: [...state.issues.keys()].sort().map(id => state.issues.get(id)),
  };
}

function preview(journal, actor, data) {
  const { state, events } = journal;
  const invalid = data.observations.findIndex(row => !row.valid);
  insist(data.observations.length && invalid < 0,
    invalid < 0 ? "Supply at least one verified original for a reviewed scan." :
      "Unverified original at index " + invalid + ": " + data.observations[invalid].code, "SCAN_REVIEW_INPUT_INVALID");
  const priorScan = events.findLast(({ event }) => event.type === "scan")?.event;
  const before = priorScan?.data.observations ?? [];
  const projected = structuredClone(state);
  // Run the native transition and its revision/export limits without publishing.
  prepareCaseRecord({ state: projected, events }, state.head, "scan", actor, data);
  return {
    format: "rail-case-scan-plan/v1", case_id: state.case_id, base_head: state.head, actor,
    base_revision: state.revision, manifest_digest: state.manifest_digest, trust: state.trust,
    inventory: countedInventory(before, data.observations),
    before: scanImpact(state, priorScan?.revision ?? null, before),
    after: scanImpact(projected, projected.revision, data.observations),
    issue_delta: projected.delta,
  };
}

export function reviewedScan(command, dir, journal, actor, data, options, planFile) {
  const plan = preview(journal, actor, data);
  const plan_digest = digest(plan);
  if (command === "preview-scan") {
    // A preview returned on stdout must be retainable and readable by the ordinary bounded loader.
    if (options.out) writeCaseArtifact(options.out, plan);
    else serializeArtifact(plan);
    return { plan, plan_digest };
  }
  const retainedPin = assertArtifactDigest(readArtifactFile(planFile), options["expect-other-digest"]);
  insist(retainedPin === plan_digest, "The proposed scan differs from the reviewed plan.", "SCAN_REVIEW_MISMATCH");
  // Append the verified observations used above. Paths are never opened again between review and append.
  const actual = appendCase(dir, journal, options["expect-digest"], "scan", actor, data);
  return { ...caseQueue(actual), plan_digest };
}
