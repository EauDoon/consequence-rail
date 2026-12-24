# Connect your own tool

A connector is the code that touches your target: a ticket system, a file, a
queue, an internal API. `defineConnector` handles signing, reservations,
idempotency keys, permits and evidence. You supply four functions.

Start from [`examples/notes-connector.js`](../examples/notes-connector.js),
which appends lines to a real file, and change it one function at a time.

## Set up

Node.js 20 or newer. There are no other packages to install.

```text
npm install --allow-git=root github:EauDoon/consequence-rail
```

npm 12 and later refuse a package from Git without that flag. On npm 12, add the
line `allow-git=root` to your project's `.npmrc` as well, because `npm ci` needs
the same permission. `root` permits only the Git packages that your own project
names. On late npm 11 releases, where the default permits all of them, that line
can stop a package that itself depends on Git.

Then `import { defineConnector } from "consequence-rail"`. The package is not
on the npm registry. Pin a release, for example
`github:EauDoon/consequence-rail#v2.2.0`, because the API is experimental.

## The definition

| Field | What it is |
| --- | --- |
| `name` | The connector's name in every artifact, such as `notes-file`. |
| `resource_type` | The kind of thing the action changes, such as `ticket`. |
| `action` | The [action class](../spec/schemas/action-class.schema.json): the action type, its parameters, the remedy scope and the evidence bindings. |
| `remedy_capability` | A name for the undo, such as `remove-lines`. |
| `remedy_limit` | The most the undo may touch. Leave it out only when `covers_parameter` names a parameter that sets the limit. With both, a call above the limit is refused. |
| `postcondition(parameters)` | The facts that must be true for the call to count as done. |
| `unwind_postcondition(parameters)` | The facts that must be true after a plan is undone. Needed only for plans. |
| `perform(context)` | Make the change. Return its external id. |
| `find(context)` | Say whether the change is there: `{ effect: "present" }`, `"absent"` or `"unknown"`. |
| `observe(context)` | Read the target and return facts for the postcondition. |
| `remedy(context)` | Undo within the limit. Return an id, or `null` if it could not. |
| `predict(context)` | Optional dry run: the facts `perform` would lead to. |

The context holds `resource_id`, `parameters` and `key`. The remedy also gets
`limit` and `purpose`: `repair` brings back the approved effect, for example by
deleting a duplicate, and `unwind` removes the effect altogether.

## Four rules that matter

1. **Carry the key.** Store `key` with the effect: an idempotency header, a
   reference field, a tag. Without it, `find` cannot recognise the effect.
2. **Throw when you do not know.** Any error from `perform` counts as an
   unknown result. The rail then calls `find`, and never `perform` again. Throw
   `NoEffectError` only when the target refused before anything changed.
3. **Say `absent` only when it is final.** If a request might still be in
   flight, return `unknown`. The case then closes as disputed for a person to
   look at, instead of reporting that nothing happened.
4. **Read the target in `observe`.** Do not repeat what `perform` returned.
   The check is worth something only if it could disagree. The rail also uses it
   to confirm a remedy whose response was lost.

## Run an action

```js
import { ConsequenceRail, runAction, SystemClock } from "consequence-rail";

const rail = new ConsequenceRail({
  signer: railSigner,
  clock: new SystemClock(),
  connector,
  connectorTrustedKeys: connector.trustedKeys(),
  actionClasses: [connector.actionClass],
  requireSimulation: true, // only if the definition has predict
});

const result = await runAction(rail, {
  ...connector.action({
    resource_id: "notes",
    parameters: { text: "Call the supplier back" },
    subject: { type: "agent", id: "ops-agent" },
    idempotency_key: "task-118",
  }),
  authorize: ({ proposal, action_digest }) => myPolicy(proposal, action_digest),
});
```

| `result.state` | `result.outcome` | Meaning |
| --- | --- | --- |
| `CLOSED` | `settled` | The postcondition held. |
| `CLOSED` | `compensated` | It failed, and the reserved remedy fixed it. |
| `CLOSED` | `disputed` | The result or the remedy could not be confirmed. A person decides. |
| `FAILED` | `null` | The connector confirmed that nothing took effect. The same key may be used again. |
| `DENIED` | `null` | Your policy said no. Nothing was reserved. |
| `UNKNOWN` or `REMEDY_UNKNOWN` | `null` | The target did not answer. Call `finishAction(rail, result.action_id)` later. |

If the rail refuses before the call, `runAction` throws a `RailError` with a
`code`, releases the reservation and leaves the action `REVOKED`. If the
connector fails later, while the case is being finished, `runAction` passes that
error on and the action stays open: call `finishAction` to continue.

Use your own Ed25519 keys through `createSigner`. The rail and the connector
need separate ones. The demo signers are public and prove nothing.

## Offer it to an agent over MCP

```js
const gateway = new McpGateway({
  rail,
  tools: [connector.tool({ name: "append_note", description: "Append one note." })],
  authorizer, // returns a signed AuthorizationDecision, or null to ask the caller for one
});
```

Build the rail with `requireSignedAuthorization: true`, so that the agent
cannot approve its own call. [`src/mcp-demo.js`](../src/mcp-demo.js) shows a
complete server and [`cmd/mcp.js`](../cmd/mcp.js) runs it over stdio. The
gateway answers clients on MCP 2026-07-28, 2025-11-25 and 2025-06-18.

If a client repeats a finished call with the same arguments, it gets the
recorded result. To run the same call again on purpose, it sends a new
`_meta["consequence-rail/idempotency_key"]`.

## Check the connector

```text
node ./cmd/crctl.js connector check examples/notes-connector.js
```

Your module's default export is a harness: an async function that receives
`{ clock, syntheticFaults }` and returns `{ connector, resource_id, parameters,
count, cleanup }` on a **scratch target**. The check calls it once for each test and
makes real changes there. It covers a normal call, the dry run, a duplicated
effect, a lost response, a lost remedy response, a request that never arrived, a reused key after a
restart, and a plan unwind.

`cleanup` and `count` are optional. If your target ignores a repeated key by
itself, the duplicated call settles with nothing to repair. The check then needs
`count(key)`, which reads the number of effects without using the connector.

A pass shows that the connector behaves under those faults on that target. It
says nothing about load, partial outages or the target's own guarantees.

## Before production

- Set `exclusiveCustody: true` only if nothing else holds a credential that can
  change the target. Otherwise the action can be bypassed, and proposals stay
  in `cooperative` mode. See [assurance modes](assurance-modes.md).
- Reservations and execution results are held in memory. After a restart the
  connector refuses a key that already has an effect, but an open case needs a
  person.
- Share a `FilePermitLedger` between rails and keep events in a
  `FileEventStore`. Read the [threat model](threat-model.md).
