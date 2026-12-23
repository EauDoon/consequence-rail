# Consequence Rail v0.1 state machine

Every transition is recorded as a signed event. Any transition not listed
below MUST fail with `ILLEGAL_TRANSITION` before a connector is invoked.

```text
PROPOSED
  -> DENIED
  -> AUTHORIZED

AUTHORIZED
  -> EXPIRED
  -> REVOKED
  -> RECOURSE_RESERVED

RECOURSE_RESERVED
  -> EXPIRED
  -> REVOKED
  -> PERMITTED

PERMITTED
  -> EXPIRED
  -> REVOKED
  -> EXECUTING

EXECUTING
  -> EXECUTED
  -> FAILED
  -> UNKNOWN

UNKNOWN
  -> EXECUTED
  -> FAILED
  -> REVIEW_REQUIRED

EXECUTED
  -> VERIFYING

VERIFYING
  -> SATISFIED
  -> BREACHED
  -> INCONCLUSIVE

BREACHED
  -> REMEDY_DUE

REMEDY_DUE
  -> REMEDIATING
  -> REVIEW_REQUIRED

REMEDIATING
  -> REMEDY_FAILED
  -> REMEDY_UNKNOWN
  -> REMEDY_VERIFYING

REMEDY_UNKNOWN
  -> REMEDY_FAILED
  -> REVIEW_REQUIRED
  -> REMEDY_VERIFYING

REMEDY_VERIFYING
  -> REMEDIATED
  -> REMEDY_FAILED
  -> REMEDY_INCONCLUSIVE

SATISFIED
  -> CLOSED(settled)
  -> UNWIND_DUE

UNWIND_DUE
  -> REMEDIATING
  -> REVIEW_REQUIRED

REMEDIATED
  -> CLOSED(compensated)

INCONCLUSIVE
  -> CLOSED(disputed)

REMEDY_INCONCLUSIVE
  -> CLOSED(disputed)

REVIEW_REQUIRED
  -> CLOSED(disputed)

REMEDY_FAILED
  -> CLOSED(disputed)
```

Recovery Preflight does not add a state. While an action remains
`RECOURSE_RESERVED`, the Rail may accept a signed
`RECOVERY_PREFLIGHT_ACCEPTED` evidence event. If the authorization decision
requires preflight, the transition to `PERMITTED` MUST fail unless that
attestation is current, explicitly trusted, `QUALIFIED_EXACT`, and matched to
the action and recourse envelope. Running a drill against the live connector
is outside the state machine and MUST NOT occur as part of permit issuance.

Simulation evidence does not add a state either. While an action is
`RECOURSE_RESERVED`, the rail may accept a signed connector dry run
(`SIMULATION_ACCEPTED`). The transition to `PERMITTED` MUST fail when an
accepted dry run predicts the postcondition fails or has gone stale, and the
permit then binds the simulation digest. A dry run that finishes after the
action has left `RECOURSE_RESERVED` MUST be refused.

## Revoking one action

An action in `AUTHORIZED`, `RECOURSE_RESERVED` or `PERMITTED` may be withdrawn.
It moves to `REVOKED` with the caller's reason code, its permit can no longer
be used, and its reserved recourse is released. In any later state the request
MUST fail with `ILLEGAL_TRANSITION`, because the connector may already have
been called. If the connector cannot release the recourse, the action stays
`REVOKED` and the reservation ends at its own expiry.

## Plans and unwind

A v0.3 proposal may be one numbered step of a plan. While the plan is open, a
step that reaches `SATISFIED` is held there with its recourse still reserved,
and a `PLAN_STEP_HELD` event records the hold. Committing the plan closes each
held step as `settled`.

Halting the plan is a kill switch: steps in `AUTHORIZED`,
`RECOURSE_RESERVED` or `PERMITTED` move to `REVOKED` with reason
`PLAN_HALTED` and their recourse is released, and authorize, reserve, permit
and execute on any step of the plan fail with `PLAN_HALTED`. A step already
`EXECUTING` finishes its own call. Every waiting step is revoked before any
recourse is released. A release that fails is recorded as
`PLAN_RECOURSE_RELEASE_FAILED` and does not stop the others.

Unwinding a halted plan visits held steps from the last to the first. Each
moves `SATISFIED -> UNWIND_DUE` with reason `PLAN_UNWIND` and then follows the
remedy path above with its reserved remedy. Post-unwind evidence is evaluated
against the step's `plan.unwind_postcondition` instead of its postcondition,
and parameter bindings do not apply to it. A verified undo closes the step as
`compensated`. The first step that does not verify closes as `disputed` and
stops the unwind; earlier steps stay held until the plan is committed. A step
whose connector cannot be reached stops it too, and stays open until it is
finished on its own.

