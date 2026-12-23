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

## Review a replacement scan before recording it

A scan replaces the entire input list. A desk can go from three submissions of the same refund bundle to one and still have a reconciled case with an empty exception queue. Use `preview-scan` to see that change before the journal advances. Supply the independently retained open case head, the intended operator label and the complete proposed list of one to 64 originals. Use the registered trust policy on both commands. Choose a new plan file outside all case directories.

```sh
node cmd/crctl.js case preview-scan april-close analyst refund.json \
  --expect-digest HEAD --out proposed-scan.json
```

Each `inventory` row names an action digest and a bundle digest and gives their recorded `before` and proposed `after` quantities. A row with counts 3 and 1 means the replacement scan will record two fewer submissions. Review `before.issues`, `after.issues` and `issue_delta` for assignments or decisions the scan will keep, clear or invalidate. `before.current_scan` distinguishes the last recorded inventory from a current scan after reopening. An earlier unreadable or unverifiable input appears by index and verification error in `before.invalid_inputs`. Such a row has no verified bundle digest. `after.ready_to_close` shows the projected result of the ordinary closeout rules.

Retain the printed `plan_digest` independently. After reviewing the plan, pass the same complete list in the same order. Paths can move if their verified contents are equivalent. The CLI reads the originals again, recomputes the prospective impact and checks the retained plan and its pin before appending one ordinary scan revision.

```sh
node cmd/crctl.js case apply-scan april-close analyst proposed-scan.json refund.json \
  --expect-digest HEAD --expect-other-digest PLAN_DIGEST
```

A changed head, changed actor, altered plan or different observation sequence requires a fresh preview. A closed case must be explicitly reopened. Empty and unverifiable submissions cannot produce a reviewed plan. Ordinary `case scan` remains available to record intake failures. Two confirmations against the same head can publish at most one revision. After an interrupted response, read the current case history and locate the independently retained base head. Compare the next event’s previous head, operator label and recorded observations with the plan before retrying.

Keep the plan and its independent digest with the returned head if the review step matters to the receiving desk. An exported journal records the native scan event and can be restored using the existing archive format. The plan gives counts of recorded submissions. Physical copies, operator identity and permission to remove evidence require independent records.

## Pick up a queue after a shift

```sh
node cmd/crctl.js case queue april-close --since-revision 3 --next-for analyst --expect-digest HEAD
```

Use either option alone or both. `queue_changes` compares issue states at the specified local revision and the current head. It shows opened and cleared issues and the fields that changed on each continuing issue, including assignments and decisions between scans. Check `from_head` against the prior handoff. For intermediate changes that cancel out, read `case history`. The existing `delta` still describes just the latest scan.

`next_steps` lists corrections for the named owner, proposals to submit or revise, and pending proposals from other labels to review. It omits unassigned work, completed issues and stale queues awaiting a scan. Read the full `issues` list for overall status. A label is a planning aid only. This view performs no assignment or decision.

For a handoff, run `node cmd/crctl.js case queue april-close --unassigned --expect-digest HEAD`. Read `assignment_queue` for open items without an owner, with blockers first. Each row includes the issue ID for `case assign`. Closed cases and cases awaiting a scan have an empty assignment queue. Combine this option with `--next-for` to see personal tasks separately, or with `--since-revision` to inspect changes. Reading the queue leaves the case unchanged.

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

## Independently verify archived scan evidence

A recipient who has the archive, its independently retained head, the original local files and the original trust policy can check the evidence without restoring or changing a case.

```sh
node cmd/crctl.js case audit handoff.json refund.json ticket.json --expect-digest HEAD --trusted-keys keys.json
```

Use the same trust profile as registration. Omit the key-file flag for a case registered with the public demo profile. The archive head binds the sequence, declared policy, observations and decisions. Each supplied original is then verified by the settlement verifier and compared to the recorded bundle digest and observation metadata. File order and formatting may change. If a scan recorded the same bundle twice, supply two copies or name the same file twice. An audit profile receives lifecycle replay. A receipt projection receives the receipt profile's narrower verification.

