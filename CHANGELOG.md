# Changelog

All notable changes to this project are documented in this file. The format
is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/),
and the package follows [Semantic Versioning](https://semver.org/). While the
version is below 1.0.0, a minor release may change observable behavior.

Protocol identifiers, such as the `schema_version` strings of the artifacts
and the capability document's `protocol_version`, are versioned independently
of the package version below.

## [Unreleased]

### Fixed

- The documented install and MCP server commands work on npm 12, which refuses a package from Git without `--allow-git=root`. Before, an MCP client that followed the README could not start the server.

## [2.2.0] - 2026-12-23

This release lets you put your own tool behind the rail. It is the first GitHub Release since v0.4.0. Versions 2.0.0 and 2.1.0 were source versions only, and their changes are in `CHANGELOG.md`.

Three behaviors changed: a duplicate proposal gets 409 from the sidecar, a `requireSimulation` value that is not boolean is refused, and `initialize` no longer selects MCP revision 2026-07-28, which has no handshake.

### Connect your own tool

- `defineConnector` builds a connector from four functions: perform, find, observe and remedy. It handles commitments, reservations, idempotency keys, permits and evidence. The [connector guide](https://github.com/EauDoon/consequence-rail/blob/v2.2.0/docs/connector-guide.md) and `examples/notes-connector.js` show a complete one.
- `runAction` takes a proposal to its outcome in one call. `finishAction` picks up an action whose target did not answer.
- `crctl connector check <module>` runs a connector through eight checks with injected faults on a scratch target.
- `src/index.js` is the public entry point. The package has `exports` and `bin` entries, so it can be installed from GitHub and run with `npx`. It is still not published to npm.
- `docs/index.html` is an interactive console: seven recorded runs on a track diagram, and a receipt verifier that runs in the browser.
- `rail.revoke` and `POST /v0/actions/{action_id}/revoke` withdraw one action before it executes and release its recourse.

### Fixed

- A plan no longer ends as `unwound` when a step that closed earlier, as compensated or disputed, left its effect in place. It ends as `unwind_incomplete` and lists those steps.
- Halting a plan now revokes every waiting step even if the connector fails to release one reservation. Before, the halt stopped there and left later steps permitted.
- A dry run that finishes after the permit is refused. Before, it produced a bundle that failed its own verification.
- A `requireSimulation` value that is not boolean is refused. Before, a value such as `"yes"` turned the check off.
- The MCP gateway now implements revision 2026-07-28, which it already advertised: `server/discover`, per-request `_meta`, result types, cache hints, and header checks over HTTP. `initialize` negotiates only the handshake revisions, 2025-11-25 and 2025-06-18.
- A gated MCP call that waited past its expiry is proposed again. Before, it returned the same expired action until the gateway restarted.
- Repeating a finished MCP call returns its recorded result with `replayed: true`. Before, it returned `ACTION_EXISTS` or `IDEMPOTENCY_CONFLICT`.
- An MCP call whose connector fails after execution is reported as open, and repeating it finishes the case with the reserved remedy.
- The MCP gateway frees the rail's action capacity when a proposal expires without a decision.
- An MCP call refused between authorization and execution releases its recourse at once.
- The sidecar answers a duplicate proposal with 409. Before, it answered 400.
- Source links in the architecture atlas work when the page is hosted.

### Command line and reviews

- List open issues needing an owner with `case queue --unassigned`, separately from personal tasks.

- Compare the case queue with a recorded revision and list the next steps for an operator label.

- Compare synthetic plan outcomes step by step with `demo plan --compare` and filter the exercise catalog by exact `--fault` label.

- `recovery-preflight link` now reports when freshness was checked and how many milliseconds remained on the drill at that instant.

- `demo find duplicate refund` now includes the preflight reversal drill alongside the refund execution example.

- `demo plan --commit --json` now returns `null` for `comments_before_halt` because the committed plan never halts.

- `demo find --scenario` limits results to one named scenario, even when other descriptions mention its name.

- `demo find --result` filters by exact result label, alone or alongside free-text search terms.

- `demo find` lists the unwind and commit plan modes with runnable commands and expected comment counts in JSON.

- Text output for refund, inventory and ticket demos shows recourse reservations, recourse status checks and remedy status checks alongside execution counts.

- CLI help and typo suggestions now list only the assurance modes that run the refund, inventory and ticket demos.

- Markdown reviews now identify the CLI's public demo default without claiming the reader supplied a file. Direct library reports describe the caller's inputs.

- Bundle timelines show whether lifecycle semantics were replayed and point receipt readers to the original audit bundle.

- Recovery batch results show which checks failed in each verified drill, including repeated files.

- Recovery comparisons show each drill's qualification and failed checks, including failures shared by both drills.

- Bundle comparisons show each side's verification scope and attention reasons even when the files match.

- Comparing a settlement bundle with a recovery drill now identifies the file of the wrong type for the selected command.

- Bundle and recovery comparisons identify which input could not be read or did not match its recorded digest.

- Comparing saved recovery drills now identifies which side failed the time check and the instant used for the comparison.

- Recovery batches distinguish a drill dated after the review instant from one that has already expired. Both still fail the time check with the existing code.

- Drill reviews and comparisons distinguish a missing checkpoint from a recorded checkpoint that fails the integrity check.

- Recovery comparisons and batches retain the verification instant and remaining validity of each verified drill. Omitting the instant leaves these values null.

- Recovery batches count distinct actions and withhold conflicting attestations from qualification totals. Comparing drills now identifies changed checks even if the qualification stays the same.

- Settlement batch reports now count distinct verified actions by outcome and list conflicting actions separately from file-level counts.

- Preview a replacement scan against the pinned open case, inspect counted submissions and exception changes, then confirm the retained plan before appending a native scan revision.

- Receive an intact reviewed handoff and original owner envelope on a later archive. Reproduce the historical withdrawal evidence and adopted gap packet, verify the later originals, and publish a new baseline only for a verified extension.

- Verify the evidence for every proposed withdrawal before recording adoption. Owners can bind their decision to the checked review and issue a compatible receipt after the candidate and historical originals pass fresh verification.

- Verify the evidence immediately before and after one accepted withdrawal. A pinned audit names the raw transition and checks both historical inventories and active approval documents, including intermediate withdrawals between equal endpoint counts.

- Recover a missing v1 adoption receipt from its independently pinned index and decision. Reverify original bundles and active approval documents for both historical heads, then publish only on an exact receipt digest match.

- Replay a pinned index of consecutive owner decisions across withdrawals. Check every shared case head and gap-packet digest, then verify the current originals before publishing a gap packet or recording a fresh adoption.

- Bind an independently pinned human adoption or refusal to the exact withdrawal events in a verified closeout. A later handoff checks the earlier receipt and applies fresh withdrawal and evidence checks beyond the adopted head.

- Assess a later same-series handoff with three independent pins. Replay the exact prior prefix, verify current evidence, and distinguish improved coverage from withdrawn requirements, including temporary withdrawals between the two endpoint scans. Publish a new packet only for a verified extension.

- Save a path-free, digest-pinned closeout gap packet identifying exact missing bundle quantities, ancestry heads, source alternatives and supporting documents for active approvals.
- Recheck repaired handoffs against fresh local evidence, showing cleared, improved, unchanged, worsened and new deficits. Operator decisions and scope limits stay visible in the packet.

## [2.1.0] - 2026-11-30

- Verify originals against the selected scan in a pinned V2 archive, under the registered verifier trust policy. Review missing, substituted, extra or invalid originals, retained receipt commitments and the distinction between historical matches and current coverage.
- Check predecessor heads and exact source artifacts when auditing successor cases. Operators can distinguish a matching receipt in a different projection from the original source recorded by the predecessor.
- Refuse case publication inside an existing journal, including aliased parent paths. Previously a nested export or successor could report success while leaving its source journal unreadable. Recover such cases to a separate archive with an independent head pin and retain every companion file.

## [2.0.0] - 2026-11-30

### Offline operator closeout

- Freeze an expected manifest and verifier key profile in an operator case. Rescan local signed evidence against those expectations and identify new, changed and cleared exceptions.
- Assign defects for correction and review attention exceptions with supporting evidence digests and a separate reviewer's decision. Restarts restore owners, proposals and outcomes. A change in the affected action's verified evidence returns its disposition to review.
- Require clean reconciliation and completed reviews to close a case. Reopen explicitly when fresh evidence arrives. Keep competing signed receipt commitments across scans and linked successors.
- Replay a bounded hash-linked history, detect stale/concurrent updates, and export or restore under an independent head pin. Existing manifests, bundles and one-shot checks remain compatible. [Migration and CLI walkthrough](docs/operator-closeout.md).

### Added

- Accept a signed `AuthorizationDecision` (`consequence-rail/authorization-decision/v0.1`) on `authorize`. An authorizer key, never the rail's key, signs one decision over one exact action digest with a lifetime of at most one day. The rail verifies it against a separate `authorizer` trust role, records an `AUTHORIZATION_DECISION_ACCEPTED` event, and reports `authorization_decision_digest` and `authorizer_key_id` on the action view. `requireSignedAuthorization` on the rail, and `--require-signed-authorization` on the sidecar, refuse the unsigned claim with `AUTHORIZATION_SIGNATURE_REQUIRED`, so the agent that proposes an action cannot also approve it. Trusted-keys files gain an optional `authorizer` role that leaves existing `trust_config_digest` values unchanged.
- Open the action catalog beyond the three demo types. A rail operator registers an `ActionClass` (`spec/schemas/action-class.schema.json`) with `actionClasses`; it closes the parameters (string, integer or boolean), fixes the remedy scope field, the remedy kinds and the parameter the scope must cover, and lists evidence facts that must equal parameters. Proposals for a registered class use `consequence-rail/action-proposal/v0.3` and settle into settlement bundle and receipt v0.3. The proposal repeats the class's `recourse_scope` and `evidence_plan.parameter_bindings`, so the offline verifier checks coverage and bindings without the registry. A proposal for an unregistered class fails with `ACTION_CLASS_UNREGISTERED` (HTTP 422), and evidence that contradicts a bound parameter fails with `EVIDENCE_BINDING_MISMATCH`. The capability document adds `action-classes/v0.3` and `registered_action_types`. The published v0.1 and v0.2 schemas are unchanged.
- Add a non-money example: `crctl demo ticket` posts one comment on a synthetic support ticket through the registered `demo.ticket.comment/v1` class, and its reserved remedy deletes only the duplicate comment the action created. It runs the same ten faults as the inventory demo, so the matrix now has 41 cases.
- Add an MCP front door. `node ./cmd/mcp.js` serves MCP over stdio in front of the synthetic ticket connector, and `createMcpHttpServer` serves it over Streamable HTTP. Read-only tools pass through; every other tool must be gated by a registered action class, and a gated `tools/call` runs propose, signed authorize, reserve, permit, execute, verify and the reserved remedy, then returns the outcome and receipt digest. The first call returns `authorization_required` with the action digest unless an operator policy hook decides; the caller may attach only a signed decision under `_meta["consequence-rail/authorization"]`. The HTTP transport is an OAuth protected resource: RFC 9728 metadata, `401` with `resource_metadata` without a valid token, and `403 insufficient_scope` step-up from `rail.tools.read` to `rail.tools.gated` for gated calls. It also refuses unlisted browser origins. Token validation is the operator's hook.
- Add plans for mid-flight control. `openPlan`, `haltPlan`, `unwindPlan`, `commitPlan` and `inspectPlan` group v0.3 actions that carry an optional `plan` (`plan_id`, `step`, `unwind_postcondition`). A satisfied step is held with its recourse reserved until the plan ends. Halting is a kill switch: waiting steps move to `REVOKED` with reason `PLAN_HALTED` and every further step fails with `PLAN_HALTED`. Unwinding visits held steps from last to first through the new `SATISFIED -> UNWIND_DUE -> REMEDIATING` path, verifies each undo against its unwind postcondition (`post-unwind` evidence), and stops at the first undo that does not verify. The plan keeps its own signed event chain. The offline verifier checks unwound lifecycles and now ranks an unresolved state above `SATISFIED` when deriving the outcome. `crctl demo plan [--commit]` shows both paths.
- Bind simulation evidence into the permit. `rail.simulate(actionId)` asks the connector for a signed `SimulationResult` (`consequence-rail/simulation-result/v0.1`) of the exact v0.3 action while it is `RECOURSE_RESERVED`, and accepts it only from a trusted connector key when it is fresh, complete and keeps the parameter bindings. The permit then becomes ActionPermit v0.2 with `simulation_digest`; a dry run that predicts a breach blocks it with `SIMULATION_PREDICTS_BREACH`, and `requireSimulation` makes a dry run mandatory for v0.3 permits. After execution a `SIMULATION_COMPARED` event lists the postcondition paths where the real effect diverged from the prediction. Audit bundles v0.3 carry `simulation_result`, and the verifier reports `semantics.simulation` with the divergence. The ticket demo, plan demo and MCP gateway now dry-run every gated action.
- Make the single-use permit single-use across processes. A permit ledger (`permitLedger`) records each permit `jti` with an atomic consume before the action moves to `EXECUTING` and before the connector call; a second consume fails with `PERMIT_USED` and the connector is not called. `MemoryPermitLedger` is the default; `FilePermitLedger` claims each `jti` with an exclusive file create, so rail processes that share its directory cannot both spend one permit, and `prune` removes expired entries. A connector may also keep its own lease through `consumePermit`; the synthetic ticket connector does.
- Link an AP2 Payment Mandate. A v0.3 proposal may carry `mandate_reference` (`profile` `sha256-terminal-compact-jws`, `mandate_id`, `mandate_digest`). It is part of the action digest, and SettlementReceipt v0.3 copies it as signed `mandate_reference`, so the receipt and an AP2 Payment Receipt under the same profile carry the same digest. The verifier refuses a receipt whose mandate reference differs from the audit proposal's. The rail does not verify the mandate itself.
- Add `FileEventStore`, a durable event store: one append-only JSON Lines file per action or plan, each event fsynced and cut back on a failed write, every chain and signature checked on open (`EVENT_LOG_CORRUPT`), and an exclusive lock per directory (`EVENT_LOG_LOCKED`) released by `close()`. A rail refuses to propose an action or open a plan whose stream already holds history from an earlier run, so a restart cannot repeat an action.

### Improvements

- Browse the offline architecture atlas, trace dependencies through admission, recovery and settlement, inspect source references and bookmark individual views.
- Find synthetic exercises by scenario, outcome, qualification or purpose with `demo find`. Summarize matrix checks by scenario and retain failure details with `demo matrix --summary`.

- The next release reports per-code failure counts for both offline batch verification commands. Their shared path validator now checks the 64-file boundary before traversing inputs and rejects invalid entries without copying arbitrary objects.

- Summarize recovery batch qualification, distinct bundles and checked versus unchecked freshness separately from artifact verification; counts include verified files only and do not grant admission.

### Fixed

- Check the irreversible demo's refusal code when grading the scenario matrix. A different failure that also refused admission previously passed this check.

- Create exported artifact files with owner-only permissions on POSIX, including under permissive process umasks, without changing atomic no-overwrite publication.

- Name every demo subcommand in the unknown demo scenario error. `crctl demo <unknown>` listed only the four fixtures and omitted `list`, `find` and `matrix`, unlike the missing-scenario error.

- Give the scenario matrix CLI test a 60 second child timeout. Under the parallel suite on a 4-core runner the 31-fixture run passed the 5 second default, was killed, and failed the test with a null exit status.

- Report recovery evidence example usage errors as one plain line with exit status 1 where a missing argument or an existing destination previously printed a stack trace. A missing parent directory is named in the same way. The example now creates its directory and files owner-only on POSIX, like the CLI's artifact exports.

## [0.4.0] - 2026-10-30

This release adds capabilities without changing artifacts. There is no
`schema_version`, signature or canonical-byte change, the pinned default
artifact hashes are unchanged, and bundles and drills written by 0.3.0 still
verify. One new, independently versioned identifier is added:
`consequence-rail/trusted-keys/v0.1`.

### Added

- `createSigner({ keyId, privateKey })` builds a frozen rail or recovery signer
  from an operator's own Ed25519 private `KeyObject` or unencrypted PKCS#8 PEM,
  with the derived public key and SPKI PEM. The demo signer factories remain
  for reproducible tests.
- `crctl --trusted-keys <file>` verifies artifacts signed by your own keys. It
  is accepted by `bundle verify`, `verify-many`, `timeline`, `review`,
  `receipt`, `evidence`, `timing` and `compare`, and by `recovery-preflight
  verify`, `review`, `compare`, `link` and `verify-many`. The file uses the new,
  independently versioned `consequence-rail/trusted-keys/v0.1` format
  (`spec/schemas/trusted-keys.schema.json`) with optional `rail`, `connector`
  and `recovery` roles of up to 32 Ed25519 public keys each. It is loaded
  through the bounded artifact loader and validated before any artifact is
  read; private-key PEMs, non-Ed25519 keys, repeated key IDs and unknown fields
  are refused with `TRUST_CONFIG_INVALID`. Under the flag only the listed keys
  are trusted, and outputs report `trust_profile: caller_supplied_keys` with a
  `trust_config_digest` that is stable across member order, entry order,
  whitespace and PEM line endings. Without the flag every output is unchanged.
- `crctl trust demo [--out <new-file>]` prints the public demonstration keys as
  a trusted-keys file, as a template and as the explicit way to trust them.
- `src/trust-config.js` exports `parseTrustedKeys`, `loadTrustedKeysFile` and
  `demoTrustConfig` for library callers.
- `crctl --expect-checkpoint <event_count>:<event_chain_head>` checks a bundle
  against a chain head recorded during the lifecycle, from any lifecycle
  response or `GET /v0/actions/{id}`. The bundle passes only if its event at
  that position has exactly that hash; otherwise the command fails with
  `CHECKPOINT_MISMATCH`. A history rewritten and re-signed with the rail key
  previously passed `bundle verify`, lifecycle semantics included; it now fails
  when the rewrite touches any of the first `event_count` events. Events after
  the checkpoint are not covered, so only a checkpoint recorded from the final
  lifecycle response pins the outcome. `bundle verify`,
  `timeline`, `review`, `receipt`, `evidence` and `timing` accept the flag;
  JSON output gains a `checkpoint` object and text output a `checkpoint:` line,
  a malformed value is a usage error raised before any file is read, and
  `bundle receipt` writes nothing on a mismatch. `src/verify.js` exports
  `parseChainCheckpoint` and `verifyChainCheckpoint`. No checkpoint service is
  provided, and the check is only as strong as the place the checkpoint is
  kept.
- `crctl bundle verify` and `bundle verify-many` accept
  `--allow-receipt-profile`. Both commands demand the audit profile, so the
  receipt profile that the sidecar and library export by default, and that is
  meant for sharing, could not be batch-verified or gated with
  `--require-outcome`. Under the flag, receipt bundles get the full integrity
  path (signatures, chain, the outcome, close-time and signed action-type
  bindings) and audit bundles keep full lifecycle semantics. Results add
  `profile` and `verification_scope`; receipt results add `limitations`
  stating that lifecycle semantics were not replayed and that
  `action.resource_id_digest` is not bound to signed data in that profile;
  `verify-many` adds `profile_counts`. Without the flag both commands are
  unchanged. `src/verify.js` exports `verifySettlementArtifact`,
  `settlementProfileFields` and `RECEIPT_PROFILE_LIMITATIONS`, and
  `verifyArtifactFiles` accepts `allowReceiptProfile`.
- The sidecar can verify the bundle it exports by default.
  `POST /v0/bundles/verify?allow_receipt_profile=true` accepts a
  receipt-profile bundle, such as the default `GET /v0/actions/{id}/bundle`
  export that the endpoint previously refused with `SEMANTIC_INVALID`, with
  integrity-only verification, and adds `profile`, `verification_scope` and
  receipt `limitations` to the response. Any other value or a repeated
  parameter is refused with `REQUEST_INVALID` before the body is read.
  `rail --trusted-keys <file>` makes that endpoint trust a trusted-keys file's
  rail and connector keys instead of the demo keys, as its OpenAPI summary
  promised; the file is checked before the sidecar binds, and a second stdout
  line after the listening line names its `trust_config_digest`. The sidecar
  still signs its own lifecycle artifacts with the demo keys.
  `createReferenceServer` accepts the same trust as `bundleTrust`. The OpenAPI
  document declares the parameter and the opt-in response fields. Without the
  flag and the parameter every response, error and startup line is unchanged.

### Fixed

- `ConsequenceRail` and `runRecoveryPreflight` now check the signer when they
  are constructed or called. A signer without `publicKeyPem`, such as one built
  directly from `node:crypto`, closed an action with a signed receipt and then
  failed `exportBundle` with `CANONICALIZATION_FAILED`, so that settlement could
  never be exported. Missing public halves are now derived. A signer whose
  public key contradicts its private key, a non-Ed25519 key, or an empty or
  non-string `kid` is refused with `CONFIG_INVALID` (or
  `RECOVERY_CONFIG_INVALID`) before any event is appended or any drill runs;
  a mismatched signer previously failed only at execute, after a reservation
  and permit existed. Every matching signer that 0.3.0 accepted still works:
  `publicKey` may be any `node:crypto` key input, including DER, JWK, a PEM
  `Buffer` or the private key, a `kid` may contain control characters, and
  `publicKeyPem` may carry surrounding whitespace and is still exported
  verbatim. Errors never include key material. Demo signers and the pinned
  default artifact hashes are unchanged.
- CLI artifact and report output is staged before atomic, no-overwrite
  publication. A partial write failure no longer leaves a truncated destination
  that blocks retrying the export. Existing files and symlinks are still refused.
- Integrity verification binds a settlement bundle's unsigned
  `action.action_type` to the signed `ACTION_PROPOSED` event, for every profile.
  A receipt-profile bundle relabeled with another action type that uses the
  same remedy scope field previously verified, and `bundle review` and
  `bundle compare` reported the substituted action class. It is now
  `BUNDLE_TAMPERED`. Every bundle produced by 0.1.0 through 0.3.0 already
  satisfies the binding; there is no signature or canonical-byte change.
- `rail --port 80` refused every request with `HOST_INVALID`. URL parsing drops
  the default port, so neither `Host: 127.0.0.1` nor `Host: 127.0.0.1:80`
  matched the bound port. A Host without a port now means port 80; every other
  Host check is unchanged.
- `crctl` answered `--help`, `-h` or `--version` found after `--` with help or
  the version and exit status 0, so `crctl bundle verify -- "$file"` passed
  without reading a file with one of those names. Arguments after `--` are now
  always positional.
- `crctl recovery-preflight review` usage errors for a missing or extra file
  argument named the `verify` command.

## [0.3.0] - 2026-10-09

This release changes observable behavior, so the minor version moves. There is
no `schema_version`, signature or canonical-byte change for artifacts this
repository produces, and the pinned default artifact hashes are unchanged.

### Added

- `crctl --version` and `rail --version` print `consequence-rail <version>`, and
  both help headers show the version. The version is read from `package.json`.
- `GET /.well-known/consequence-rail` reports `implementation_version`, declared
  in OpenAPI. `protocol_version` stays `v0.1`.
- Every crctl value flag accepts the `--name=value` form, and `--expect-digest`
  and `--expect-other-digest` accept a digest that begins with `-`.
- `scripts/check.js` gates version consistency across `package.json`, the
  OpenAPI `info.version`, README, `docs/release-status.md`, the top released
  CHANGELOG heading and, in tag builds, the tag.
- `scripts/release-notes.js` prints one release's CHANGELOG section, and
  `.github/workflows/release.yml` verifies a pushed `vX.Y.Z` tag on every
  supported platform and publishes a GitHub Release from that section.
- Dependabot updates for GitHub Actions and CodeQL analysis of the JavaScript
  sources and workflows.
- A test that runs the README's expected-output examples against real crctl
  output.
- Portable proposal vectors cover types and closed fields in both proposal
  versions, with an HTTP refusal regression. Release and parser-boundary documents
  now describe the current source version, connectors, and duplicate-key handling.
- Proposal vectors gain an optional live-boundary `code` field and `eq` value
  rows.

### Changed

- An `eq` postcondition value must be a string, finite number, boolean or
  `null`. Arrays and objects, which strict equality can never match, are refused
  with `POSTCONDITION_INVALID` at admission (HTTP 400) and `BUNDLE_TAMPERED`
  offline, for both proposal versions.
- A breach under an `escalate` reservation now closes `disputed` through
  `REVIEW_REQUIRED` with reason `REMEDY_REQUIRES_CHILD_ACTION`, instead of
  throwing from `remediate()` and waiting in `REMEDY_DUE` until the reservation
  expired. HTTP `remediate` returns 200. The reservation stays `active` for the
  operator's child action.
- Integrity verification binds the receipt outcome and
  `configured_postcondition_result` to the terminal `CLOSED` event for every
  bundle profile, and binds a receipt-profile receipt's `closed_at` to that
  event's recorded time: no earlier, and at most 1000 ms later. The window
  keeps receipts from 0.2.20 and earlier verifying: they took `closed_at` from
  a second clock read, so under the sidecar's system clock it can trail the
  event by a millisecond or more. A contradicting receipt is
  `BUNDLE_TAMPERED`. Audit bundles keep the exact `SEMANTIC_INVALID` close-time
  check.
- A malformed `--at` is `USAGE_INVALID` before any artifact is read. The library
  reports `VERIFICATION_TIME_INVALID`, and `verifyRecoveryFiles` fails once
  instead of marking every drill invalid.
- HTTP `execute` accepts only `fault`. The library-only `proposalOverride` is
  refused with `SCHEMA_INVALID` (422) before the rail is called.
- `rail` accepts only plain decimal ports for `--port` and
  `CONSEQUENCE_RAIL_PORT`, so hex, exponent, padded, signed, fractional and empty
  values are refused.
- OpenAPI declares 422 for authorize, permit, verify-outcome, remediate and
  reconcile-remedy, and its `info.version` follows the package version.
- crctl help lists the inventory demo faults.
- CHANGELOG follows Keep a Changelog, with a version heading for every release
  since 0.1.0.

### Fixed

- Evidence that omits a postcondition fact (`EVIDENCE_FACT_MISSING`), or that is
  too large to sign once evaluated (`EVIDENCE_UNREPRESENTABLE`), closes
  `disputed` instead of stranding the action in `VERIFYING` or
  `REMEDY_VERIFYING` with no receipt. Offline semantic verification reports
  such evidence as `SEMANTIC_INVALID`.
- crctl no longer refuses a digest pin that begins with `-`, which about 1
  digest in 64 does.
- `rail --help` no longer ends with a stray quote and no final newline.
- The test suite passes from any working directory.
- SECURITY.md and `docs/architecture.md` no longer contradict the code on
  duplicate JSON members, the synthetic connectors and unknown final recourse.
  The pull request template no longer carries issue-template front matter, and
  the recovery walkthrough output directory is ignored and excluded from the
  integrity scan.
- Refund currency must be a string at both live proposal admission and offline
  bundle-shape validation. A one-element array can no longer pass through regular
  expression coercion. Existing string currencies and artifact bytes are unchanged.
- A settlement receipt's `closed_at` is now the `recorded_at` of the terminal
  `CLOSED` event instead of a second clock read, so the two always agree even
  when the clock advances while the receipt is built.

### Security

- Evidence evaluation fails closed: evidence the rail cannot evaluate or sign
  closes the action `disputed` and never starts a remedy.

## [0.2.20] - 2026-09-28

### Early refusals close a declared unread body (28-09-2026)

- A request that declares a body and is refused before that body is read now
  gets the response and then a socket close. That includes method-not-allowed,
  an unknown route, an invalid action id, a busy server, a rate limit, and a
  rejected host or origin.
- Previously only a refusal inside the body reader closed the socket. A client
  could hold the connection open by withholding a body the sidecar had already
  rejected for another reason.
- A body that is fully read still leaves the socket reusable. No schema,
  signature, or canonical-byte change.

## [0.2.19] - 2026-09-28

### Insufficient inventory is a confirmed failure (28-09-2026)

- When the inventory connector refuses an allocation before creating one, the
  rail now records `FAILED`, releases the reservation, and rethrows
  `INVENTORY_INSUFFICIENT`.
- That refusal was caught by the ambiguous-execution path. The action stayed
  `UNKNOWN`, reconciliation could not find an effect, and close recorded a
  disputed receipt while the unused reservation stayed active.
- An idempotency conflict is still `FAILED` for the same reason: the connector
  raised it before an effect. A lost response remains ambiguous. No schema,
  signature, or canonical-byte change.

## [0.2.18] - 2026-09-28

### Inventory allocation rejects a non-positive quantity (28-09-2026)

- `createAllocation` now refuses a quantity that is not a positive safe integer,
  before it changes on-hand stock or records an allocation.
- A negative quantity previously passed the `quantity > available` check and
  increased stock by that amount. `NaN` did the same comparison and stored
  `NaN` as the on-hand balance.
- No schema, signature, or canonical-byte change.

## [0.2.17] - 2026-09-28

### Refund execution rejects a non-positive amount (28-09-2026)

- The refund connector now refuses to create a refund unless `amount_minor`
  is a positive safe integer. The refusal happens before any refund is stored.
- `execute` previously stored a zero or negative amount, and a non-finite
  amount was stored and then failed while the execution was remembered, leaving
  the refund in place without a cached result.
- The measured connector digest changed, and the conformance recovery contract
  pins the new value. No schema, receipt format, or canonical-byte change.

## [0.2.16] - 2026-09-28

### Recovery contracts bound the attestation age (28-09-2026)

- `max_attestation_age_seconds` must now be a safe integer from 1 through the
  same duration limit as an evidence plan, `floor(Number.MAX_SAFE_INTEGER / 1000)`.
- The field previously accepted any positive `Number.isInteger` value, including
  `2^53` and `1e20`. Multiplying those by 1000 is not an exact millisecond
  count, so the derived attestation expiry was not the age the contract named.
- No schema, signature, or canonical-byte change.

## [0.2.15] - 2026-09-28

### Semantic verification binds evidence currency and SKU to the proposal (28-09-2026)

- An audit bundle is now `SEMANTIC_INVALID` when refund evidence reports a
  different currency than the proposal, or when allocation evidence reports a
  different SKU.
- The rail's observer copies those fields from the proposal. The verifier
  checked the resource id and re-ran the postcondition, which does not mention
  currency or SKU, so a USD refund could be settled on EUR evidence and an
  allocation of `sku_demo_1` could be settled on another SKU.
- No schema, signature, or canonical-byte change.

## [0.2.14] - 2026-09-28

### Semantic verification binds the receipt close time to the terminal event (28-09-2026)

- An audit bundle is now `SEMANTIC_INVALID` when `settlement_receipt.closed_at`
  is not the `recorded_at` of the terminal `CLOSED` event.
- The rail writes both from the same clock read. The verifier checked the
  chain ended in `CLOSED` and that the receipt signature was valid, so a
  re-signed receipt could claim the action closed a year later.
- No schema, signature, or canonical-byte change.

## [0.2.13] - 2026-09-28

### Semantic verification binds the permit window to the proposal (28-09-2026)

- An audit bundle is now `SEMANTIC_INVALID` when the permit expires at a
  different instant than the proposal, or when the permit was issued before
  the proposal was requested.
- The rail copies `proposal.expires_at` onto the permit and will not issue a
  permit outside that window. The verifier only checked that execution fell
  inside whatever window the permit itself declared, so a longer permit or an
  earlier issue time still verified.
- Execution at `issued_at` remains inside the window, and execution at
  `expires_at` remains outside it. No schema, signature, or canonical-byte change.

## [0.2.12] - 2026-09-28

### Semantic verification requires the reserved scope to cover the proposal (28-09-2026)

- An audit bundle whose reservation or connector commitment is scoped below
  the proposed refund amount or allocation quantity is now `SEMANTIC_INVALID`.
- The rail already refuses that reservation at admission. The verifier only
  checked that the commitment and reservation named the same scope field, so
  a re-signed bundle could settle a 12000 refund under a scope of 1.
- No schema, signature, or canonical-byte change.

## [0.2.11] - 2026-09-28

### HTTP requests reject duplicate JSON members (28-09-2026)

- The reference server now parses request bodies with the same duplicate-member
  rejection artifact files already use. A repeated object key, including one
  written with a different escape sequence, is `JSON_DUPLICATE_KEY`.
- `JSON.parse` kept the last value, so a proposal could carry two amounts and
  the sidecar would admit whichever came last.
- No schema, signature, or canonical-byte change.

## [0.2.10] - 2026-09-28

### Early HTTP refusals close the unread body candidate (28-09-2026)

- A request refused before its body is read now gets the response and then
  a socket close. That covers an unsupported content encoding, an invalid
  content length, an unsupported media type, and a body on a route that
  does not accept one.
- Previously only an oversized declared length closed the socket. The other
  refusals left the client able to hold the connection open by not sending
  the body the sidecar had already rejected.
- No schema, signature, or canonical-byte change.

## [0.2.9] - 2026-09-28

### Recovery link checks the proposal scope candidate (28-09-2026)

- `linkRecovery` now compares a drill's scope with the audit proposal:
  connector, resource type, assurance mode, and the parameter, postcondition,
  and evidence-plan digests. `bindings_match` is false when any of those
  differ.
- Previously a drill could name the settlement's action digest and still
  carry a parameters digest for a different payload. The report said the
  bindings matched. Live admission already rejects that drill.
- A receipt profile has no proposal, so those scope fields stay unchecked.
  No schema, signature, or canonical-byte change.

## [0.2.8] - 2026-09-28

### Execution at permit expiry is outside the window candidate (28-09-2026)

- Semantic verification now rejects an execution whose recorded time is the
  permit's `expires_at`. The rail already treats that instant as expired
  (`isExpired` is true when the clock is equal to the expiry).
- The verifier previously used an inclusive upper bound, so a signed bundle
  could show an execution that the reference rail would have refused.
- Execution at `issued_at` is still accepted. No schema, signature, or
  canonical-byte change.

## [0.2.7] - 2026-09-28

### Idempotency keys are bound to one action candidate (28-09-2026)

- Reusing an execution or remedy idempotency key for a different proposal is
  now `IDEMPOTENCY_CONFLICT`. The same proposal still replays the stored
  result. The rail records execution conflicts as `FAILED` and releases
  recourse, and records remedy conflicts as disputed, instead of treating
  the refusal as an ambiguous timeout and adopting the other action's result.
- Previously both connectors returned the cached result for the key alone.
  A second action with the same key was reported executed, or a second
  remedy was reported remediated, without performing that action.
- The measured refund-connector digest changed, and the conformance recovery
  contract pins the new value. No schema, receipt format, or canonical-byte
  change.

## [0.2.6] - 2026-09-28

### Recovery trace notes must be an array candidate (28-09-2026)

- `verifyRecoveryPreflight` now rejects a drill trace whose `notes` field is
  not an array of strings, with `RECOVERY_BUNDLE_INVALID`.
- A string, `null`, or object in that field threw `TypeError` from
  `notes.every` before the trace digest was checked. Callers reported an
  internal failure instead of a rejected bundle.
- No schema, signature, or canonical-byte change.

## [0.2.5] - 2026-09-28

### Refund recourse requires a refund action candidate (28-09-2026)

- The refund connector now refuses to reserve `void-duplicate-refund` unless
  the proposal action type is `demo.refund.issue/v1` and both the requested
  scope and the proposal amount are safe integers.
- An email proposal aimed at this connector previously reserved a refund
  remedy. The amount check compared the request with `undefined` and passed,
  so the connector signed an active commitment for an action it cannot refund.
- The measured connector digest changed, and the conformance recovery
  contract pins the new value. No schema, receipt format, or canonical-byte
  change.

## [0.2.4] - 2026-09-28

### Refund remedy stays on its own action candidate (28-09-2026)

- A refund remedy now voids only an active refund created for that action's
  proposal idempotency key. When the action has a duplicate, the later of
  its own refunds is voided and its primary refund stays active.
- Previously the connector voided the last active refund on the order. A
  later refund from another action on the same order was voided instead, and
  the action's own duplicate stayed active.
- The measured refund-connector digest changed with that source, and the
  conformance recovery contract now pins the new digest. No schema, receipt
  format, or canonical-byte change.

## [0.2.3] - 2026-09-28

### Inventory remedy consumes its reservation candidate (28-09-2026)

- A successful inventory remedy now marks the connector reservation
  `consumed`, including when the remedy response is lost after the release
  commits.
- Previously the reservation stayed `active`, and closing a compensated
  allocation released it. The receipt then said `released`, which is the
  status of an unused reservation, even though the extra allocation had
  already been returned.
- The refund connector already recorded `consumed` for the same success path.
  Settled allocations that never start a remedy still release the reservation.
  No schema or canonical-byte change.

## [0.2.2] - 2026-09-28

### Receipt profile proposal exclusion candidate (28-09-2026)

- `verifyBundle` now rejects a `receipt` profile bundle that carries
  `action.proposal`, with `BUNDLE_TAMPERED`, the same way it already rejects one
  that carries raw `outcome_evidence`.
- The rail's own receipt export omits the proposal and `receiptBundle` deletes
  it, so no artifact this repository produces is affected. A bundle assembled
  elsewhere could carry the subject, parameters and evidence plan inside a file
  labelled `receipt`, and every downstream report still stated that the proposal
  was omitted.
- Tightening only. No schema, receipt format or CLI flag change, so the version
  goes to 0.2.2.

## [0.2.1] - 2026-09-28

### Canonical key order candidate (28-09-2026)

- `canonicalJson` now emits object keys in the UTF-16 code unit order that
  `spec/model.md` documents, instead of handing the sorted copy to
  `JSON.stringify` and letting it re-sort array-index-like keys (`"0"`, `"1"`,
  `"10"`) into ascending numeric order.
- Same input, different key order and different process still produce identical
  bytes, as before. The change is that the bytes now equal the documented
  profile, so an independent implementation of that profile computes the same
  digests and the same signed payloads.
- Canonical bytes change for any object that has an array-index-like own key.
  Artifacts produced by this repository contain none, so existing signatures and
  receipt digests are unchanged; a third-party artifact with such a key changes
  digest. This is the receipt format changing, so the version goes to 0.2.1.
- Leaf encoding is still delegated to `JSON.stringify`, so string escaping and
  number formatting are byte-identical. No validation rule is relaxed.

### Irreversible scenario refusal cause candidate (28-09-2026)

- `runIrreversibleDemo` now sends a complete recourse request, so the refusal
  comes from the connector capability gate the scenario describes rather than
  from a missing request field, and reports the refusal `detail` so the stated
  reason is checkable.
- `crctl demo irreversible` prints the new `detail` line.
- The refusal code stays `RECOURSE_INVALID`; the scenario catalogue, matrix and
  `admitted: false` expectation are unchanged. No schema or receipt change.

### State machine spec sync check candidate (28-09-2026)

- Add a conformance test that parses the fenced transition table in
  `spec/state-machine.md` and requires it to list exactly the transitions in
  `ALLOWED_TRANSITIONS`, with no edge in either direction and no duplicates.
- Test only. No runtime, schema, receipt or CLI change.

### OpenAPI boundary response coverage candidate (28-09-2026)

- Every operation in `api/openapi.json` now declares the boundary statuses the
  reference server can return before route-specific processing: 400, 403, 413,
  415, 429, 500 and 503, plus 404 and 409 where the route can reach them.
- The document already described those statuses in `info.description` but
  declared none of them per operation.
- Add a test that asserts each boundary status is declared on every operation
  and that the statuses the server actually returns for a rejected request are
  declared for that route.
- Documentation and test only. No server, schema or CLI behaviour change.

### Event chain action binding candidate (28-09-2026)

- `verifyEventChain` now requires every event in a chain to carry the same
  `action_id` and reports `BUNDLE_TAMPERED` when it does not.
- Previously only sequence and `previous_hash` linkage were checked, so a
  locally consistent chain assembled from two actions verified as one history.
- No schema, receipt format or CLI change. Already-signed v0.1 event chains are
  unaffected because the rail always records one action per chain.

### Action proposal version narrowing enforcement candidate (28-09-2026)

- The rail and the offline bundle validator now enforce the published
  `ActionProposal.action_type` enum per schema version. Allocation is a
  v0.1-only action type, matching
  `spec/schemas/action-proposal-v0.2.schema.json`.
- Previously both admitted allocation under v0.2, so the rail could sign and
  the verifier could accept a v0.2 settlement bundle carrying an action type
  the published v0.2 proposal schema rejects.
- No schema, receipt format or CLI change. Existing v0.1 allocation artifacts are
  unaffected.

### Remedy scope field single source candidate (28-09-2026)

- `validateSettlementBundle` and `verifySemantics` now call the existing
  `recourseScopeField` helper instead of repeating its action-type rule, so
  the producer and both verifiers select the remedy scope field from one
  definition.
- Internal refactor. No observable behaviour, schema, receipt or CLI change.

### Sidecar bind failure reporting candidate (28-09-2026)

- The sidecar now reports a listener that cannot bind through the same
  structured single-line error contract as a usage failure, with exit status 1,
  instead of an unhandled `error` event and a Node stack trace.
- Document the sidecar exit statuses in `rail --help`.
- No protocol, schema, receipt or verification behaviour changes.

### State machine spec sync candidate (28-09-2026)

- Record the `REMEDY_DUE -> REVIEW_REQUIRED` guard in the normative transition
  table and in the Remediation section of the artifact spec.
- The edge is taken when the reserved recourse has expired or the connector no
  longer reports the reservation as active, before any remedy invocation.
- No runtime behaviour, schema, CLI surface or receipt bytes change.

### Recovery evidence snapshot candidate (26-09-2026)

- Validate the complete recovery bundle's canonical JSON boundary before replay,
  including unsigned hints, hidden fields and aggregate resource limits.
- Prepare and freeze recovery evidence before recording acceptance, preventing
  rejected input from leaving an acceptance event without retained evidence and
  preserving the verified snapshot across event-store callbacks.
- Add an executable synthetic export, independent verification and permit-refusal
  walkthrough; clarify the existing `--at` CLI freshness option.
- Preserve signed artifact bytes, v0.1/v0.2 schemas, receipt/audit profiles and
  separately configured trust anchors. No live connectors are added.

### Offline review triage candidate (11-09-2026)

- Distinguish verified artifact integrity from settlement attention reasons.
- Locate failed evidence clauses by index without disclosing paths or values.
- Aggregate recorded state dwell and mark terminal duration as unknown.
- Compare evidence membership, action class and verification context.
- Explain effective recovery validity and its limiting signed constraints.
- Detect duplicate bundles and differing signed drills in recovery collections.
- Summarize settlement collection outcomes, assurance modes and attention.
- Add explicit expected-outcome and exact-qualified-drill CLI gates while keeping
  validity, freshness and execution authority separate.
- Export verified JSON and Markdown reviews through bounded exclusive file creation.
- Preserve protocol schemas, signed artifacts, reference runtime admission and
  demonstration-key trust boundaries. Recovery batch CLI now returns exit 1 for
  differing signed attestations for the same action, even when both verify.

### Offline review workflow candidate (10-09-2026)

- Project verified audit bundles into the existing receipt profile without raw
  proposal/evidence disclosure or changes to signed artifacts.
- Inspect evidence provenance and recorded lifecycle durations; retain explicit
  receipt-profile, clock, evidence-truth and no-execution limitations.
- Diagnose recovery drills, compare coverage, link exact settlement bindings and
  verify bounded drill collections with optional explicit freshness.
- Flag duplicate bundles and differing receipts for one action in batch review.
- Render safe Markdown reviews and pin every inspected or exported artifact.
- Preserve protocol versions, runtime gates, zero dependencies and synthetic-only
  examples. No production trust, admission or recovery guarantee is added.

### Unreleased corrective candidate

- Added verified metadata review, independently verified bundle comparison, bounded
  batch audit verification, and canonical digest pins for offline artifact review.
- Added a synthetic scenario catalog and a deterministic 31-case fault matrix with
  explicit no-replay, tamper detection, recovery-gate and isolation checks.
- Added explicit recovery freshness verification at a caller-selected timestamp.
- Bounded canonical traversal and artifact file reads, rejected cycles, hidden
  fields, invalid UTF-8 and duplicate JSON members, and detached signed inputs
  from caller-owned objects. Existing accepted artifact bytes remain compatible.

- Added opt-in ActionProposal, SettlementReceipt, and SettlementBundle v0.2 schemas that bound
  ordered `gte` and `lte` thresholds to finite JavaScript binary64 numbers.
  The v0.2 receipt signs its proposal schema version, and verification rejects
  bundle, receipt, or audit-proposal version substitution.
  Published v0.1 schema bytes and default v0.1 artifact hashes remain
  unchanged. Existing v0.1 `eq` and finite numeric ordered clauses remain
  compatible; non-numeric ordered thresholds or evidence now fail closed
  instead of using JavaScript coercion.
- The loopback sidecar now uses the host clock by default so current-time proposals are admissible, and accepts `--clock demo|system` plus `CONSEQUENCE_RAIL_PORT` / `CONSEQUENCE_RAIL_CLOCK` when flags are omitted.
- ActionProposal and RecourseReservation parsers now reject unsafe, non-integral, and overflow-scale duration values so evidence freshness and remedy-window arithmetic stay exact.
- HTTP sidecar failures now include a `request_id` (and the action id when the route named one). Unexpected exceptions are logged to stderr and returned as `INTERNAL_ERROR` instead of being swallowed as `REQUEST_INVALID`.
- CLI usage now rejects missing flag values, unknown commands and flags, and empty or unreadable JSON files; `crctl --help` lists valid faults and modes, and `rail --help` prints usage instead of starting the sidecar.
- JSON Schemas and OpenAPI now type digest and signature fields as the runtime's unpadded SHA-256 and Ed25519 base64url encodings, and the repository check rejects regressions.
- Connector observation failures now fail closed into a signed disputed receipt with bounded `EVIDENCE_UNAVAILABLE` or `REMEDY_EVIDENCE_UNAVAILABLE` diagnostics instead of stranding verification states.
- Added an offline `bundle timeline` verifier that reuses settlement-bundle integrity and audit-profile lifecycle semantics before emitting a metadata-only event timeline.
- Added Windows CI coverage for the supported Node.js matrix.
- Integrity verification now rejects settlement receipts whose technical claim or limitations overreach the protocol's bounded language, including receipt-profile bundles.
- Added tests that a recovery-gated rail refuses expired, review-compensated, and HTTP-submitted failed drills before permit or execution.

- New bounded synthetic inventory-allocation domain (`demo.inventory.allocate/v1`): a synthetic order allocation of a declared SKU quantity with a pre-reserved remedy that reverses only the allocation bound to the action. Inventory never goes negative, an allocation is never restored twice, another order's allocation is never released, and unknown outcomes reconcile instead of retrying. Available as `crctl demo inventory` and `runInventoryDemo`.
- The remedy scope field is now domain-specific: `max_quantity` for inventory allocations, `max_amount_minor` for refunds and email. Bundle validation, semantic verification, and the published schemas require exactly the scope field matching the action type, so no domain can pass as another.

## [0.2.0] - 2026-07-27

- Added Recovery Preflight contracts, trace-bound signed drill attestations
  and replayable drill bundles.
- Added a synthetic isolated adapter that exercises the existing refund remedy
  implementation without touching the live connector instance.
- Added exact, review, unqualified and locally untestable result classes.
- Added a policy-selectable Rail gate that refuses permit issuance without a
  current, trusted and coverage-matched exact-recovery qualification.
- Added negative controls for missing or corrupt checkpoints, absent faults,
  failed remedies, unsupported local fixtures, expiry, tampering and scope
  mismatch.
- Preserved the existing v0.1 permit and settlement-bundle formats. Recovery
  drill evidence remains a separately verifiable artifact in this release.
- Bound qualifications to the exact signed reservation, capability reference,
  connector commitment, measured recovery callables, measured adapter, and a
  precommitted checkpoint.
- Added registered live adapter-callable measurement and capture before drill
  execution, and made the process-wide preflight requirement non-downgradable.
- Removed caller-supplied outcome evidence and added exact nested runtime input
  validation.
- Hardened canonicalization against prototype-sensitive keys, exotic objects,
  accessors, and sparse arrays; postconditions now traverse own safe fields
  only.
- Added bounded loopback HTTP request, origin, method, content, concurrency,
  connection, and response-header controls.
- Added exact closed-object validation for settlement bundles and rejection of
  unknown or repeated query parameters before route mutation.
- Added immutable hashes proving that default v0.1 permit, event, action-view,
  and clean and duplicate audit-bundle bytes remain unchanged.

Public source release on 27 July 2026.

## [0.1.0] - 2026-07-23

- Defined five versioned protocol artifacts and a technical settlement bundle.
- Implemented action-digest binding and signed single-use permits.
- Added connector-signed recourse commitments and status checks.
- Added immediate pre-execution recourse revalidation.
- Added expiry handling and terminal reservation release/finalization.
- Added enforced, cooperative and observed assurance boundaries.
- Added deterministic execution ambiguity and status reconciliation.
- Added independent remedy ambiguity and status reconciliation.
- Added postcondition evaluation and bounded verified remediation.
- Added settled, compensated and disputed technical receipts.
- Added receipt and audit bundle profiles.
- Added separate integrity and lifecycle-semantic verification.
- Added signed hash-linked events and explicit rail and connector trust.
- Added a loopback reference API and CLI.
- Added synthetic fault demos, JSON Schemas, OpenAPI and conformance tests.

Initial public source release on 23 July 2026.

[Unreleased]: https://github.com/EauDoon/consequence-rail/compare/v2.2.0...main
[2.2.0]: https://github.com/EauDoon/consequence-rail/compare/2c129c82e2828f9548998c30cec42631346b7820...v2.2.0
[2.1.0]: https://github.com/EauDoon/consequence-rail/compare/a8097f58cb60d4a38ffc094be0850787cb57f7b3...2c129c82e2828f9548998c30cec42631346b7820
[2.0.0]: https://github.com/EauDoon/consequence-rail/compare/v0.4.0...a8097f58cb60d4a38ffc094be0850787cb57f7b3
[0.4.0]: https://github.com/EauDoon/consequence-rail/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/EauDoon/consequence-rail/compare/v0.2.20...v0.3.0
[0.2.20]: https://github.com/EauDoon/consequence-rail/commit/903cc84274df0d63c442cc36f73898fb4d67d364
[0.2.19]: https://github.com/EauDoon/consequence-rail/commit/b97c741a346450cfe4d1585c03d63875d2b22488
[0.2.18]: https://github.com/EauDoon/consequence-rail/commit/aad8dd4e67648cc6e17839b017dba3c93de89173
[0.2.17]: https://github.com/EauDoon/consequence-rail/commit/c6a8554af947954e4be1b1c11b6d280e995039ed
[0.2.16]: https://github.com/EauDoon/consequence-rail/commit/751e50c0e4781c760d83df0f2da55c7fcdb52220
[0.2.15]: https://github.com/EauDoon/consequence-rail/commit/4ef192e6e596ac62787435c012c7eb8fc48ef4bb
[0.2.14]: https://github.com/EauDoon/consequence-rail/commit/64758651cd2305a266012c10aac6b5e4286783f6
[0.2.13]: https://github.com/EauDoon/consequence-rail/commit/2f353b4f1b61b774490793edd0b3bd97747aa229
[0.2.12]: https://github.com/EauDoon/consequence-rail/commit/4635dbc72c748ffcfd06f84d864af58e5e1178df
[0.2.11]: https://github.com/EauDoon/consequence-rail/commit/61dc22992c715f021fbd74c114b4c3eef1607cd9
[0.2.10]: https://github.com/EauDoon/consequence-rail/commit/52468b7422a3a83c6a1979e1a8192daf6bf8c02b
[0.2.9]: https://github.com/EauDoon/consequence-rail/commit/fe4be288eea2309127904df4a0dd6e7a0d4df5f4
[0.2.8]: https://github.com/EauDoon/consequence-rail/commit/ff75e7e1e2d23fa974c00865f0a7602da7706705
[0.2.7]: https://github.com/EauDoon/consequence-rail/commit/50565a9f8246c64b4954098c1c7a6e856bcfc1d5
[0.2.6]: https://github.com/EauDoon/consequence-rail/commit/904c63b199636c3622191aa69bcbbcad7dc2e0be
[0.2.5]: https://github.com/EauDoon/consequence-rail/commit/023808669c451572667ac923908a88b61cafbef4
[0.2.4]: https://github.com/EauDoon/consequence-rail/commit/312ef182e15072e1ab6670e99d61a1dc1ba24f9f
[0.2.3]: https://github.com/EauDoon/consequence-rail/commit/f57c198edfc599e5d7e49845d17b5980754e4659
[0.2.2]: https://github.com/EauDoon/consequence-rail/commit/7b27e443182ef572803dc4c3e53f946060e3984c
[0.2.1]: https://github.com/EauDoon/consequence-rail/commit/9c60d367e0448cb3b88d940b4454818c088b0a0f
[0.2.0]: https://github.com/EauDoon/consequence-rail/releases/tag/v0.2.0
[0.1.0]: https://github.com/EauDoon/consequence-rail/releases/tag/v0.1.0