The plan ends as `unwound` only when no step left an effect behind. A step that
closed before the unwind may have done so: a `compensated` step was repaired to
its approved effect, and a `disputed` step is unresolved. A step that executed
but could not be closed counts too. The plan then ends as
`unwind_incomplete`, records `PLAN_UNWIND_INCOMPLETE` and lists those steps in
`residual_steps` for a person to handle.

## Ambiguous execution

A transport timeout after a connector call does not establish whether an
external effect occurred. The rail records `UNKNOWN`.

While in `UNKNOWN`, the rail MUST NOT call `Execute` again. It may call only
the connector's status or reconciliation operation using the bound
idempotency key.

- Confirmed external effect transitions to `EXECUTED`.
- Confirmed no effect transitions to `FAILED`.
- Unresolved status transitions to `REVIEW_REQUIRED`, then closes as
  `disputed`.

A confirmed no-effect `FAILED` state releases reserved recourse. An expired
or revoked permit path also finalizes the reservation without executing the
connector.

## Outcome verification

From `VERIFYING`, accepted evidence that satisfies the configured postcondition
transitions to `SATISFIED`, and accepted evidence that does not transitions to
`BREACHED`. Evidence that is unavailable, stale, bound elsewhere, missing a
fact named by a postcondition clause, or too large to sign within the
canonical JSON limits once evaluated is invalid evidence. It transitions to
`INCONCLUSIVE`, then closes as `disputed`, and no remedy starts.

## Remediation

The rail may automatically invoke only the exact remedy reserved before
execution. It checks expiry, capability, maximum scope, maximum attempts and
the remedy idempotency key.

A successful connector response is not enough. Fresh post-remedy evidence
must satisfy the configured postcondition before the action can close as
`compensated`.

`REMEDY_DUE -> REVIEW_REQUIRED` is the no-remedy-started path. Before the rail
invokes the remedy operation it re-reads the reserved recourse. If the
reservation expired, or the connector no longer reports the reservation as
active, the rail MUST NOT start a remedy and MUST transition to
`REVIEW_REQUIRED` instead. That edge is a guard, not a settlement path: the
action can only leave `REVIEW_REQUIRED` by closing as `disputed`.

An unanticipated or irreversible remedy becomes a new child action with its
own proposal, authorization, reservation and permit.

An `escalate` reservation never starts an automatic remedy. When an action
with an `escalate` reservation is breached, the rail MUST take
`REMEDY_DUE -> REVIEW_REQUIRED` with reason `REMEDY_REQUIRES_CHILD_ACTION` and
close as `disputed`. It does not release the reservation, so the receipt
records the recourse as still `active` for the operator's child action.

## Ambiguous remediation

A remedy timeout has the same uncertainty problem as an action timeout. The
rail records `REMEDY_UNKNOWN` and MUST NOT call the remedy operation again.

It calls the connector's remedy-status operation using the bound remedy
idempotency key:

- confirmed remedy effect transitions to `REMEDY_VERIFYING`
- confirmed no effect transitions to `REMEDY_FAILED`
- unresolved status transitions to `REVIEW_REQUIRED`

Fresh post-remedy evidence is still required after a confirmed effect. Stale,
invalid or unsatisfied evidence transitions to `REMEDY_INCONCLUSIVE`, then
closes as `disputed`. Post-remedy evidence that omits a clause's fact, or that
cannot be signed within the canonical JSON limits once evaluated, is invalid
evidence.

When a disputed outcome leaves the external effect unresolved, active recourse
may remain reserved until its connector deadline. The receipt records that
status rather than implying the remedy was released.

## Event-chain construction

Each event contains:

- action id
- zero-based sequence
- previous event hash
- event type and actor
- recorded time
- privacy-minimized payload
- Ed25519 signature
- event hash

The event hash covers the signed event. The next event binds that hash through
`previous_hash`.

The chain is tamper-evident under the trusted key and retained chain head. A
verifier that holds a checkpoint `<event_count>:<event_chain_head>` from a
lifecycle response accepts a later bundle as extending it only when the
bundle's event at position `event_count` (counting from 1) has that
`event_hash`. A privileged operator who controls the key and every checkpoint
can rewrite local history. The reference implementation does not claim
otherwise.
