import { lstatSync, mkdirSync, opendirSync } from "node:fs";
import { join } from "node:path";
import { MAX_ARTIFACT_BYTES, readArtifactFile, serializeArtifact, writeExclusiveArtifactText } from "./artifact-files.js";
import { CASE_FORMAT, MAX_REVISIONS, applyRecord, freshState, insist, makeRecord } from "./closeout-case.js";

const base = "base.json";
const revisionFile = revision => "revision-" + String(revision).padStart(4, "0") + ".json";
const compact = value => JSON.stringify(value) + "\n";

function directory(dir) {
  insist(lstatSync(dir).isDirectory(), "Expected a local case directory.");
}
function assertHead(state, expected) {
  insist(typeof expected === "string" && expected === state.head,
    "An independently retained matching case head is required.", "CASE_HEAD_MISMATCH");
}
function archive(events, state) {
  return { format: CASE_FORMAT, events, head: state.head };
}
function replay(input) {
  insist(input && typeof input === "object" && Object.keys(input).length === 3 &&
    input.format === CASE_FORMAT && Array.isArray(input.events) && input.events.length > 0 &&
    input.events.length <= MAX_REVISIONS, "Invalid case archive.");
  const state = freshState();
  for (const record of input.events) applyRecord(state, record);
  assertHead(state, input.head);
  return { state, events: input.events };
}

/** Publish the whole starting checkpoint atomically, including a multi-revision restore. */
function initialize(dir, input) {
  const serialized = serializeArtifact(input);
  try { mkdirSync(dir, { mode: 0o700 }); }
  catch (err) { if (err.code !== "EEXIST") throw err; }
  directory(dir);
  const listing = opendirSync(dir);
  try {
    for (let item; (item = listing.readSync());) {
      insist(item.name.startsWith(".crctl-output-") && item.isDirectory(),
        "A new or empty dedicated case directory is required.", "CASE_ALREADY_EXISTS");
    }
  } finally { listing.closeSync(); }
  writeExclusiveArtifactText(join(dir, base), serialized);
}

export function openCase(dir, actor, data) {
  const state = freshState(), first = makeRecord(state, "open", actor, data);
  applyRecord(state, first);
  initialize(dir, archive([first], state));
  return state;
}

export function readCase(dir, expected) {
  directory(dir);
  const listing = opendirSync(dir);
  const files = [];
  let size = 0;
  try {
    for (let item; (item = listing.readSync());) {
      if (item.isDirectory() && item.name.startsWith(".crctl-output-")) continue;
      insist(item.isFile() && (item.name === base || /^revision-[0-9]{4}\.json$/.test(item.name)) &&
        files.length < MAX_REVISIONS, "Unexpected case directory contents.", "CASE_INTEGRITY");
      size += lstatSync(join(dir, item.name)).size;
      insist(size <= 2 * MAX_ARTIFACT_BYTES, "Case journal exceeds the storage budget.");
      files.push(item.name);
    }
  } finally { listing.closeSync(); }
  files.sort();
  insist(files.shift() === base, "Missing case registration or restore checkpoint.", "CASE_INTEGRITY");
  const journal = replay(readArtifactFile(join(dir, base)));
  for (const name of files) {
    insist(name === revisionFile(journal.state.revision + 1), "Missing case revision.", "CASE_INTEGRITY");
    const record = readArtifactFile(join(dir, name));
    applyRecord(journal.state, record);
    journal.events.push(record);
  }
  if (expected !== undefined) assertHead(journal.state, expected);
  return journal;
}

export function appendCase(dir, journal, expected, type, actor, data) {
  const { state, events } = journal;
  assertHead(state, expected);
  const record = makeRecord(state, type, actor, data);
  applyRecord(state, record);
  // Reserve enough space to round-trip every successful change as one bounded archive.
  serializeArtifact(archive([...events, record], state));
  // All writers on a given head contend for exactly the same exclusive file.
  writeExclusiveArtifactText(join(dir, revisionFile(state.revision)), compact(record));
  return state;
}

export function exportCase(journal, target) {
  const data = archive(journal.events, journal.state);
  writeExclusiveArtifactText(target, serializeArtifact(data));
}
export function restoreCase(dir, input, expected) {
  const journal = replay(input);
  assertHead(journal.state, expected);
  initialize(dir, input);
  return journal.state;
}
