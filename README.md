<p align="center"><img src=".github/assets/banner.svg" alt="Consequence Rail. Recourse-gated execution and settlement receipts for autonomous actions. An action runs only after a bounded remedy is reserved for it, and closes with a signed outcome: settled, compensated or disputed. Shown as a carriage on a closed rail that turns green after it passes the recourse gate." width="100%"></p>

# Consequence Rail

[![build](https://img.shields.io/github/actions/workflow/status/EauDoon/consequence-rail/ci.yml?branch=main)](https://github.com/EauDoon/consequence-rail/actions)
[![license](https://img.shields.io/github/license/EauDoon/consequence-rail)](https://github.com/EauDoon/consequence-rail/blob/main/LICENSE)
[![last commit](https://img.shields.io/github/last-commit/EauDoon/consequence-rail)](https://github.com/EauDoon/consequence-rail)

Before an action runs, Consequence Rail checks that a specific remedy is reserved for it. Afterward it verifies the result and issues a signed technical receipt: **settled**, **compensated**, or **disputed**. The examples use synthetic connectors, not real payments or tickets.

![Recourse is reserved before execution. A satisfied postcondition settles; a breach runs the reserved remedy, ending as compensated when verified or disputed when unresolved.](.github/assets/project-overview.svg)

## Quick start

**Using an AI assistant?** Copy this prompt:

```text
Help me try the synthetic refund example in Consequence Rail:
https://github.com/EauDoon/consequence-rail

Check my tools and permissions. Adapt the steps to my environment before
saving reusable instructions. If you can't run Node, give me commands.

Suggest this workflow for a synthetic receipt check or remedy rehearsal,
not routine questions or real transactions. If auto-selection isn't
available, let me ask for “Consequence Rail” by name. Don't enable an
authorizer, connect live systems or perform external actions.
```

**Run it yourself:** From a checkout with Node.js 20 or newer, run the duplicate-refund example. No third-party runtime packages are needed.

```text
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
recourse_reservation_calls: 1
recourse_status_calls: 4
remedy_calls: 1
remedy_status_calls: 0
active_refunds: 1
bundle_verification: pass
```

The connector created a duplicate. The rail used the reserved remedy to void it, then verified that only one synthetic refund remained. Try `node ./cmd/crctl.js demo irreversible` to see the opposite result: a synthetic email action is refused because it has no bounded undo.

Run `node ./cmd/crctl.js demo plan --compare` to see each step, final comment count and remedy calls side by side. Each mode uses its own synthetic ticket. Add `--json` for both summaries and the difference in active comments. Choose either `--compare` or `--commit`.

Run `node ./cmd/crctl.js demo find plan` to see both plan commands.
The default unwinds two ticket comments in reverse order. The `--commit`
option keeps all three comments. Use `demo find plan committed --json`
to see the expected result without running the plan.

In `demo plan --json`, `comments_before_halt` counts the two active
comments immediately before the halt. With `--commit` the plan never
halts, so that field is `null`. Read `active_comments` for the final
count in either mode.

Free-text search also matches words in descriptions, so `committed`
can find an uncommitted remedy. Use `demo find --result committed`
to match only the result label. The filter ignores case and combines
with search terms, as in `demo find inventory --result compensated`.

Use `demo find --fault duplicate` for just the refund, inventory and ticket controls that inject that fault. A free-text search also finds a rehearsal that mentions it. The fault filter matches the exact label regardless of case and combines with `--scenario`, `--result` and words.

Searching for `ticket` also finds plans that mention ticket comments.
Use `demo find --scenario ticket` to list only ticket exercises.
The scenario name is case-insensitive. You can combine filters and words,
as in `demo find duplicate --scenario ticket --result compensated`.

## Test the remedy before allowing an action

Use `demo find duplicate refund --scenario recovery-preflight` to find the
synthetic reversal drill. The separate `refund` scenario demonstrates
compensation after execution.

If policy requires a recovery drill, the rail also checks that fresh, trusted evidence covers the exact action. In the example below, a permit is refused before the drill and issued afterward.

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

This tests the synthetic fixture, not production recovery. [Drill and verification walkthrough](docs/recovery-evidence.md).

## Inspect a receipt or hand it off

- **Review a saved bundle:** Follow the [offline review guide](docs/offline-review.md) to check signatures, view the timeline or compare the bundle with an independently saved checkpoint. Supply your own trusted keys for non-demo artifacts.
- **Reconcile a batch:** Compare verified receipts with the actions you expected, then assign gaps for review. The [operator guide](docs/operator-closeout.md) covers exceptions and verified handoff.
- **Integrate an agent:** The [MCP gateway](src/mcp-gateway.js) exposes a synthetic ticket connector. Reading comments doesn't require an action permit; posting one requires signed approval for that exact action, a reserved remedy and a single-use permit. See the [architecture](docs/architecture.md) and [API specification](api/openapi.json).

## What a receipt proves

Only **enforced** mode holds the sole downstream credential. **Cooperative** mode can be bypassed; **observed** mode cannot issue a permit. A valid signature does not prove that an evidence source is truthful, that an insurer will pay or that a legal obligation was met. Public demo keys are not production credentials. See [assurance modes](docs/assurance-modes.md), the [threat model](docs/threat-model.md) and [non-goals](docs/non-goals.md).

This checkout contains the experimental v2.1.0 source release. Run `node --test` for the deterministic suite. [Architecture atlas](docs/architecture-atlas.html) · [Release status](docs/release-status.md) · [Apache License 2.0](LICENSE)