- `scan_evidence_matched` describes the selected inventory. The report counts missing or extra bundle digests and lists supplied verification failures by index. A different valid bundle for the same action appears as a possible substitution. An invalid input recorded in the archive has only an index and error code. Its original bytes cannot be established from that record.
- `verified_current_scope` requires a complete nonempty verified inventory from the latest scan, a fresh scan after any reopening and coverage of the case's retained receipt commitments. This is the CLI success criterion. An exact match to a historical scan returns its findings with exit 1. Use `--scan-revision 4` to inspect an earlier scan. The default selects the latest. Earlier scans with unverified input are listed separately.
- `selected_scan_reconciled` and `recorded_case` report the archived policy result and outstanding work. All originals can verify while the manifest still lacks an expected action, a conflict persists, or attention awaits review. The source audit does not approve a disposition or close a case.

A retained receipt from an earlier scan may need an additional original. For a linked successor, supply the predecessor archives nearest first and include originals from the scan where each inherited receipt was first observed.

```sh
node cmd/crctl.js case audit successor.json current.json earlier.json --expect-digest HEAD --predecessor-archive parent.json --predecessor-archive grandparent.json
```

Each predecessor must match the head, registration, trust and receipt inventory recorded by its child. A matching signed projection can establish `receipt_verified`. Full `verified` coverage additionally requires an exact original from its source scan. If the archive containing that scan is unavailable, the result reports that limitation. An original used for a historical receipt can also satisfy the current scan when its digest matches. A scan accepts up to 64 files. The source audit accepts up to 192 file arguments and 16 explicitly named predecessor archives. Reports omit file paths and raw contents. Operator supporting documents and identities stay outside this check.

## Give a recipient a closeout gap packet

Start with the archive and the head you kept independently. Supply the original settlement bundles, the existing case trust policy and any available predecessor archives as for `case audit`. Use `--supporting-document` for an original JSON document referenced by an active approved disposition. One document may support multiple approvals with the same digest.

```sh
node cmd/crctl.js case gaps handoff.json refund.json --expect-digest HEAD --supporting-document ticket.json --out gaps.json
```

Stdout includes the packet and its canonical `review_digest`. The new file contains the packet itself. Keep the digest separately from the file. An incomplete review still writes the requested packet and exits 1. A pin, argument or output error writes no packet. Output files use the same exclusive publication and external-directory checks as case archives. Packets contain digests, counts and issue identifiers. File paths, raw settlement data, supporting-document text and operator rationales are omitted.

**Read the requests.** A missing bundle names its exact digest and outstanding copy count. Unavailable ancestry identifies the next predecessor head and the affected receipt commitments. Supply that archive with `--predecessor-archive` and rerun. When the source scan is known, a missing origin lists the acceptable original bundle digests. A receipt projection may carry the same receipt while failing to match that original. Invalid inputs from the recorded scan, an outdated or absent scan, unresolved policy defects and pending human reviews appear separately. Supplying extra files cannot resolve an operator decision. A missing approval document names the evidence digest recorded in the current disposition.

**Verify a repair.** Rerun against the same case head. Supply the full current evidence set, including everything that still counts from the first review. Supply the saved packet's separate digest with `--expect-other-digest`.

```sh
node cmd/crctl.js case recheck handoff.json gaps.json refund.json refund.json --expect-digest HEAD --expect-other-digest PACKET_DIGEST --predecessor-archive parent.json --supporting-document ticket.json --out checked.json
```

Each run independently verifies the current evidence. The prior packet supplies the comparison baseline. The comparison names gaps that cleared, improved, stayed unchanged, worsened or appeared. For a repeated bundle it includes the old and new copy deficits. Adding a predecessor can reveal a previously unknown original, and losing a previously verified file can introduce a new gap in the same run. Both changes remain visible. A packet from a different head, scan or trust policy fails the comparison. After changing a case, start a fresh packet with its independently retained new head.

**Interpret the result.** `closed_handoff_verified` requires a case already recorded as closed, verified sources for its current scan and retained receipt commitments, and matching canonical contents for every active approved disposition's supporting document. `ready_for_operator_close` identifies an open case whose policy and evidence permit a human closeout decision. An unresolved policy issue or missing evidence keeps the handoff incomplete. Only `closed_handoff_verified` exits 0. These commands inspect the archived state and never change a case.

