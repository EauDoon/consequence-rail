# Threat model

## Security objectives

The reference design aims to:

- reject action mutation after authorization
- reject permit replay and expiry
- bind execution to a reserved remedy
- prevent blind retry after ambiguous execution
- prevent blind retry after ambiguous remediation
- expose bypass risk through assurance mode
- validate evidence source, resource and freshness
- limit automatic remediation to the reserved scope
- detect event and receipt mutation under an explicitly trusted key
- avoid raw sensitive parameters in default inspection output

## Threats and current controls

### Credential bypass

Threat: another component calls the downstream API without the rail.

Control: `enforced` mode requires exclusive credential custody. Otherwise the
mode is `cooperative` or `observed`.

Residual risk: the reference connector only declares custody. A production
deployment must enforce it through target and network controls.

The MCP gateway (`cmd/mcp.js`, [`src/mcp-gateway.js`](../src/mcp-gateway.js))
is the intended way to give an agent custody-safe access: the agent connects
to the gateway as an MCP server, and only the gateway's rail holds the
downstream credential. A tool without `readOnlyHint: true` cannot be
registered without a gate, so an unannotated write cannot slip through as a
pass-through. Residual risk: a tool marked read-only by its operator is
trusted to have no side effects.

### Self-authorization over MCP

Threat: an agent calling a gated MCP tool attaches its own `allow: true`.

Control: the gateway's rail requires signed authorization, and the gateway
refuses any unsigned decision in `_meta` with
`AUTHORIZATION_SIGNATURE_REQUIRED` before it reaches the rail. Over HTTP, a
gated call also needs the `rail.tools.gated` OAuth scope; a token with only
`rail.tools.read` gets `403 insufficient_scope` and must step up.

Residual risk: token validation is the operator's `verifyToken` hook. It must
check issuer, audience and expiry; the reference never issues tokens.

### Repeated calls over MCP

Threat: a client loses a response and sends the call again, so the effect
happens twice. Or an intermediary routes on headers that disagree with the body.

Control: the gateway answers a repeat of the same tool, arguments and
idempotency key with the recorded result, and never calls the connector again.
If the first call left the action open, the repeat finishes it: it asks the
connector for the status, or runs the reserved remedy that is due. A call refused before execution releases its recourse. On revision
2026-07-28 the HTTP transport refuses headers that do not match the body.

Residual risk: about 1,000 finished results are held in memory, for all callers of
one gateway. After a restart, or once a result is dropped, protection rests on
the event log and on the connector's own idempotency.

### Self-authorization

Threat: the agent that proposes an action also calls `authorize` with
`allow: true`, so the policy step approves nothing.

Control: a rail or sidecar that requires signed authorization accepts only an
`AuthorizationDecision` signed by a key in the separate authorizer trust role
and bound to the exact action digest, inside its lifetime. The unsigned claim
is refused with `AUTHORIZATION_SIGNATURE_REQUIRED` and leaves no event.

Residual risk: the default rail still accepts the unsigned claim for 0.4.0
callers. A signed decision proves which key approved, not that the policy
behind it was right. Whoever holds the authorizer key can approve anything,
so it must not be reachable by the proposing agent.

### Unsafe action a dry run would catch

Threat: an action that the downstream system would reject or apply wrongly
gets a permit and runs, so the only protection is the remedy afterwards.

Control: a rail with `requireSimulation` needs a connector-signed dry run of
the exact action digest before the permit, refuses the permit when the dry
run predicts a breach, and binds the dry run into the permit. The verifier
checks the binding and the recorded divergence from the real effect.

Residual risk: a dry run is the connector's prediction, signed by the
connector. A connector that lies in both its prediction and its evidence is
not caught by either; the divergence record only shows where they disagree.

### Runaway plan

Threat: an agent keeps taking steps after one of them shows the plan is
wrong, or completed steps leave a half-done state that nobody undoes.

