// A complete custom connector with a real effect: it appends one line to a
// JSON Lines file. Copy this file and replace the four target functions to
// put your own tool behind the rail. docs/connector-guide.md explains each.
//
//   node examples/notes-connector.js notes.jsonl "Call the supplier back"
//   node cmd/crctl.js connector check examples/notes-connector.js
//
// One process may write the file at a time.

import { appendFile, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  ConsequenceRail,
  createDemoConnectorSigner,
  createDemoSigner,
  defineConnector,
  digest,
  runAction,
  SystemClock,
} from "../src/index.js";

async function readText(file) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

async function readNotes(file) {
  return (await readText(file)).split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
}

async function addNote(file, note) {
  // The last line of an existing file may have no line break yet.
  const separator = /[^\n]$/.test(await readText(file)) ? "\n" : "";
  await appendFile(file, `${separator}${JSON.stringify(note)}\n`);
}

async function removeNotes(file, shouldRemove) {
  const kept = (await readNotes(file)).filter((note, index) => !shouldRemove(note, index));
  await writeFile(`${file}.tmp`, kept.map((note) => `${JSON.stringify(note)}\n`).join(""));
  await rename(`${file}.tmp`, file);
}

export function createNotesConnector({ file, ...options }) {
  return defineConnector({
    name: "notes-file",
    resource_type: "notebook",
    action: {
      action_type: "local.note.append/v1",
      parameters: { text: { type: "string", max_length: 500 } },
      recourse: { scope_field: "max_quantity", covers_parameter: null, kinds: ["reverse"] },
      evidence_bindings: [{ fact: "text", parameter: "text" }],
    },
    remedy_capability: "remove-lines",
    remedy_limit: 1,

    // What must be true for the call to count as done, and after an unwind.
    postcondition: ({ text }) => ({ lines: 1, text }),
    unwind_postcondition: () => ({ lines: 0 }),

    // The effect. The key travels with it, so find can recognise it later.
    async perform({ parameters, key }) {
      await addNote(file, { key, text: parameters.text });
      return key;
    },
    // Is the effect there? Asked after a lost response instead of a retry.
    async find({ key }) {
      return { effect: (await readNotes(file)).some((note) => note.key === key) ? "present" : "absent" };
    },
    // Facts for the postcondition, read from the target itself.
    async observe({ key }) {
      const mine = (await readNotes(file)).filter((note) => note.key === key);
      return { lines: mine.length, text: mine[0]?.text ?? null };
    },
    // Repair keeps the approved line and drops extras. Unwind drops them all.
    async remedy({ key, purpose, limit }) {
      const mine = (await readNotes(file)).flatMap((note, index) => (note.key === key ? [index] : []));
      const extra = purpose === "unwind" ? mine : mine.slice(1);
      if (extra.length === 0 || extra.length > limit) return null;
      await removeNotes(file, (note, index) => extra.includes(index));
      return key;
    },
    // Optional dry run: the facts perform would lead to.
    predict: ({ parameters }) => ({ lines: 1, text: parameters.text }),
  }, options);
}

/** The scratch target that `crctl connector check` uses. */
export default async function createHarness({ clock, syntheticFaults }) {
  const directory = await mkdtemp(join(tmpdir(), "rail-notes-"));
  const file = join(directory, "notes.jsonl");
  return {
    connector: createNotesConnector({ file, clock, syntheticFaults, signer: createDemoConnectorSigner() }),
    resource_id: "scratch",
    parameters: { text: "A line from the connector check" },
    cleanup: () => rm(directory, { recursive: true }),
  };
}

async function main([file, text]) {
  if (!file || !text) {
    process.stderr.write("Usage: node examples/notes-connector.js <file.jsonl> <text>\n");
    process.exitCode = 1;
    return;
  }
  const clock = new SystemClock();
  // Demo signers have public keys that anyone can derive. Use createSigner
  // with your own Ed25519 keys for anything beyond a trial.
  const connector = createNotesConnector({ file, clock, signer: createDemoConnectorSigner() });
  const rail = new ConsequenceRail({
    signer: createDemoSigner(),
    clock,
    connector,
    connectorTrustedKeys: connector.trustedKeys(),
    actionClasses: [connector.actionClass],
    requireSimulation: true,
  });
  const result = await runAction(rail, {
    ...connector.action({
      resource_id: "notes",
      parameters: { text },
      subject: { type: "agent", id: "example-agent" },
      idempotency_key: `note:${clock.now()}`,
    }),
    // Your policy goes here. This one allows short notes only.
    authorize: ({ proposal }) => ({
      allow: proposal.parameters.text.length <= 200,
      policy_id: "short-notes/v1",
      policy_digest: digest({ max_length: 200 }),
    }),
  });
  process.stdout.write(`${JSON.stringify({ state: result.state, outcome: result.outcome, receipt_digest: result.receipt_digest }, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