The packet lists earlier scan revisions containing unverified inputs. It excludes earlier inventories, rejected or superseded proposals, and the truth of evidence assertions. A hash can demonstrate that supplied document contents match what was referenced. Independent evidence remains necessary to establish who reviewed those contents or whether a decision was justified.

## Assess a later case head

Use `case recheck` when the archive head is unchanged. If an operator has reopened the case, recorded another scan or entered a new decision, use `case advance` to decide whether the newer handoff can become your next review baseline. Keep the earlier case head and the digest of its gap packet separately. Obtain the candidate head independently of the candidate archive.

```sh
node cmd/crctl.js case advance later.json original-gaps.json refund.json \
  --from-head PRIOR_HEAD --expect-digest LATER_HEAD --expect-other-digest PRIOR_PACKET_DIGEST \
  --supporting-document ticket.json --out accepted-gaps.json
```

Supply the full set of originals and current approval documents. Supply the registered key policy and any needed predecessor archives just as for `case gaps`. A predecessor archive establishes source provenance for an inherited receipt. It cannot make a separately registered case into a revision of this journal.

The command verifies the candidate's entire journal and locates the old head as a proper prefix. It replays that exact prefix to validate the previous packet against its own scan, approvals and trust policy. The retained packet describes the baseline evidence that its author reported. New evidence receives fresh verification. Same heads, reversed histories, siblings that diverged before the old head, independent registrations and successor series are refused. Other valid branches may extend the same old head. The supplied archive and pins cannot establish which branch is globally latest.

Read three parts of the assessment.

- `inventory` compares the two endpoint scans. A decrease in the required count is a withdrawal, even when it makes a missing-copy deficit go away. Recovery or loss of evidence is reported for an unchanged requirement count. `invalid_inventory` compares counts by verification error code. An invalid observation carries no independently verifiable original digest.
- `scan_transitions` shows each appended scan's added and withdrawn bundle counts and invalid-input changes. A sequence of two copies, then one, then two has equal endpoint totals and a visible intermediate withdrawal. `appended_events` gives the revision, hash and type for each added record, including actual close and reopen events. A change in the recorded verification metadata for the same bundle also requires scope review.
- `approval_changes` distinguishes new, withdrawn and replaced active approvals using the original decision event hash. It also shows whether the document for a retained approval gained or lost verification. The candidate's complete gap packet describes any unresolved evidence or policy work.

`verified_extension` means this candidate is a strict descendant with a verified closed handoff and no observed inventory withdrawal or replacement or removal of a baseline approval. This outcome exits 0 and can write a fresh, exclusive packet with `--out`. `scope_review_required` means the candidate's own handoff verified but a withdrawal or approval change requires an operator to decide whether to adopt the revised scope. `candidate_not_verified` means the newer handoff still lacks verified closeout. Both holds exit 1, report their evidence on stdout and leave the requested packet destination untouched. Errors, including mismatched pins, also leave the destination untouched.

The command preserves both archives and the earlier packet. If a scope withdrawal was legitimate, inspect the identified event revisions, the final inventory and any replaced approvals. The case owner should record their adoption decision and rationale in the team's independent decision record. Include the prior head, candidate head, packet digest, affected counts or approval identifiers, and the authority for accepting that change. Keep the old packet and the held assessment with that record. Only after that human decision and fresh evidence verification should the recipient create a new baseline with `case gaps` against the independently confirmed candidate head. That packet describes the candidate's evidence. The separate decision record documents the operator's acceptance of the change.

Use a descriptive archive name such as `later.json` outside the journal. A directory containing an operator archive named `base.json` is recognized as a journal. Operator labels in the archive require independent attribution.

## Record the owner's decision on one held withdrawal

When `case advance` reports `scope_review_required`, its output includes an `adoption_scope` and canonical `scope_digest`. The scope binds the earlier head and gap packet, the candidate head and freshly verified gap packet, and every material withdrawal. Each entry identifies its journal revision, event hash and exact change. This includes a temporary inventory reduction later restored, an invalid observation removed, a change in recorded verification metadata, and the actual removal event for an approved disposition. Two equal reductions at different revisions have different IDs.

