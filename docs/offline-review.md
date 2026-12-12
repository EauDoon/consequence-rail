# Offline artifact review

These commands read local artifacts under the public demonstration keys,
unless `--trusted-keys <file>` names a trusted-keys file; then they trust
exactly the keys that file lists for each role and report `trust_profile:
caller_supplied_keys` with its `trust_config_digest`. `crctl trust demo`
prints a template. They do not execute actions, admit permits, authenticate
production identities or establish the truth of evidence. Library calls
require explicit trusted keys.

## Share a receipt profile

`crctl bundle receipt audit.json --out receipt.json` verifies the source before
removing its proposal and raw evidence. Signed artifacts and their bindings
remain unchanged. The output uses the existing receipt profile, whose review
checks integrity only. Integrity still binds the receipt outcome and
postcondition result to the bundle's terminal `CLOSED` event, and its close
time to no earlier than that event and at most 1000 ms after it, so a re-signed
receipt cannot claim a different settlement than its own event chain. The
window accepts receipts from 0.2.20 and earlier, whose close time came from a
second clock read. This is data minimization, not anonymization: signed
event metadata and connector commitments remain. Existing output files are
never overwritten. Keep the original audit file for semantic replay.
`bundle verify` and `verify-many` accept the projection only with
`--allow-receipt-profile`.
Serialized artifacts, including their final newline, must fit the same 1 MiB
loader cap. Large exports use compact JSON when indentation would exceed it;
if compact output is still too large, export fails before creating or changing
the destination. Signed data is unchanged by whitespace selection.

Run `crctl bundle timeline audit.json` to read the sequence of events. The
text header reports `semantics: verified` after lifecycle replay. A receipt
can show the same events with `semantics: not_requested`. Use the original
audit bundle to replay the lifecycle.

## Check a bundle against a recorded checkpoint

Record `event_count` and `event_chain_head` from any lifecycle response or
`GET /v0/actions/{id}` while the action is in progress, and keep them where the
rail operator cannot change them. `crctl bundle verify audit.json
--expect-checkpoint <event_count>:<event_chain_head>` then requires the
bundle's event at that position to have exactly that hash, which proves the
recorded history is a prefix of the bundle's chain. A history rewritten and
re-signed at or before that position fails with `CHECKPOINT_MISMATCH` even
though its signatures verify. Later events are not covered, so record the
checkpoint from the final lifecycle response to pin the outcome.
`timeline`, `review`, `receipt`, `evidence` and `timing` accept the same flag
and report a `checkpoint` object (or line); `bundle receipt` writes no output
on a mismatch. No checkpoint service is provided; the check is only as strong
as the place the checkpoint is kept.

## Triage a verified settlement

Settlement review JSON and Markdown distinguish artifact validity from attention:
`attention_reasons` identifies disputed outcomes, compensation, bypass exposure,
ambiguous history and omitted semantic replay. These are recorded review cues,
not a production risk score or permission to retry. A valid artifact may require attention.

## Inspect evidence coverage

`crctl bundle evidence audit.json` lists evidence digests, phase, source,
observation/acceptance times, age at acceptance, signer and derived satisfaction.
It omits raw facts, resource IDs and detailed evaluations. Receipt-only inputs
list manifest digests with `metadata_available: false`. Historical freshness
does not mean that the evidence remains current or is truthful.

Audit evidence rows include `clause_count` and `failed_clauses` with zero-based
clause indices and operators. Match an index to your retained proposal to locate
the failed check. The report omits clause paths and actual/expected values;
receipt-only rows cannot diagnose clauses because their raw evidence is omitted.

## Examine recorded delays

`crctl bundle timing audit.json` requires audit semantic replay, then computes
each recorded state interval and the total through closure. It calls out
ambiguous execution/remedy states without recommending a retry. Values come
from signed event times, not an independent performance measurement; fixed
synthetic clocks can legitimately produce zero durations. Receipt profiles
are refused because their chronology has not received full semantic replay.

`bundle timing` includes `state_totals` (visits and total recorded milliseconds),
the first and last event timestamps, and `final_state`. Its terminal duration is
`null`: the artifact does not measure time after entering that state. Totals
cover completed intervals only, including any repeated states and ambiguity.

## Diagnose a recovery drill

`crctl recovery-preflight review drill.json --at 2035-01-01T00:00:00.000Z`
verifies replay and reports checkpoint integrity, fault observation, recovery
attempt, oracle result and exact state restoration. Raw fixture states are
omitted. An explicit instant requires current evidence and reports remaining
validity; expired evidence fails. Without it, freshness is explicitly unchecked.
These checks explain the existing qualification, not a new admission decision.

`checkpoint_present` records whether the drill contains a checkpoint state.
A missing state and a recorded mismatch both fail `checkpoint_intact`.
Comparing those cases shows the change in presence even when both drills
remain unqualified. The report omits the state itself.