Control: steps of a plan stay held with recourse reserved until the plan is
committed. `haltPlan` revokes every waiting step before it releases any
recourse, so a failed release cannot leave a step runnable, and it makes every later authorize,
reserve, permit and execute fail with `PLAN_HALTED`. `unwindPlan` undoes held
steps in reverse order, verifies each undo, and stops at the first that does
not verify instead of undoing earlier steps on a broken base. A plan with a
step whose effect remains ends as `unwind_incomplete`, never as `unwound`.

Residual risk: a step already executing finishes its call. Holding keeps
recourse reserved only until the reservation expires, so a long plan must
reserve recourse long enough. The plan registry is in memory in this
reference.

### Action mutation

Threat: parameters, target, postcondition or expiry change after approval.

Control: the permit binds the canonical `action_digest`. The rail recomputes
the digest immediately before connector invocation.

### Permit replay

Threat: a valid permit is used more than once.

Control: permits have `max_uses: 1`; consumption occurs synchronously before
the asynchronous connector call. The rail first records the permit `jti` in a
permit ledger with an atomic consume that answers true once. The
`FilePermitLedger` claims each `jti` by creating one file with exclusive
create, so rail processes that share its directory cannot both spend one
permit. A connector that keeps its own lease (`consumePermit`) is asked next,
which stops a replay even between rails that share no ledger. A failed
execution after consumption leaves the permit spent; that costs a new
authorization, never a repeated effect.

Residual risk: the default ledger is in memory and covers one process. The
file ledger relies on exclusive-create semantics, which some network file
systems do not give. A multi-host deployment needs a ledger on a store with a
transactional insert, or a connector lease.

### Ambiguous timeout

Threat: the connector completed, but the response was lost and the rail
repeats the action.

Control: the rail records `UNKNOWN` and calls status using the bound
idempotency key. It never repeats `Execute` from `UNKNOWN`.

### False or stale evidence

Threat: evidence is wrong, incomplete, stale, or collusive.

Control: settlement evidence is obtained only through the configured connector
observation method. Callers cannot submit an evidence override. Exact source,
action digest, resource, structure and freshness are checked before the Rail
signs what it captured.

Residual risk: signatures do not prove truth, independence or causality.

### Hollow remedy

Threat: a reservation names a remedy that cannot be executed.

Control: the connector signs an active reservation token bound to the exact
action, capability, scope, expiry and attempt limit. The rail verifies the
connector key and checks reservation status before permit issuance,
immediately before protected execution, and before remedy execution.
Terminal no-effect, expiry and revocation paths release or finalize the
reservation. A remedy is not considered complete until fresh evidence
verifies the resulting state.

When policy enables Recovery Preflight, the Rail additionally requires a
current, separately trusted `QUALIFIED_EXACT` drill attestation. The contract
binds the action envelope, exact signed reservation, capability reference,
connector commitment, measured connector recovery callables, registered
adapter live callable, precommitted checkpoint, fault, procedure and oracle. The reference drill uses fresh synthetic connector
instances and the actual remedy implementation, never the live action
connector.

The synthetic runner accepts only a registered adapter implementation. It
measures and captures the live `run` callable before invocation, so replacing
the callable while retaining a stale declared digest fails closed. A global
preflight requirement cannot be downgraded by an individual authorization.

Residual risk: capability advertisement can be dishonest or become
unavailable after reservation. A passing synthetic drill does not establish
production fidelity or future availability. The recovery signer or adapter
can also be dishonest, so signatures prove provenance and integrity rather
than operational truth.

### Recourse revocation race

Threat: recourse is active when checked but expires or is revoked before the
protected side effect commits.

Control: the reference runtime checks status immediately before calling its
in-process mock connector and refuses execution without consuming the
connector action when the reservation is inactive.

Residual risk: a production network connector needs an atomic remote lease,
transaction, or target-enforced conditional operation. The reference
check-then-call sequence does not eliminate a remote time-of-check/time-of-use
race.

### Ambiguous remediation

Threat: the remedy completed, but the response was lost and the rail repeats
it.

Control: the rail records `REMEDY_UNKNOWN` and calls remedy status using the
bound remedy idempotency key. It never repeats the remedy from that state.

Residual risk: the connector's status response may itself be unavailable or
incorrect. The action then closes as disputed.

### Overbroad remediation