The owner should inspect those records and decide outside the CLI. Retain their original decision in an independent decision record. The following JSON shows the required fields; replace every placeholder.

```json
{
  "format": "rail-owner-scope-decision/v1",
  "scope_digest": "<digest from the held assessment>",
  "decision": "adopt",
  "change_ids": ["<first exact change ID>", "<second exact change ID>"],
  "owner": "<accountable operator reference>",
  "authority_reference": "<external decision or policy reference>",
  "rationale": "<why these specific withdrawals are acceptable>"
}
```

Use `decline` to record a refusal. Enumerate every listed change exactly once, in any order. Store and communicate the canonical SHA-256 base64url digest separately from the file. To calculate it from your independently retained copy, use the same canonical JSON procedure as other artifact pins.

```sh
node --input-type=module -e 'import {digest} from "./src/canonical.js"; import {readArtifactFile} from "./src/artifact-files.js"; console.log(digest(readArtifactFile(process.argv[1])))' decision.json
```

Reverify the same candidate with the full original evidence set, its original trust policy and any current approval documents or predecessor archives. Use the independently obtained record digest in addition to the three earlier pins.

```sh
node cmd/crctl.js case adopt held.json prior-gaps.json refund.json --from-head PRIOR_HEAD --expect-digest HELD_HEAD --expect-other-digest PRIOR_PACKET_DIGEST --owner-record decision.json --expect-owner-digest DECISION_DIGEST --out adoption.json
```

Only a fully verified, otherwise held candidate with an exact affirmative decision produces an adoption receipt. It includes the old and new gap packets, their scope, and the owner record digest. The owner label, authority text and rationale stay in the separate decision record. A decline, missing current evidence or a candidate without a withdrawal cannot publish a receipt. An invalid pin, a stale or mismatched scope, or any missing, duplicate or additional change ID is refused. Store the returned `receipt_digest` independently. Repeating `advance` still reports the original withdrawal hold.

## Review a later archive against an adopted baseline

Supply the pinned adoption receipt and the original, independently pinned owner record. Use the adopted head as `--from-head`. The later archive must include that exact head as a strict journal prefix.

```sh
node cmd/crctl.js case followup later.json adoption.json refund.json --from-head HELD_HEAD --expect-digest LATER_HEAD --expect-other-digest RECEIPT_DIGEST --owner-record decision.json --expect-owner-digest DECISION_DIGEST --out later-gaps.json
```

Follow-up rebuilds the accepted change list from the raw historical prefix and validates both earlier gap packets against their recorded inventory and policy. It then verifies the current originals and applies the ordinary transition rules to every revision after the adopted head. A later withdrawal, even one of identical quantity for the same bundle, requires a separate owner decision. A held or incomplete follow-up publishes no new baseline. For repeated withdrawals, retain the earlier receipt and decision and present them through the lineage workflow below.

These records are unsigned. Their pins establish which bytes were supplied. Authenticating the owner, confirming authority, and judging the rationale remain with the receiving organization. Follow-up relies on the pinned records for the earlier source-verification result. It freshly verifies the later evidence. Both workflows are local and leave journal state intact.

## Carry owner decisions across repeated withdrawals

Use `case lineage` when a recipient needs to check several accepted withdrawals against one later archive. Begin with a trusted first head and a separately retained digest for the index. The index contains one row per adoption, in chronological order. Each row binds the adopted head, the receipt digest and the original owner-record digest. File paths and human decision text stay outside the index.

A successful `case adopt` returns the initial index in its JSON report's `lineage` field and its canonical pin in `lineage_digest`. Save that field as an ordinary JSON file, retain its digest separately, and keep the original receipt and owner record. For example, given the saved report, `jq '.lineage' first-adoption-report.json > first-index.json` extracts the index. Choose a new destination for this shell redirection. `--out` on the adoption command itself saves the receipt. For a receipt made with the earlier CLI, construct the same one-link index from the independently retained head and pins shown below.