Recovery review includes a `validity_window` showing contract bounds, maximum
attestation age, effective lifetime and the constraint(s) that limit expiry.
`age_at_check_ms` stays null without `--at`. With `--at`, the instant must fall
within the signed window; expiry is exclusive. These are historical artifact
bounds, not a live qualification refresh or a production recovery guarantee.

## Compare recovery coverage

`crctl recovery-preflight compare old.json new.json` independently verifies
both drills and distinguishes action/coverage identity from changed action or
recovery class, fixture, scope, recourse, fault, procedure, oracle, qualification
and validity window. Contract issuance, expiry and maximum attestation age are
listed separately from the drill's timestamps, even when the drill expiry is
unchanged. `same_coverage` compares the existing protocol coverage digest; it
does not mean all recovery-contract fields match. Protocol digest definitions
are unchanged.
Structured coverage contents are represented by digests to keep fixture data
out of reports. `--at` requires both drills to be current at the same instant.
If a drill fails the time check, the error identifies `comparison_side`
(`left` or `right`), `checked_at` and `freshness_failure`. Review starts on the
left and stops at the first failure. A failure on the left gives no result
for the right.
A difference never selects the authoritative drill or accepts its recovery.

When saving a comparison, check `freshness_checked` and `checked_at` first.
The left and right `remaining_validity_ms` values show how long each drill
remained valid at that instant. Without `--at`, the instant and both durations
are null. Expiry is exclusive and an expired drill stops the comparison.

`same_attestation` compares the verified attestation digests. Inspect
`left_review` and `right_review` for each drill's qualification and list of
failed checks. For example, a missing checkpoint and a mismatched checkpoint
both fail `checkpoint_intact`. Only `checkpoint_present` differs in
`check_changes`. The metadata in `changes` can be identical in that case.
The comparison omits fixture states.

## Compare settlement evidence

`bundle compare` reports added/removed evidence digests, exact ordered manifest
equality, action-class equality and verification-context equality (scope and
verified signer IDs). A receipt projection preserves evidence membership while
reducing semantic verification. Matching signer IDs do not prove evidence truth
or equal external trust policies. Neither input is selected as authoritative.

Check `attention_required` even when `changes` is empty. `left_review` and
`right_review` show the verification scope and attention reasons for each
input. For example, two identical receipt profiles still report
`semantics_not_checked` on both sides. The flag is true if either input
needs attention. It does not change the comparison exit status.

## Match a drill to a settlement

`crctl recovery-preflight link settlement.json drill.json` independently
verifies both artifacts and compares exact action, reservation, capability
reference and connector commitment bindings. It separately reports whether
the settlement recorded acceptance of this exact attestation and coverage.
Binding mismatch returns a nonzero CLI status. Matching does not reproduce
live reservation status, implementation measurement or permit admission.
Use `--at` to require drill freshness at an explicit instant.
The link report records that instant in `checked_at` and the time then
remaining on the drill in `remaining_validity_ms`. Both fields are `null`
when you omit `--at`. A saved report describes the specified instant only.

## Verify a collection of drills

`crctl recovery-preflight verify-many one.json two.json --at 2035-01-01T00:00:00.000Z`
checks up to 64 bounded local files independently. It reports every failure
and returns a nonzero status if any input fails. A valid `NOT_QUALIFIED` drill
is still a valid replay artifact, not acceptable recovery. Without `--at`,
each result explicitly leaves freshness unchecked. Supplied filenames appear
in batch reports and may need removal before sharing.

The summary separates `qualification_counts` from `passed` (artifact verification).
Qualification and freshness counts include verified input files only, including
duplicate copies. `unique_bundle_count` counts distinct verified bundles instead.
`freshness_checked_count` and `freshness_unchecked_count` distinguish a checked
verification instant from an omitted check; unchecked never means current.
Invalid or expired files rejected during verification are excluded from these
counts and remain visible in `failed` and the individual results.
For a file rejected by the time check, `freshness_failure` is `not_yet_valid`
before the drill or `expired` at and after expiry. Both use the existing
`RECOVERY_ATTESTATION_EXPIRED` code in `failure_counts`. Other rows omit
the field, including all reviews without `--at`.

The batch retains the requested instant in `checked_at` even if every file
fails. Only verified rows report `remaining_validity_ms`. Without `--at`,
both the instant and those durations are null. The instant records the
operator's request and does not imply that any drill passed.

Each verified row includes `failed_checks`. An empty list means every
recorded check passed. A missing checkpoint fails both `checkpoint_present`
and `checkpoint_intact`, while a mismatched checkpoint fails only the latter.
Rows that could not be verified omit the list. Use `qualification` to
interpret the drill result, even when the file itself verified.

Recovery `verify-many` detects identical bundle copies and differing signed drill
attestations for the same action. Results retain action class, recovery class and
coverage digest so differing scope is visible. Differing drills set
`review_required` and CLI exit 1 even when both artifacts verify. They can be
legitimate historical drills; this report cannot choose an authoritative one.