Threat: an error path creates wider authority than the original action.

Control: only the pre-reserved bounded remedy can run automatically.
Unanticipated or irreversible responses require a new action.

### Event rewriting

Threat: a local operator deletes, reorders or modifies event history.

Control: events are signed and hash-linked; receipts bind the chain head.
Every lifecycle response returns the current `event_count` and
`event_chain_head`, and `crctl --expect-checkpoint <count>:<head>` (or
`verifyChainCheckpoint`) refuses a bundle whose event chain does not extend a
checkpoint recorded that way with `CHECKPOINT_MISMATCH`. A rewrite of any of
the first `event_count` events therefore fails even when its signatures and
lifecycle semantics verify.

Residual risk: events after the checkpoint position are not covered. A
checkpoint recorded at authorization leaves the execution, outcome and receipt
rewritable; only a checkpoint from the final lifecycle response pins the
outcome. The check helps only while the checkpoint is held outside the
rail operator's control. No checkpoint service or transparency log is
implemented, and an operator controlling the signing key and every retained
checkpoint can rewrite local history.

`FileEventStore` writes each event as one fsynced line and refuses to open a
log with a torn, edited, reordered or foreign line (`EVENT_LOG_CORRUPT`). It
does not repair a log by dropping lines. One process holds a log at a time
(`EVENT_LOG_LOCKED`). A restarted rail does not resume an action from the log;
it refuses to propose an action or open a plan whose stream already exists, so
a crash cannot lead to the same action running twice.

### Key compromise

Threat: an attacker signs false events or receipts.

Control: offline verification requires an explicit trusted-key set. An
operator can sign with their own Ed25519 key through `createSigner`; the rail
and the recovery runner check that a signer's public half matches its private
key before any event is recorded or any drill runs. `crctl --trusted-keys`
verifies artifacts against a closed, versioned trusted-keys file instead of
the demo keys; it refuses private-key PEMs and non-Ed25519 keys and never
trusts an embedded key hint. That file is a verifier-side trust set, not key
management: it has no validity windows or revocation.

Residual risk: the deterministic demo rail and connector keys are public and
offer no production security. Storing and protecting an operator key is the
operator's responsibility. Production key management and rotation are not
implemented.

### Sensitive logs

Threat: action records disclose targets, identities, parameters or evidence
facts.

Control: inspection uses digests for resource identifiers and excludes raw
parameters. Event payloads contain digests and bounded metadata. The default
`receipt` bundle omits the full proposal and raw evidence.

Residual risk: an `audit` bundle contains the full proposal and outcome
evidence. The demo uses this profile only with synthetic data.

### Parser and resource attacks

Threat: hostile JSON causes denial of service or parser inconsistencies.

Control: HTTP requests and offline artifact files reject duplicate JSON object
members before interpretation. The runtime rejects unknown proposal
and operation fields, rejects prototype-sensitive keys and inherited or
accessor-backed JSON shapes before canonicalization, uses own-property-only
postcondition paths, and restricts postcondition operators. The loopback server
also bounds bodies, headers, request time, concurrency, connection reuse, and
stored actions; enforces JSON media types; and rejects hostile Host, Origin,
and unknown or repeated query parameters before state mutation. Settlement
verification checks every closed bundle object against its exact runtime shape
before cryptographic and semantic validation.

Residual risk: library callers supply already-parsed objects, so the runtime
cannot recover duplicate members discarded by a caller's parser. These local
limits are not a substitute for production ingress, authentication, process
isolation, or sustained fuzzing.

## Publication blockers

Do not describe the reference as production-ready while any of these remain:

- deterministic demo keys
- in-memory permit state
- no external checkpoint service or transparency log
- no production connector isolation
- no independent evidence trust adapter
- incomplete cross-language canonicalization vectors
- no independent security review

### Signed input ownership

Signing copies the complete unsigned JSON body before signing and returning it. Later mutation of caller-owned nested objects cannot change the signed snapshot. Verification copies and validates data fields before accessing signature metadata. Returned artifacts remain editable for explicit tamper tests; any byte-changing edit invalidates their signature.