```json
{
  "format": "rail-adoption-lineage/v1",
  "first_head": "<original baseline head>",
  "links": [{
    "adopted_head": "<first accepted candidate head>",
    "receipt_digest": "<original receipt digest>",
    "owner_record_digest": "<original decision digest>"
  }]
}
```

1. Present the pinned index, every listed receipt and decision in order, and all current originals. For the first adopted withdrawal, run the following command.

   ```sh
   node cmd/crctl.js case lineage later.json first-index.json refund.json \
     --from-head FIRST_HEAD --expect-digest LATER_HEAD --expect-other-digest FIRST_INDEX_DIGEST \
     --chain-receipt receipt-1.json --chain-decision decision-1.json
   ```

2. Read `verified_prior_lineage` for the verified link count and terminal adopted head. Read `advance.status` for the later candidate. A clean descendant can publish a fresh gap packet with `--out`. For a new `scope_review_required`, give the reported scope and event IDs to the owner. Obtain a separately retained and pinned decision for those events. Record an affirmative decision with the following command.

   ```sh
   node cmd/crctl.js case extend-adoption later.json first-index.json refund.json \
     --from-head FIRST_HEAD --expect-digest LATER_HEAD --expect-other-digest FIRST_INDEX_DIGEST \
     --chain-receipt receipt-1.json --chain-decision decision-1.json \
     --owner-record decision-2.json --expect-owner-digest DECISION_2_DIGEST --out receipt-2.json
   ```

   Save the updated `lineage` and its `lineage_digest` from the successful report. The new receipt uses the existing v1 receipt format. Prior receipts and decisions remain individual artifacts. A decline, missing current evidence or absence of a new hold produces no receipt. A stale owner record or discontinuity is an error and leaves the output destination untouched.

3. For the next archive, use the updated index and digest, the same `--from-head FIRST_HEAD`, and both pairs of `--chain-receipt` and `--chain-decision` in order. Continue to supply the new candidate's independently held head, registered policy, current originals and any required supporting documents or predecessor archives.

The verifier reconstructs each acceptance from the raw journal prefix. Adjacent receipts must share both the exact head and the exact gap packet at that head. A shorter index leaves any later withdrawal subject to fresh review. Keep each independently retained index pin to detect a substituted history. The review covers the supplied branch beginning at the trusted first head. Historical source-verification results come from the pinned packets. Only the current candidate's sources are checked afresh. Authenticating people and their authority remains an external responsibility.

One review accepts up to 16 links. A 16-link index can still review a later candidate. Extending it with a seventeenth decision is refused before publication. If a recipient starts a separately governed segment from a later head, retain the earlier segment and its external pins. A successful check of the new segment covers only that segment.

## Recover a missing adoption receipt

If a receipt file is lost, keep the source archive and obtain the original owner decision and the independently pinned lineage index. Choose the link number from the index, counting from one. The preceding link's adopted head is its baseline. For link one, the baseline is the index's first head. Supply an archive containing every indexed head, even when recovering an earlier link. The archive may end at the final adopted head or extend beyond it.

Prepare **two historical evidence sets**. For the baseline head, pass each original bundle with `--prior-original`, including repeated copies, and each document for an active approval with `--prior-support`. For the adopted head, supply the original bundles as positional arguments and the approval documents with `--supporting-document`. When a file was required at both heads, supply it in both sets. Use the registered trust policy and any predecessor archives for the series, just as for the original gap review.

For example, the first scan below recorded the refund bundle twice and the adopted scan recorded it once. A separately retained index and decision allow the custodian to recover the missing receipt without another copy of a prior receipt or gap packet.

```sh
node cmd/crctl.js case recover-adoption later-archive.json index.json refund.json \
  --link 1 --from-head FIRST_HEAD --expect-digest ARCHIVE_HEAD --expect-other-digest INDEX_DIGEST \
  --owner-record decision-1.json --prior-original refund.json --prior-original refund.json \
  --out recovered-receipt-1.json
```

