<p align="center"><img src=".github/assets/banner.svg" alt="Consequence Rail. Recourse-gated execution and settlement receipts for autonomous actions. An action runs only after a bounded remedy is reserved for it, and closes with a signed outcome: settled, compensated or disputed. Shown as a carriage on a closed rail that turns green after it passes the recourse gate." width="100%"></p>

# Consequence Rail

[![build](https://img.shields.io/github/actions/workflow/status/EauDoon/consequence-rail/ci.yml?branch=main)](https://github.com/EauDoon/consequence-rail/actions)
[![license](https://img.shields.io/github/license/EauDoon/consequence-rail)](https://github.com/EauDoon/consequence-rail/blob/main/LICENSE)
[![last commit](https://img.shields.io/github/last-commit/EauDoon/consequence-rail)](https://github.com/EauDoon/consequence-rail)

Before an action runs, Consequence Rail checks that a specific remedy is reserved for it. Afterward it verifies the result and issues a signed technical receipt: **settled**, **compensated**, or **disputed**. The demos use synthetic connectors and move no money.

![The track an action follows from proposal to a signed outcome. Without a reserved remedy it is refused. A good result settles. A bad one goes to the reserved remedy and is checked again, ending as compensated or disputed.](.github/assets/project-overview.svg)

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

**See it instead:** open [`docs/index.html`](docs/index.html) from your checkout. The console replays seven recorded runs step by step, and checks their receipts in your browser.

The [demo catalog](docs/demo-catalog.md) lists the other scenarios, including a three-step plan that is halted and undone.

## Put your own tool on the rail

You describe four things: how to make the change, find it again, read it and undo it. The rail reserves the undo, asks your policy, makes the call once, checks the result and signs the receipt. [`examples/notes-connector.js`](examples/notes-connector.js) does this for a real file in about 60 lines:

```text
node ./examples/notes-connector.js notes.jsonl "Call the supplier back"
```

Copy it, change the four functions, then test your version with faults injected:

```text
node ./cmd/crctl.js connector check examples/notes-connector.js
```

Expected result:

```text
passed  A normal call settles and its evidence bundle verifies
passed  The dry run changes nothing
passed  A duplicated effect is repaired within the reserved remedy
passed  A lost response is resolved by find, without a second call
passed  A remedy whose response is lost is confirmed by observe
passed  A call that never started ends as no effect
passed  A key that already has an effect is refused after a restart
passed  A plan unwind removes the effect
connector_check: pass
```

The [connector guide](docs/connector-guide.md) covers every field and what to settle before production.

## Give an agent a gated tool

This MCP server config runs the synthetic ticket example. Reading comments is free. Posting one needs a signed approval for that exact comment, a reserved remedy and a single-use permit.

```json
{
  "mcpServers": {
    "consequence-rail": {
      "command": "npx",
      "args": ["-y", "--allow-git=root", "--package=github:EauDoon/consequence-rail", "consequence-rail-mcp", "--demo-authorizer"]
    }
  }
}
```

Keep `--allow-git=root`: npm 12 and later refuse a package from Git without it. The command also works on npm 10 and 11.

To gate your own tool, pass `connector.tool({ name, description })` to `McpGateway`. The gateway answers clients on MCP 2026-07-28 and on the two handshake revisions before it. Over HTTP it also checks OAuth scopes. See the [architecture](docs/architecture.md) and [API specification](api/openapi.json).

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

## What a receipt proves

Only **enforced** mode holds the sole downstream credential. **Cooperative** mode can be bypassed; **observed** mode cannot issue a permit. A valid signature does not prove that an evidence source is truthful, that an insurer will pay or that a legal obligation was met. Public demo keys are not production credentials. See [assurance modes](docs/assurance-modes.md), the [threat model](docs/threat-model.md) and [non-goals](docs/non-goals.md).

This checkout contains the experimental v2.2.0 source release. Run `node --test` for the deterministic suite. [Console](docs/index.html) · [Architecture atlas](docs/architecture-atlas.html) · [Release status](docs/release-status.md) · [Apache License 2.0](LICENSE)
