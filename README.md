<p align="center"><img src=".github/assets/banner.svg" alt="Consequence Rail. Recourse-gated execution and settlement receipts for autonomous actions. An action runs only after a bounded remedy is reserved for it, and closes with a signed outcome: settled, compensated or disputed. Shown as a carriage on a closed rail that turns green after it passes the recourse gate." width="100%"></p>

# Consequence Rail

[![build](https://img.shields.io/github/actions/workflow/status/EauDoon/consequence-rail/ci.yml?branch=main)](https://github.com/EauDoon/consequence-rail/actions)
[![license](https://img.shields.io/github/license/EauDoon/consequence-rail)](https://github.com/EauDoon/consequence-rail/blob/main/LICENSE)
[![last commit](https://img.shields.io/github/last-commit/EauDoon/consequence-rail)](https://github.com/EauDoon/consequence-rail)

Recourse-gated execution and settlement receipts for autonomous actions.

Authorization can establish that a system may act. Logs can record what it
attempted. Neither establishes that a usable remedy exists before the action,
or that the resulting world state was later verified.

Consequence Rail admits an executable action only after a bounded remedy has
been reserved for that exact action. It then verifies the configured
postcondition and closes the action with a signed technical outcome:
`settled`, `compensated`, or `disputed`.

> Experimental reference implementation. It does not provide insurance,
> legal compliance, guaranteed recovery, or proof that an evidence source is
> truthful.

![Recourse is reserved before execution. A satisfied postcondition settles; a breach runs the reserved remedy, ending as compensated when verified or disputed when unresolved.](.github/assets/project-overview.svg)

## Explore the architecture

Open [the architecture atlas](docs/architecture-atlas.html) from a downloaded source checkout in your browser. The single HTML file displays nine components and their directed connections offline. Follow the permit, recovery or settlement trace, inspect a component, or copy its view link. The component directory and connection list also work with JavaScript disabled. Source links resolve inside the checkout.

## Reconcile a settlement handoff

`node cmd/crctl.js bundle reconcile expected.json bundle1.json bundle2.json --trusted-keys keys.json`
compares **independently retained expectations** with locally verified artifacts. Example manifest
(replace the placeholder with the canonical action digest, not an action ID):

```json
{"format":"rail-closeout/v1","actions":[{"action_digest":"<43-character-base64url-digest>","allowed_outcomes":["settled"],"minimum_profile":"audit","require_enforced":true}]}
```

Include `compensated` in an action's allowed outcomes only if the handoff permits that result.
Add `receipt_digest` to pin an exact signed receipt. The report distinguishes missing and unexpected
actions, ambiguous receipts, repeated identical artifacts and complementary audit/receipt exports.
It reports attention reasons even for an allowed outcome. Invalid artifacts appear by zero-based
input index, not filename. Exit 1 means the collection did not reconcile; malformed manifests
are errors. With no key file the CLI trusts **public demo keys only**. A match does not grant
permission to act or prove completeness outside the supplied manifest.

### Keep an operator case open through handoff

Use `crctl case open` to register the expected manifest and verification policy. Scan local
settlement bundles, assign each exception, and record an independent review of the owner's
supporting evidence. A matching inventory and completed reviews allow the operator to close
the case. Share an archive with its independently retained case head to resume on another
workstation. A recipient can verify the archived inventory against the original files with
`crctl case audit handoff.json bundle.json --expect-digest HEAD`.
Use `case gaps` to save a recipient's outstanding evidence requests, including the exact
predecessor head or approval document digest. `case recheck` compares that pinned packet
with a fresh verification and reports both recoveries and new deficits.
When a new archive head arrives, `case advance` checks that the earlier head is in its
verified journal and traces every intervening scan, closure and approval change before
publishing a new review packet. For a legitimate withdrawal, `case adopt` binds an independently retained owner decision to the precise held handoff. `case followup` checks the next update. For repeated withdrawals, `case lineage` replays the full series of receipts and owner decisions, and `case extend-adoption` records a fresh decision on the next verified hold. If a receipt is lost, `case recover-adoption` can reproduce it from its pinned index, original decision and separate historical evidence sets. To verify the inventories and active approval documents immediately around one accepted withdrawal, use `case audit-withdrawal`. Owners can check every proposed withdrawal before deciding with `case review-scope`, then use `case adopt-reviewed` to bind the decision to that evidence. A recipient can verify the intact handoff and publish a later baseline with `case receive-reviewed`. [Operator workflow and migration](docs/operator-closeout.md).

## Two invariants

1. **No verifiable recourse reservation, no enforced execution.**
2. **No verified world-state outcome, no settlement receipt.**

When an authorization decision enables Recovery Preflight, a third gate
applies: **no current, trusted, coverage-matched recovery drill, no permit.**

## Try the failure path first

Requirements: Node.js 20 or newer. The project has no third-party runtime
dependencies. `node ./cmd/crctl.js --version` and `node ./cmd/rail.js --version`
print the implementation version; include it in bug reports.

```text
node ./cmd/crctl.js --help
node ./cmd/crctl.js demo refund --fault duplicate
```

Expected result:

```text
scenario: synthetic-refund
fault: duplicate
action: act_x4ZgajdJZH1SM33KmKCU
assurance: enforced
state: CLOSED
outcome: compensated
execution_calls: 1
status_calls: 0
remedy_calls: 1
active_refunds: 1
bundle_verification: pass
```

The connector created two synthetic refunds. The rail detected the failed
postcondition, invoked the pre-reserved `void-duplicate-refund` remedy, checked
the world state again, and issued a signed `compensated` receipt.

The normal path is:

```text
node ./cmd/crctl.js demo refund
```

The refusal path is:

```text
node ./cmd/crctl.js demo irreversible
```

The email example is authorized by policy but refused because the connector
cannot honestly reserve a bounded undo capability.

Run the complete deterministic suite:

```text
node --test
```

## Recovery Preflight

A reservation proves that a connector has declared and reserved a remedy. It
does not prove that the remedy implementation currently restores the declared
state. Recovery Preflight closes that narrower evidence gap before permit
issuance when a policy requires it.

Run the synthetic drill:

```text
node ./cmd/crctl.js demo recovery-preflight
```

Expected result:

```text
scenario: synthetic-refund-recovery-preflight
fault: none
fixture_fidelity: synthetic
recovery_class: exact
qualification: QUALIFIED_EXACT
bundle_verification: pass
permit_without_preflight: refused
permit_after_preflight: issued
live_connector_execute_calls: 0
live_connector_remedy_calls: 0
production_recovery_claimed: false
```

The drill creates fresh isolated refund connectors, establishes the clean
declared evidence state, injects the duplicate-refund fault, invokes the same
reserved remedy implementation used by the Rail, and compares the recovered
state with the pinned oracle. It emits a separately signed and replayable
`RecoveryDrillBundle`. It never exercises the live action connector.

Negative controls are explicit:

```text
node ./cmd/crctl.js demo recovery-preflight --fault missing-checkpoint
node ./cmd/crctl.js demo recovery-preflight --fault corrupt-checkpoint
node ./cmd/crctl.js demo recovery-preflight --fault fault-not-observed
node ./cmd/crctl.js demo recovery-preflight --fault remedy-failure
node ./cmd/crctl.js demo recovery-preflight --fault not-testable-local
node ./cmd/crctl.js demo recovery-preflight --fault out-of-scope
```

Offline `recovery-preflight verify` checks signatures and replay bindings. It
reports freshness as `not_checked` unless a caller supplies a verification
time with `--at` or through the library API. The Rail always supplies its clock
and requires the attestation to be current. Follow the
[recovery evidence walkthrough](docs/recovery-evidence.md) to export an isolated
drill, verify it independently, and exercise successful and refused admission.

Settlement bundles can be verified and rendered as a metadata-only event
timeline without network access:

```text
node ./cmd/crctl.js bundle timeline settlement-bundle.json
node ./cmd/crctl.js bundle timeline settlement-bundle.json --json
```

The command performs the existing integrity checks first, and applies the
existing lifecycle-semantic checks when the bundle has the audit profile. It
then emits event types, timestamps, state transitions, and payload digests. It
does not include raw outcome evidence.

`QUALIFIED_EXACT` means exact only for the complete pinned action digest and
within its declared envelope,
exact signed reservation, capability reference, connector commitment,
measured recovery callables, precommitted checkpoint, and the registered
fixture adapter's live `run` callable captured immediately before invocation,
plus the fault, procedure, and declared evidence surface. These bindings are checked when the
drill is accepted and again before permit, execution, and remediation. The
current runner refuses to invoke an adapter for
staging or production-like fixtures; those labels produce
`NOT_TESTABLE_LOCAL` without a recovery attempt.
`REVIEW_COMPENSATED` is not accepted automatically by the reference Rail.

## What the reference implementation provides

- Five versioned protocol artifacts: `ActionProposal`,
  `RecourseReservation`, `ActionPermit`, `OutcomeEvidence`, and
  `SettlementReceipt`.
- Connector-signed recourse commitments with reservation status and release
  semantics.
- Exact action binding through deterministic JSON digests.
- Signed, expiring, single-use execution permits.
- Explicit `enforced`, `cooperative`, and `observed` assurance modes.
- An event-sourced lifecycle with `UNKNOWN`, `INCONCLUSIVE`, and
  `REVIEW_REQUIRED` states.
- Status reconciliation after ambiguous network outcomes, with no blind retry.
- Independent remedy-status reconciliation after ambiguous remediation.
- Data-only postconditions using a small operator allowlist.
- A synthetic refund connector with deterministic fault injection.
- Signed event chains and offline bundle verification against an explicitly
  trusted key.
- Recovery contracts, signed drill attestations, deterministic replay, and an
  optional permit gate with a separately trusted recovery key.
- An OpenAPI 3.1 reference surface and JSON Schemas.

## How it is used

The rail sits between an autonomous proposer and a side-effecting connector.
In `enforced` mode, the rail must exclusively control the downstream
credential. It rechecks connector recourse immediately before consuming the
permit and invoking the connector.

```mermaid
flowchart LR
    A["Propose exact action"] --> B["Bind policy decision"]
    B --> C["Reserve bounded recourse"]
    C --> P{"Recovery Preflight required?"}
    P -->|No| D["Issue single-use permit"]
    P -->|Yes, qualified| D
    P -->|Missing, stale or failed| X["Refuse permit"]
    D --> E["Execute through protected connector"]
    E --> F["Verify declared world-state evidence"]
    F -->|Satisfied| G["Receipt: settled"]
    F -->|Breached| H["Run reserved remedy"]
    H -->|Verified| I["Receipt: compensated"]
    H -->|Unresolved| J["Receipt: disputed"]
```

Start the local sidecar:

```text
node ./cmd/rail.js --help
node ./cmd/rail.js
```

Its default address is `http://127.0.0.1:8787`. It uses the host clock so
OpenAPI clients can send current timestamps. Pass `--clock demo` to freeze
time at the conformance epoch `2035-01-01T00:00:00.000Z`. When flags are
omitted, `CONSEQUENCE_RAIL_PORT` and `CONSEQUENCE_RAIL_CLOCK` supply the same
defaults. Read [`api/openapi.json`](api/openapi.json) for the request surface.
The sidecar accepts the immutable ActionProposal v0.1 format and the opt-in
v0.2 format for schema-bounded numeric `gte` and `lte` clauses. A v0.2
proposal exports a v0.2 settlement bundle and a signed v0.2 receipt that binds
the proposal schema version even in the proposal-free receipt profile. Default
v0.1 demo artifacts remain unchanged.
The v0.1 sidecar stores bounded state in memory and exposes only the synthetic
connector. It accepts only loopback clients and same-origin loopback Host and
Origin values, caps JSON bodies at 65,536 bytes, restricts content types and
encodings, bounds headers, request time, concurrency, and requests per socket,
and emits restrictive response headers. It is still not an authenticated or
production deployment boundary.

`POST /v0/bundles/verify` demands an audit bundle, so it refuses the receipt
profile that `GET /v0/actions/{id}/bundle` returns by default. Add
`?allow_receipt_profile=true` to verify a receipt with integrity-only
verification; the response then adds `profile`, `verification_scope` and, for
a receipt, `limitations`. Any other value for that parameter is refused with
`REQUEST_INVALID` before the body is read. The endpoint trusts the public
demonstration keys unless you start the sidecar with a trusted-keys file:

```text
node ./cmd/rail.js --port 0 --trusted-keys trusted-keys.json
```

The file needs at least one rail key and one connector key, and is checked
before the sidecar binds; an unusable file exits 1 with a structured error.
A second stdout line after the listening line then names its
`trust_config_digest`. These keys apply to bundle verification only. The
sidecar still signs its own lifecycle artifacts with the public demonstration
keys, so a file that omits them makes the endpoint refuse the sidecar's own
exports with `UNTRUSTED_KEY`. Library callers pass the same maps as
`createReferenceServer({ bundleTrust })`. Without the flag and the parameter
every response and startup line is unchanged.

## Require a signed approval

By default `authorize` records the caller's own claim of `allow`, so an agent
that can call the rail can also approve its own action. To separate the two,
let a policy system sign an `AuthorizationDecision` over the exact action
digest with its own key, and make the rail accept nothing else:

```text
node ./cmd/rail.js --require-signed-authorization
```

The sidecar then trusts the keys in the `authorizer` role of its
`--trusted-keys` file, or the public demonstration authorizer key when the
file lists none, and refuses an unsigned body with
`AUTHORIZATION_SIGNATURE_REQUIRED`. Library callers construct the rail with
`authorizerTrustedKeys` and `requireSignedAuthorization: true`, and sign with
`createAuthorizationDecision` from [`src/authorization.js`](src/authorization.js).
A Constitutional Agent Testbench evaluation fits in `evaluation_input_digest`
(the JSON it evaluated) and `evaluation_digest` (its result). The decision lives at most one day and is bound
to one action, so it cannot approve a changed or different action.
The Testbench signs nothing for an action whose bound values its digest cannot
tell apart, such as `1.0` against `1`, `-0.0`, or integers beyond
2^53 - 1, so keep such values out of proposals it must approve.

## Gate any action, not only payments

The refund, email and inventory demos are fixed types. To put another agent
action through the rail (a ticket comment, a CRM update, a deploy, a
permission grant), register an action class: its closed parameters, the
remedy scope and kinds it allows, and the evidence facts that must equal
parameters. Proposals for that class use ActionProposal v0.3 and settle into
v0.3 bundles that verify offline without the registry.

```text
node ./cmd/crctl.js demo ticket --fault duplicate
```

The ticket demo is the non-money example: an agent posts a comment, the
connector posts it twice, the postcondition fails, and the reserved remedy
deletes only the extra comment. Library callers pass `actionClasses` to the
rail; see [`src/action-classes.js`](src/action-classes.js) and
[ActionProposal v0.3](spec/model.md#registered-action-classes-actionproposal-v03).

### Link an AP2 payment mandate

A v0.3 proposal can name the AP2 Payment Mandate it runs under with
`mandate_reference` (`profile`, `mandate_id`, `mandate_digest`). Under profile
`sha256-terminal-compact-jws`, the digest is the same value as the `reference`
claim of the AP2 Payment Receipt, so a MandateBound check and a Consequence
Rail receipt can be joined on one string. The rail binds the reference into
the action digest and the signed receipt; it does not verify the mandate,
which stays the mandate verifier's job.

## Dry-run before the permit

A connector that can simulate returns a signed prediction of the facts the
exact action would produce. The rail accepts it after recourse is reserved,
refuses the permit if the prediction breaks the postcondition, binds the
simulation digest into the permit (ActionPermit v0.2), and after execution
records which facts the real effect diverged on. The ticket demo requires a
dry run on every action; its duplicate fault shows `comment_count` diverging
from the prediction:

```text
node ./cmd/crctl.js demo ticket --fault duplicate --out ticket.json
node ./cmd/crctl.js bundle verify ticket.json --json
```

## Keep permits single-use across processes

The default event store and permit ledger live in memory. For a rail that must
survive a restart, or several rail processes on one host, pass durable ones:

```js
import { FileEventStore } from "./src/file-event-store.js";
import { FilePermitLedger } from "./src/permit-ledger.js";

const rail = new ConsequenceRail({
  signer, clock, connector,
  eventStore: new FileEventStore({ dir: "state/events", signer, clock }),
  permitLedger: new FilePermitLedger({ dir: "state/permits", clock }),
});
```

Each consumed permit `jti` is claimed by an exclusive file create before the
connector is called, so only one process can spend it; the loser gets
`PERMIT_USED` and the connector is never called. A connector that keeps its
own lease (`consumePermit`) is asked as well. The event log is append-only
JSON Lines, fsynced per event, verified on open and locked to one process. A
restarted rail keeps the history but does not resume an action from it: it
refuses the same action or plan again with `ACTION_EXISTS` or `PLAN_EXISTS`.

## Stop and undo a running plan

Recovery is not only before the call. An agent plan of several actions can
be stopped and rolled back while it runs:

```text
node ./cmd/crctl.js demo plan
```

`openPlan` starts a plan, and each v0.3 proposal names its plan and step.
A step that succeeds is held with its recourse still reserved instead of
closing. `haltPlan` is the kill switch: steps that are authorized, reserved
or permitted are revoked, and nothing in the plan can be authorized,
permitted or executed afterwards (`PLAN_HALTED`). `unwindPlan` then undoes
the held steps from the last to the first with each step's reserved remedy,
verifies each undo against its `unwind_postcondition` before starting the
next, and stops at the first one that does not verify. `commitPlan` keeps
the effects and settles the held steps. In the demo two comments are posted,
the third step is permitted when the plan is halted, and the unwind deletes
comment 2 then comment 1; every closed step's bundle verifies offline.

## Call it from an agent over MCP

An agent reaches the rail the same way it reaches any tool: as an MCP server.

```text
node ./cmd/mcp.js --demo-authorizer
```

The gateway speaks MCP over stdio in front of the synthetic ticket
connector, and its rail holds the only connector credential.
`list_ticket_comments` is read-only and passes straight through.
`post_ticket_comment` is gated: the call becomes an ActionProposal v0.3, runs
only with a signed decision over its action digest, reserved recourse and a
single-use permit, and returns the settlement outcome and receipt digest. A
duplicate post is detected and the extra comment deleted inside the same
call. MCP calls these annotations hints; here a tool without
`readOnlyHint: true` cannot be registered without a gate.

Without `--demo-authorizer` the first call returns `authorization_required`
with the `action_digest`. A policy engine such as the Constitutional Agent
Testbench signs that digest, and the client calls again with the same
arguments and the decision under `_meta["consequence-rail/authorization"]`.
The gateway refuses an unsigned decision from the caller.
`createMcpHttpServer` in [`src/mcp-http.js`](src/mcp-http.js) serves the same
gateway over Streamable HTTP as an OAuth protected resource: RFC 9728
metadata at `/.well-known/oauth-protected-resource`, `401` without a valid
token, and `403 insufficient_scope` when a token without `rail.tools.gated`
calls a gated tool.

## Assurance modes

| Mode | Meaning | May issue a permit |
| --- | --- | --- |
| `enforced` | Only the rail holds the downstream credential | Yes |
| `cooperative` | The application consults the rail, but another path may bypass it | Yes, with `bypass_possible: true` |
| `observed` | The rail records or inspects activity without controlling execution | No |

An integration must not claim prevention unless it satisfies the `enforced`
credential boundary.

## Bundle profiles and verification

The default `receipt` profile contains digests, signed artifacts and the event
chain, but omits the full proposal and raw outcome evidence. It supports
integrity verification without disclosing audit facts.

The `audit` profile includes the synthetic proposal and evidence. Full
verification then:

- verifies the rail and connector signatures against separately trusted keys
- replays every state transition
- validates action, permit, reservation and commitment bindings
- checks evidence source, resource, freshness and postcondition evaluation
- derives the outcome from the signed lifecycle
- rejects a receipt whose outcome contradicts its evidence or state history

The CLI demo uses the `audit` profile. An embedded key is never trusted
automatically.

`crctl bundle verify` and `bundle verify-many` demand the audit profile, so
they refuse a receipt with `SEMANTIC_INVALID`. The sidecar and the library
export the receipt profile by default, and it is the profile meant for
sharing. To batch-verify receipts or gate on their outcome, add
`--allow-receipt-profile`:

```text
node ./cmd/crctl.js bundle verify-many receipt-one.json receipt-two.json audit.json --allow-receipt-profile --require-outcome settled
```

Audit bundles still get full lifecycle semantics. Receipt bundles get the
whole integrity path: signatures, the event chain, the receipt outcome and
postcondition result bound to the terminal `CLOSED` event, the close-time
window and the signed action class. Each result then reports `profile`,
`verification_scope` (`integrity_only` or
`integrity_and_lifecycle_semantics`) and, for receipts, `limitations` that
state that lifecycle semantics were not replayed and that
`action.resource_id_digest` is not bound to any signed artifact in this
profile. `verify-many` adds `profile_counts`. Without the flag both commands
behave exactly as before. Library callers can use `verifySettlementArtifact`
from [`src/verify.js`](src/verify.js) with `allowReceiptProfile: true`.

The conformance suite checks runtime presence of schema-required fields and
runs portable proposal accept/reject vectors through live admission and offline
bundle-shape validation for both proposal versions. These cover currency and
amount types, closed nested fields, evidence age, timestamps, and action types.
Every object schema must declare whether additional properties are allowed.
These focused checks do not claim complete cross-language JSON Schema validation
or verify signatures on mutated conformance fixtures.

A remote connector can still change reservation state between the final
status check and execution. A production connector therefore needs an atomic
lease-consume or execute-with-reservation operation. The in-process mock makes
that boundary atomic only for this demonstration.

## Sign with your own keys

Library adopters can sign with their own Ed25519 keys instead of the public
demonstration keys. `createSigner({ keyId, privateKey })` from
[`src/signing.js`](src/signing.js) accepts an Ed25519 private `KeyObject` or an
unencrypted PKCS#8 PEM string and returns a frozen signer with the derived
public key and SPKI PEM. Pass it as the `ConsequenceRail` `signer` or the
`runRecoveryPreflight` `signer`.

Both check any signer when they are constructed or called: the `kid` must be a
non-empty string, the private key must be Ed25519, and a supplied `publicKey`
or `publicKeyPem` must match the private key. `publicKey` may be any key input
`node:crypto` accepts, as in 0.3.0; `publicKeyPem` must be one SPKI
`PUBLIC KEY` block. A missing public half is derived. `createSigner` also
refuses a `keyId` with control characters, which a trusted-keys file cannot
list. A contradictory signer is refused with
`CONFIG_INVALID` (or `RECOVERY_CONFIG_INVALID`) before any event is recorded or
any drill runs, and the error never includes key material. Storing and
protecting the private key remains the operator's job; this project does not
provide key management.

## Verify artifacts signed by your own keys

By default every `crctl bundle` and `crctl recovery-preflight` command trusts
only the public demonstration keys, so it refuses an artifact signed by your
own key with `UNTRUSTED_KEY`. Pass `--trusted-keys <file>` to trust exactly the
public keys a trusted-keys file lists instead:

```text
node ./cmd/crctl.js trust demo --out trusted-keys.json
node ./cmd/crctl.js bundle verify settlement-bundle.json --trusted-keys trusted-keys.json
node ./cmd/crctl.js recovery-preflight verify drill.json --trusted-keys trusted-keys.json --json
```

`crctl trust demo` prints the demonstration keys in the trusted-keys format
and is the template for your own file. The format,
`consequence-rail/trusted-keys/v0.1`
([schema](spec/schemas/trusted-keys.schema.json)), is a closed JSON object
with a `schema_version` and optional `rail`, `connector` and `recovery`
arrays of `{ "key_id", "public_key_pem" }` entries, each an Ed25519 SPKI
`PUBLIC KEY` PEM. A role holds at most 32 keys and needs at least one key
overall. Settlement commands use the rail and connector roles, recovery
commands use the recovery role, and `recovery-preflight link` uses all three.
Several keys in one role let a verifier accept an outgoing and an incoming key
during a rotation.

The file is read through the same bounded loader as artifacts and is checked
before any artifact is read. Private-key PEMs, non-Ed25519 keys, repeated
`key_id` values and unknown fields are refused with `TRUST_CONFIG_INVALID`,
and errors never include key material. When the flag is present the demo keys
are trusted only if the file lists them. Outputs then report `trust_profile:
caller_supplied_keys` and a `trust_config_digest` of the normalized key set,
which does not change with member order, entry order, whitespace or PEM line
endings. Without the flag every output is unchanged.

Library callers can pass the maps returned by `loadTrustedKeysFile` or
`parseTrustedKeys` from [`src/trust-config.js`](src/trust-config.js) as the
verifier key maps, or as a `ConsequenceRail`'s `connectorTrustedKeys` and
`recoveryTrustedKeys`. A trusted-keys file is a verifier-side trust set, not
key management, and it carries no validity windows.

## Check a bundle against a recorded checkpoint

Signatures and the hash chain cannot stop the holder of the rail key from
rewriting a whole history and signing it again. Only a chain head kept outside
the rail operator's control can expose that. Every lifecycle response and
`GET /v0/actions/{id}` already returns `event_count` and `event_chain_head`, so
a policy system can record `<event_count>:<event_chain_head>` while the action
is in progress. Later, check the exported bundle against it:

```text
node ./cmd/crctl.js bundle verify settlement-bundle.json --expect-checkpoint 11:<event_chain_head>
```

The bundle passes only if its event number `event_count` has exactly that
hash. The chain's links and hashes are verified first, so a match proves that
the first `event_count` events are the history that was recorded; later events
may follow. Otherwise the command fails with `CHECKPOINT_MISMATCH` and exit
status 1.

A checkpoint protects only the events at or before its position. One recorded
right after authorization, `2:<event_chain_head>`, covers the proposal and the
authorization decision; the execution, the outcome and the receipt can still
be rewritten and re-signed after it and pass. To pin the outcome, record the
`event_count` and `event_chain_head` from the lifecycle response that closes
the action, or from `GET /v0/actions/{id}` once its state is `CLOSED`, and
check against that.

`bundle verify`, `timeline`, `review`, `receipt`, `evidence` and `timing`
accept the flag; JSON output gains a `checkpoint` object with
`events_after_checkpoint`, and text output a `checkpoint:` line. A malformed
value is a usage error raised before any file is read, and `bundle receipt`
writes nothing when the checkpoint does not match. The flag combines with
`--expect-digest` and `--trusted-keys`, and works on every bundle from any
release since 0.1.0 that the same command accepts without it. Library callers
can use `parseChainCheckpoint` and `verifyChainCheckpoint` from
[`src/verify.js`](src/verify.js).

A checkpoint helps only while it stays outside the rail operator's control.
This project runs no checkpoint service or transparency log, and someone who
holds the rail key and every retained checkpoint can still rewrite history.

## Deterministic fault matrix

```text
node ./cmd/crctl.js demo refund --fault duplicate
node ./cmd/crctl.js demo refund --fault lost-response-after-commit
node ./cmd/crctl.js demo refund --fault lost-response-before-commit
node ./cmd/crctl.js demo refund --fault stale-evidence
node ./cmd/crctl.js demo refund --fault remedy-failure
node ./cmd/crctl.js demo refund --fault remedy-lost-response-after-commit
node ./cmd/crctl.js demo refund --fault remedy-lost-response-before-commit
node ./cmd/crctl.js demo refund --fault post-remedy-stale-evidence
node ./cmd/crctl.js demo refund --fault post-remedy-false-evidence
node ./cmd/crctl.js demo refund --fault permit-replay
node ./cmd/crctl.js demo refund --fault action-mutation
node ./cmd/crctl.js demo refund --fault tampered-bundle
node ./cmd/crctl.js demo ticket --fault duplicate
```

All inputs, account references, order references, money values, keys, and
connector responses are synthetic.

## What makes the boundary useful

Consequence Rail is not a policy engine, identity system, generic API gateway,
workflow orchestrator, telemetry platform, or blockchain. It is intended to
consume decisions and evidence from those systems.

Its narrow contribution is the complete technical chain:

1. Bind one exact action.
2. Reserve a bounded remedy before execution.
3. Issue and atomically consume a single-use permit.
4. Verify the configured postcondition against a declared evidence source.
5. Invoke and verify the reserved remedy when needed.
6. Produce a portable technical settlement receipt.

Recovery Preflight is an optional admission profile around step 3. It does
not add a second permit system, execute remediation in the live action path,
or change settlement semantics.

## Security and limits

The demo rail and connector signing keys are deterministically derived from
public labels and are not secret. They must never be used for production
trust. The CLI trusts them by default only so the synthetic demos verify; use
`--trusted-keys` to verify against keys you choose.

Signatures establish integrity and provenance under a trusted key. They do not
establish that evidence is true, complete, independent, or causally connected
to an action. Hash chains detect mutation only while a trustworthy checkpoint
or chain head remains outside an attacker's control; `--expect-checkpoint`
checks a bundle against one.

Only a pre-authorized, bounded, reversible remedy may run automatically. An
unanticipated or irreversible response must become a new consequential
action.

Recovery drill signatures prove artifact integrity and signer provenance.
They do not prove fixture fidelity, production availability, legal remedy,
insurance coverage, or reversibility of already-sent messages and other
irreversible external effects.

The verifier rejects undeclared fields across every closed settlement-bundle
object before signature and lifecycle checks. The loopback sidecar likewise
rejects unknown or repeated query parameters before reading a mutating request
body. A process-wide Recovery Preflight requirement is monotonic: an individual
authorization may strengthen it but cannot turn it off.

Read:

- [Threat model](docs/threat-model.md)
- [Privacy model](docs/privacy.md)
- [Assurance modes](docs/assurance-modes.md)
- [Non-goals](docs/non-goals.md)

## Repository map

- [`spec/model.md`](spec/model.md): artifact and digest model
- [`spec/state-machine.md`](spec/state-machine.md): normative lifecycle
- [`spec/schemas/`](spec/schemas/): JSON Schemas
- [`api/openapi.json`](api/openapi.json): OpenAPI 3.1 surface
- [`src/`](src/): reference rail, signing, connector, and verifier
- [`src/action-classes.js`](src/action-classes.js): registered action classes
  for ActionProposal v0.3
- [`src/mcp-gateway.js`](src/mcp-gateway.js) and
  [`src/mcp-http.js`](src/mcp-http.js): MCP front door over stdio
  (`cmd/mcp.js`) and Streamable HTTP
- [`src/file-event-store.js`](src/file-event-store.js) and
  [`src/permit-ledger.js`](src/permit-ledger.js): durable event log and
  cross-process permit ledger
- [`src/recovery-preflight.js`](src/recovery-preflight.js): recovery contract,
  qualification and replay verification
- [`src/mock-refund-recovery-adapter.js`](src/mock-refund-recovery-adapter.js):
  isolated synthetic drill adapter
- [`cmd/`](cmd/): sidecar and CLI entry points
- [`conformance/`](conformance/): synthetic portable fixtures
- [`test/`](test/): deterministic behavior and fault tests
- [`docs/architecture.md`](docs/architecture.md): components and trust boundaries
- [`SECURITY.md`](SECURITY.md): vulnerability reporting guidance
- [`CONTRIBUTING.md`](CONTRIBUTING.md): contribution rules

## Project status

This checkout contains the experimental v2.1.0 source release. It is a
reference implementation, not a production deployment or hosted service.
The public release status and maintenance boundaries are recorded in
[`docs/release-status.md`](docs/release-status.md).

Licensed under the [Apache License 2.0](LICENSE).

Public identity: EauDoon.

## Offline artifact input limits

CLI verification reads regular files only, caps each input at 1 MiB, requires valid UTF-8 JSON, and applies the canonical JSON structural limits before verification. Oversized files, invalid encodings, prototype-sensitive fields, and excessive nesting fail before signatures or lifecycle semantics are evaluated.

CLI `--out` exports use owner-only file permissions (`0600`) on POSIX, even with
a permissive umask; Windows access remains governed by filesystem ACLs. Exports
stage the complete bounded result in the destination directory
and publish it without overwriting any existing file or symlink. This requires
a writable parent directory and a filesystem that supports hard links; an
unsupported filesystem fails without publishing partial output. This guarantees
atomic visibility, not crash durability or an `fsync` guarantee.

## Review a saved settlement

Offline reviewers can diagnose failed evidence clauses, inspect recorded state
timing, compare evidence membership, triage settlement and drill collections,
and export verified JSON or Markdown reports. Automation can explicitly require
a settlement outcome or exact recovery qualification.

The [offline review guide](docs/offline-review.md) covers verified receipt-profile
export, evidence provenance, recorded lifecycle timing, recovery diagnosis and
coverage comparison, settlement/drill linking, collection checks and Markdown
reports. All operate on saved artifacts; none issues a permit or invokes a live
connector. Every single-artifact inspection accepts an independent digest pin.

Run `node ./cmd/crctl.js bundle review audit.json --json` for verified metadata, the state path, outcome, recourse status, evidence count and bound digests. Audit profiles replay lifecycle semantics. Receipt profiles report integrity only and disclose omitted evidence. Reports omit raw proposals and evidence. Without `--trusted-keys`, the CLI explicitly uses public demonstration keys; this is a synthetic integrity check, not a production trust claim.

Compare two saved artifacts with `node ./cmd/crctl.js bundle compare left.json right.json --json`. Both must pass verification. The report distinguishes the same action, the same signed receipt, and the same canonical bundle, so an audit/receipt profile change is distinguishable from a different settlement. A comparison never selects an authoritative receipt.

Verify up to 64 audit bundles with `node ./cmd/crctl.js bundle verify-many one.json two.json --json`. Files are checked sequentially with independent results. Every file must pass full semantic verification; receipt-only profiles fail this strict command unless you add `--allow-receipt-profile`. Any failure produces a nonzero exit status after all files have been checked.

## Discover synthetic exercises

`node ./cmd/crctl.js demo list --json` lists refund, inventory, recovery-preflight and irreversible-action exercises, including every fault's purpose and expected enforced-mode outcome. Catalog reads do not execute an action. The inventory scenario is available with the same fault and artifact export flags as refund.

Find a case before running it. `node ./cmd/crctl.js demo find inventory disputed` searches the fixture catalog for all supplied terms and prints the expected result, purpose and exact command for each match. Add `--json` for structured results. For a compact handoff, `node ./cmd/crctl.js demo matrix all --summary` runs the same controls and reports passes and failures by scenario, with failed check names or error codes.

Run `node ./cmd/crctl.js demo matrix --json` to exercise all 41 catalog cases, or select one scenario after `matrix`. Each case uses a fresh synthetic runtime. The report checks declared outcomes, single execution, bounded remedies, tamper rejection and preflight isolation. Any failed check sets a nonzero exit status. Passing the matrix is local reference validation, not proof of production recovery.

## Check recovery freshness explicitly

Use `node ./cmd/crctl.js recovery-preflight verify drill.json --at 2035-01-01T00:00:00.000Z --json` for the deterministic demo, or supply your intended verification instant for another artifact. The timestamp must be an exact ISO UTC timestamp such as `2035-01-01T00:00:00.000Z`; any other spelling is rejected as `USAGE_INVALID` before an artifact is read, and the library reports `VERIFICATION_TIME_INVALID`. Verification requires drill time at or before that instant and expiry strictly after it. Without `--at`, the result explicitly reports that freshness was not checked. No verification command changes a live qualification or issues a permit.

## Pin the artifact under review

Settlement and recovery verification accept `--expect-digest` with an independently recorded SHA-256 base64url canonical bundle digest. A mismatch fails before signature acceptance. JSON verification output includes `bundle_digest` for reproducible recording. Object key order and insignificant whitespace do not change this digest; changed data does. A digest pin detects artifact substitution but does not establish signer trust. A digest that begins with `-` can be passed as the next argument or in the `--expect-digest=<digest>` form, which every value flag accepts.

Offline artifact JSON also rejects repeated object members, including names written with equivalent Unicode escapes. This prevents different parsers from interpreting the same uploaded bytes differently. Batch output includes the local input filenames supplied by the caller; remove those filenames before sharing a report if they contain private directory information.