Read `baseline_review` and `adopted_review` separately. They show missing quantities, source provenance and the historical approval documents needed at each head. The receiver checks the retained owner record against its indexed digest, reconstructs the withdrawal scope from the journal, and compares the resulting v1 receipt with the exact indexed canonical SHA-256 digest. On `recovered`, keep the printed `receipt_digest` and use the recovered receipt in an ordinary `case lineage` review of a later candidate. An existing output file is preserved.

| Recovery status | Operator action |
|---|---|
| `evidence_needed` | Read the gaps for each head. Recover missing copies or support, remove surplus inputs, and verify predecessor coverage. |
| `no_recorded_withdrawal` | Check the selected link and historical heads against the independent index. |
| `decision_not_reproduced` | Compare the original decision scope with the selected heads and historical evidence. A decision that used an incomplete baseline can have a different scope even after all missing files are supplied. |
| `receipt_pin_mismatch` | Reconcile the original index and its independently retained pin. The reconstructed receipt did not reproduce the expected digest. |

Each unsuccessful status exits 1 and leaves the requested output untouched. Invalid archive, decision or index pins and out-of-order heads are errors. The recovery requires complete source and active-support verification at the baseline, plus a verified closed handoff at the adopted head. If the historical baseline packet itself recorded evidence gaps, retain or restore the original receipt from backup.

This check covers the selected link. It verifies the order of all indexed heads, but the other links' receipts and decisions still require ordinary lineage review. Earlier scan inventories, superseded supporting records and a later archive's current evidence remain outside this historical receipt. Authentication of owner identity and authority belongs to the independent decision process. The receipt pin commits to canonical JSON and permits equivalent file formatting.

## Verify all proposed withdrawals before recording adoption

Use `case review-scope` when the owner wants to examine the evidence for every withdrawal before deciding. Start from the pinned prior gap packet and candidate archive used by `case advance`. Run the review once with the candidate originals. Its output lists the required journal revisions and missing evidence. For a change at revision 10, supply evidence for journal states 9 and 10, even if their last scan revisions differ. Consecutive changes at 10 and 11 share the state at 10.

Group each historical input with `--at-original REVISION=FILE` or `--at-support REVISION=FILE`. Supply each required bundle occurrence and each active approval document to its own state. The positional originals and `--supporting-document` still verify the final candidate separately. For example, if the only withdrawal is a change from two copies to one at revision 10, run the following command.

```sh
node cmd/crctl.js case review-scope candidate.json prior-gaps.json refund.json \
  --from-head PRIOR_HEAD --expect-digest CANDIDATE_HEAD --expect-other-digest PRIOR_PACKET_DIGEST \
  --at-original 9=refund.json --at-original 9=refund.json --at-original 10=refund.json \
  --out checked-scope.json
```

The command derives the complete set of changes from the pinned journal. A file assigned to an unrelated revision is refused. `evidence_needed` identifies the affected state and its missing or unexpected bundles, receipt origins, invalid observations or supporting documents. Restore the missing evidence and retry. A successful `ready_for_owner` result saves the path-free review when requested. Keep its canonical `evidence_digest` separately. `candidate_not_verified` means the final handoff still has gaps. `not_required` means the candidate has no withdrawal requiring adoption.

An owner can now examine the exact states and change IDs, decide outside the CLI, and retain a reviewed decision containing their ordinary v1 decision record. Use the following JSON fields.

```json
{
  "format": "rail-reviewed-owner-decision/v1",
  "evidence_digest": "<canonical digest of checked-scope.json>",
  "decision_record": {
    "format": "rail-owner-scope-decision/v1",
    "scope_digest": "<scope_digest from review-scope>",
    "decision": "adopt",
    "change_ids": ["<each exact change ID once>"],
    "owner": "<accountable owner>",
    "authority_reference": "<independently established authority>",
    "rationale": "<reason for accepting these withdrawals>"
  }
}
```

Calculate and independently retain the digest of the **entire reviewed decision**. Supply the same candidate and historical evidence again. The command rechecks the files and binds the new receipt to the ordinary decision inside the envelope.

