# Close an offline reconciliation case

Use a case when a team needs to decide whether the expected settlement artifacts are accounted for and retain the reasons for that decision. The case reads local files and records metadata. Technical settlement still comes from the original signed bundles.

## Register and intake

Keep a copy of the expected `rail-closeout/v1` manifest independently of the files being reviewed. Start a case in a dedicated directory and retain its returned `head`. The examples use `HEAD` for the exact digest returned by the preceding successful operation and `ISSUE` for an exception ID from the queue.

```sh
node cmd/crctl.js case open april-close april expectations.json coordinator --trusted-keys keys.json
node cmd/crctl.js case scan april-close analyst refund.json ticket.json --trusted-keys keys.json --expect-digest HEAD
node cmd/crctl.js case queue april-close
```

Registration captures the entire manifest and the normalized digest and profile of the verification keys. Each scan must use the registered trust policy. Omitting the keys at registration selects the built-in public demo profile. A scan verifies up to 64 files using the existing receipt and audit verifiers. An empty scan lists missing expected actions. The queue includes the latest one-scan reconciliation, the change since the preceding inventory and any previously observed competing receipts. A successful scan records its findings even when they prevent closure. Inspect `ready_to_close` for that decision.

## Investigate and decide

The queue lists mandatory defects first. Missing actions, unexpected actions, invalid files, missing audit data, incorrect assurance, disallowed outcomes, pin mismatches and competing receipts prevent closeout. Correct the source or collection and rescan. Each scan replaces the input list. Once the case has observed two verified receipts for one expected action, it retains the conflicting commitments across future scans and successors. An operator cannot select a winner within this case. Upstream replacement of expectations calls for an independently registered case. Keep the original for review.

Recorded attention, such as compensation or ambiguous execution history, also requires a decision. Give the exception to a named owner. The owner supplies a local JSON document as supporting evidence and a concise rationale. The case stores the verified bundle-set fingerprint and the canonical digest of the supporting document. Keep the original document separately for future inspection.

```sh
node cmd/crctl.js case assign april-close coordinator ISSUE analyst --expect-digest HEAD
node cmd/crctl.js case propose april-close analyst ISSUE ticket-review.json "Matched compensation to the independently recorded ticket" --expect-digest HEAD
node cmd/crctl.js case decide april-close reviewer ISSUE approve "Reviewed the original ticket and expected amount" --expect-digest HEAD
node cmd/crctl.js case close april-close lead "All expected records accounted for" --expect-digest HEAD
```

A reviewer can use `reject` to send the disposition back to its owner. Reassignment clears any existing proposal or decision. A different set of verified bundle digests for the affected action invalidates a prior disposition, even if its reason stays the same. Reordering or repeating the same artifacts preserves review. A reviewer must enter a different label from the proposer, including under case folding. Labels are unsigned local entries. A trusted workstation and independent identity records are required to attribute them to different people.

Closure requires a current scan, a match to every manifest expectation, a clean mandatory-defect queue and approval of every attention exception. The resulting record binds the manifest, observation snapshot and reviewed dispositions. `case reopen DIR ACTOR "reason" --expect-digest HEAD` records why another review is needed and requires a fresh scan before reclosure.

## Handoff and recovery

```sh
node cmd/crctl.js case status april-close --expect-digest HEAD
node cmd/crctl.js case history april-close --expect-digest HEAD
node cmd/crctl.js case export april-close --out handoff.json --expect-digest HEAD
node cmd/crctl.js case restore april-review-copy handoff.json --expect-digest HEAD
```

Every read replays the hash chain and decision rules. Record heads outside the case directory. Give the recipient its expected head through a trusted independent channel. An archive and a head copied from that same untrusted archive do not establish authorship or freshness. The archive contains labels, rationales, evidence digests, expectations and verification results. Keep sensitive information out of operator-written rationales. Input paths, raw settlement artifacts and supporting documents are omitted. Restore verifies a whole archive and its external head before publishing the checkpoint. Recipients with original files can rerun the scan after reopening.

Concurrent writes to the same head contend for a single immutable revision. If a write loses or its result is uncertain, read `case history` before retrying with a current head. The on-disk journal requires a local filesystem supporting hard links. Published records are atomically visible across process restarts. Power-loss durability depends on the filesystem and backups. Restore into a new or empty dedicated directory.

A series accepts at most 512 revisions and must remain exportable within 1 MiB. Status shows remaining revisions. When approaching either limit, export the old series and run `case continue NEWDIR OLDDIR ACTOR --expect-digest HEAD`. The successor records the prior head, carries forward the exact manifest, trust policy and observed receipt commitments, and requires a new inventory and new reviews. Keep the predecessor archive alongside it.

## Migration from 0.4.0

Existing `bundle reconcile` commands and `rail-closeout/v1` manifests continue to work. Open a case from the existing manifest and scan the original bundles to start the persistent workflow. One-shot reports alone lack the signed inputs needed for re-verification. The new `rail-operator-case/v2` archive is a local review record with its own format. The settlement wire formats, signed artifacts and trusted-keys documents keep their existing versions.