`action_summary.qualification_counts` counts each verified action once if
its files agree on one attestation digest. Different attestations count as
one conflicting action even if their qualifications match. The qualification
counts plus `conflicting_actions` add up to `verified_actions`. Rejected files
contribute to none of these totals. The top-level counts still refer to files.

## Detect duplicate and competing settlement records

`crctl bundle verify-many one.json two.json` now includes canonical bundle,
action and receipt digests for each valid input. Identical artifacts are
grouped as duplicates. Different signed receipts for one exact action set
`review_required` and a nonzero CLI exit status, even when both artifacts pass
integrity and semantic checks. Invalid files are excluded from comparison.
The report does not infer fraud or choose an authoritative receipt.

Settlement collections summarize outcomes, assurance modes, unique bundles and
attention counts. Counts include each successfully verified file, including
duplicates; invalid files contribute only to failure counts. `attention_required`
describes recorded histories, while `review_required` identifies differing
receipts. Attention alone does not change verification exit status.

For a count of actions, use `action_summary`. It groups verified files by
action digest and counts one outcome per action with a single receipt digest.
Copies of a bundle and audit/receipt views of the same receipt count once.
An action with competing receipts counts in `conflicting_actions` and has no
assigned outcome, even when both receipts report the same outcome. Invalid
files stay in the file-level failure counts. The three action outcome counts
plus the conflicting count add up to `verified_actions`.
Both settlement and recovery `verify-many` reports include `failure_counts`:
one entry per failure code, counting invalid input files rather than distinct
bundles. This is independent of recorded outcomes and qualification.

## Require a specific verification result

Automation can use `bundle verify audit.json --require-outcome settled --json`
or the same flag with `verify-many`. A different verified outcome produces exit 1
and `outcome_expectation_met: false`, while `valid` still describes artifact
verification. Supported expectations are `settled`, `compensated`, and `disputed`.
Batch expectations require every input to verify and match; they never suppress
differing-receipt review. Without the flag, existing verification behavior remains.

Both commands demand the audit profile. Add `--allow-receipt-profile` to accept
receipt-profile files with integrity-only verification, for example
`bundle verify-many *.receipt.json --allow-receipt-profile --require-outcome settled`.
The receipt outcome is signed and bound to the terminal `CLOSED` event, so the
outcome gate means the same for both profiles. Each result names its `profile`
and `verification_scope`; receipt results list `limitations`, including that
`action.resource_id_digest` is not bound to signed data in that profile, and
`verify-many` adds `profile_counts`. Audit bundles keep mandatory lifecycle
semantics under the flag.

Use `recovery-preflight verify drill.json --require-qualified --json` to require
`QUALIFIED_EXACT`; `verify-many` supports the same flag. Authentic failed,
untestable or compensation-review drills return exit 1 with
`qualification_expectation_met: false`. Validity remains separate. Add `--at`
to require freshness at an explicit instant. Qualification alone does not check
current time and never grants admission, execution or production authority.

## Export a readable review

Add `--markdown` to `bundle review` or `recovery-preflight review` to print a
shareable report with explicit verification scope and limits. Use `--out review.md` for exclusive file creation. Metadata punctuation and control characters
are encoded so signed strings cannot inject links, HTML, table rows or terminal
escapes. Raw evidence is omitted. `--json` and `--markdown` are mutually exclusive.
The Markdown report is derived output, not a signed protocol artifact.

Both settlement and recovery `review` support `--out <new-report>` with JSON
(the default) or `--markdown`. For example:
`crctl bundle review audit.json --markdown --out review.md`.
The report is verified and serialized before creating the destination, uses
exclusive creation, and is limited to 1 MiB including its final newline. Stdout
contains the same report bytes. An invalid input, wrong digest pin, existing
destination or oversized output cannot overwrite an existing report. Reports
are unsigned summaries, not receipt/drill artifacts; retain the original bundle
and its independently recorded digest for verification.

## Pin every artifact under review

All single-artifact inspection and receipt-export commands accept
`--expect-digest` with an independently recorded canonical bundle digest.
For either comparison or recovery linking, that flag pins the first input;
`--expect-other-digest` pins the second. A mismatch emits no report and creates
no receipt output. Both files still receive their normal signature/replay
verification. Digest pins prevent substitution, not untrusted signer acceptance.
For `bundle compare` and `recovery-preflight compare`, an input read or
digest error names the affected `comparison_side`. Check the first path or
its pin for `left` and the second for `right`. The original error code stays
the same. These input errors occur before any time check.

If the paths point to different report types, `comparison_side` also tells
you which file to replace. Use two settlement bundles with `bundle compare`
or two saved drills with `recovery-preflight compare`. A report type error
carries no `checked_at` time.

About 1 digest in 64 begins with `-`; pass it as the next argument or as
`--expect-digest=<digest>`. Every value flag accepts the `--name=value` form.