```sh
node cmd/crctl.js case adopt-reviewed candidate.json prior-gaps.json refund.json \
  --from-head PRIOR_HEAD --expect-digest CANDIDATE_HEAD --expect-other-digest PRIOR_PACKET_DIGEST \
  --at-original 9=refund.json --at-original 9=refund.json --at-original 10=refund.json \
  --owner-record reviewed-decision.json --expect-owner-digest REVIEWED_DECISION_DIGEST \
  --out reviewed-handoff.json
```

On `adopted`, retain the `handoff_digest` independently along with the reviewed handoff and original reviewed decision. The handoff keeps the checked evidence, its pin, the reviewed decision pin, the v1 receipt and a one-link lineage index anchored at the supplied prior head. For direct verification of this handoff and its evidence on a later archive, use `case receive-reviewed` below. For compatibility with the ordinary `case followup` command, extract the handoff's `receipt` and the reviewed decision's `decision_record` to separate files. Pass their `receipt_digest` and `owner_record_digest` from the pinned handoff. For a longer historical series retain all preceding decisions and receipts. The single-link index covers this adoption. The v1 receipt alone carries the ordinary owner decision binding. Keep the full handoff to retain the pre-decision evidence.

Missing revision evidence, an incomplete final handoff, a decline or a changed decision binding leaves the output destination untouched. The commands accept up to 4,096 revision-tagged originals and 4,096 revision-tagged support documents per invocation, with a maximum of 192 originals and 256 support documents per state. Historical scan matches can include stale scans after reopen. The commands check submitted multiplicity, recorded receipt commitments and active approval evidence. Human identity, custody of distinct physical copies, reason for the withdrawal and authority remain external. A later loss requires its own review.

## Receive a reviewed handoff into a later baseline

Use `case receive-reviewed` to carry an intact reviewed adoption forward. Retain the separately communicated canonical digests of the entire `rail-reviewed-adoption/v1` handoff and its original `rail-reviewed-owner-decision/v1` envelope. Supply a pinned later archive that contains the adopted head as a strict journal prefix. The adopted archive itself, an earlier archive and a sibling that branches before the adopted head cannot serve as that later archive.

The recipient supplies originals in three groups. Reuse a file across groups when the same submission belongs in more than one group. Each group is checked independently.

| Evidence group | Command inputs |
|---|---|
| Every historical state around the accepted withdrawals | `--at-original REVISION=FILE` and `--at-support REVISION=FILE`, as in the original scope review |
| Final handoff at the adopted head | Repeated `--adopted-original FILE` and `--adopted-support FILE` |
| Later candidate handoff | Positional originals and repeated `--supporting-document FILE` |

For a withdrawal at revision 10 from two copies to one, suppose the adopted handoff and later candidate each recorded one copy. Run the following command with the registered trust policy and any needed predecessor archives.

```sh
node cmd/crctl.js case receive-reviewed later.json reviewed-handoff.json refund.json \
  --from-head ADOPTED_HEAD --expect-digest LATER_HEAD --expect-other-digest HANDOFF_DIGEST \
  --owner-record reviewed-decision.json --expect-owner-digest REVIEWED_DECISION_DIGEST \
  --at-original 9=refund.json --at-original 9=refund.json --at-original 10=refund.json \
  --adopted-original refund.json --out next-baseline.json
```

The command checks the handoff's receipt, owner bindings and one-link index against the journal. It reproduces the owner's evidence review and the adopted gap packet from the historical inputs. `prior_replay` contains the expected and fresh digests and both reviews. The top-level `review` describes the later endpoint. It can be complete while historical evidence is still missing.

| Reception status | Next action |
|---|---|
| `received` | Retain `review_digest` separately. The exclusive output is an ordinary gap packet for the later head, ready for `case advance`. |
| `prior_evidence_needed` | Inspect `prior_replay.evidence_review.states` and `prior_replay.adopted_review.gaps`. Restore the missing revision or adopted-endpoint evidence, then retry. |
| `candidate_not_verified` | Inspect the later `review.gaps`, supply the missing current originals or approval documents, and retry. |
| `scope_review_required` | Inspect the later change IDs in `adoption_scope`. A withdrawal after the adopted head needs a fresh owner decision, including a temporary reduction later restored. |

Only `received` exits 0 and can publish a packet. Holds leave the destination untouched. Changed commitments or complete replays that disagree with their pins are errors. Keep the intake report, reviewed handoff and owner envelope alongside the new baseline if you need to demonstrate how it was received. The gap packet on its own records the later endpoint. The baseline packet preceding the original adoption is checked against its historical journal prefix and pin. Its original files and unrelated earlier adoptions are outside this replay. Owner identity, authority, physical custody of copies and the globally latest branch require independent evidence.

## Audit the evidence at one accepted withdrawal

An adoption can start and finish with one recorded copy yet contain a scan with two copies followed by a scan with one. To check the evidence at that reduction, select its `change_id` from the original decision's `change_ids` and find the matching `id` in the v1 receipt's `scope.changes`. Record the baseline and candidate head pins for your own case. The command's `--from-head` is the **adopted head** identified by `scope.candidate_head`. Supply the archive at that adopted head or a verified descendant.

```sh
node cmd/crctl.js case audit-withdrawal later.json receipt.json refund.json \
  --from-head ADOPTED_HEAD --expect-digest ARCHIVE_HEAD --expect-other-digest RECEIPT_DIGEST \
  --owner-record decision.json --expect-owner-digest DECISION_DIGEST --change-id CHANGE_ID \
  --prior-original refund.json --prior-original refund.json --out withdrawal-audit.json
```

Use the registered trust policy. Supply authenticated pins for the archive, receipt and original owner record through your independent channel. The command rebuilds the owner's accepted scope from the archive, locates the exact hashed event, and examines the two adjacent journal states.

- For the state **immediately before** the event, pass each original with `--prior-original` and each active approval document with `--prior-support`.
- For the state **immediately after** the event, pass the originals positionally and the active approval documents with `--supporting-document`. If a file is required on both sides, supply it to both. Supply the needed predecessor archives for inherited receipt commitments.
- For a replaced approval, audit the removal event identified in the scope. The old document can be required before that event. The replacement document becomes relevant when its own approval enters the journal.

Read `report.before` and `report.after` for adjacent heads, revisions, scan evidence, retained receipt sources and active approval documents. The selected change gives the event hash and recorded difference. A successful audit has status `withdrawal_evidence_verified`, exits 0 and can exclusively save the path-free report with `--out`. Retain the canonical `report_digest` separately. If evidence is incomplete, the command exits 1, reports the gaps on stdout and leaves the requested destination untouched. A foreign change ID, sibling archive, altered decision or incorrect pin fails verification.

A scan recorded before a reopen can match the supplied historical evidence while the case requires another scan for closeout. Check `source_audit.current_scan` on each side for that distinction. An invalid archived observation has no verifiable original digest. Its removal is visible in the decision scope, but the audit cannot establish the missing bytes or publish a verified report for an inventory containing it. The result covers the two recorded inventories and active approvals around this event. It gives no independent disposition for other changes, the current handoff, the owner's authority, or why the inventory changed.

## Recover a 2.0.0 journal with an accidental nested export

Version 2.1.0 refuses to create an export, new case, restore or linked successor inside a journal. In 2.0.0 a nested output could succeed and make subsequent case reads fail with `CASE_INTEGRITY`. To recover a previously affected directory, use the independently recorded head and a destination outside the original case.

```sh
node cmd/crctl.js case salvage affected-case --expect-digest HEAD --out recovered.json
node cmd/crctl.js case restore clean-directory recovered.json --expect-digest HEAD
```

Salvage ignores companion entries, checks the normal registration, contiguous revisions, hash chain and decision rules, then verifies the external head before publishing. It leaves the original directory intact, including any nested successor or handoff. Missing or corrupted journal records still fail verification. Keep backups and the head in separate storage.

## Migration from 0.4.0

Existing `bundle reconcile` commands and `rail-closeout/v1` manifests continue to work. Open a case from the existing manifest and scan the original bundles to start the persistent workflow. One-shot reports alone lack the signed inputs needed for re-verification. The new `rail-operator-case/v2` archive is a local review record with its own format. The settlement wire formats, signed artifacts and trusted-keys documents keep their existing versions.
