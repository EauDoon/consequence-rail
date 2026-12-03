import { lstatSync, mkdirSync, opendirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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

/** A journal owns its directory. Publishing an ordinary file or child case there
 * would make the original unreadable on its next replay. Resolve directory aliases. */
function guardDestination(destination) {
  let parent = realpathSync(dirname(resolve(destination)));
  for (;;) {
    const checkpoint = join(parent, base);
    const stat = lstatSync(checkpoint, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.size <= MAX_ARTIFACT_BYTES) {
      let candidate;
      try { candidate = readArtifactFile(checkpoint); } catch { /* An unrelated base.json. */ }
      insist(candidate?.format !== CASE_FORMAT || !Array.isArray(candidate.events),
        "Choose a destination outside the operator case directory.", "CASE_DESTINATION_INSIDE");
    }
    const next = dirname(parent);
    if (next === parent) return;
    parent = next;
  }
}

export function pinnedArchive(input, expected) {
  const journal = replay(input);
  assertHead(journal.state, expected);
  return journal;
}

/** Publish the whole starting checkpoint atomically, including a multi-revision restore. */
function initialize(dir, input) {
  const serialized = serializeArtifact(input);
  dir = resolve(dir);
  guardDestination(dir);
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

export function readCase(dir, expected, salvage = false) {
  directory(dir);
  const listing = opendirSync(dir);
  const files = [];
  let size = 0, ignored = 0;
  try {
    for (let item; (item = listing.readSync());) {
      if (item.isDirectory() && item.name.startsWith(".crctl-output-")) continue;
      if (salvage && item.name !== base && !item.name.startsWith("revision-")) {
        // Archives and successor directories created by an earlier CLI are untracked.
        // Do not open, remove, or enumerate their contents. A separate head is mandatory.
        insist(++ignored <= 1024, "Too many unrelated entries in the legacy case directory.");
        continue;
      }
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
  if (expected !== undefined || salvage) assertHead(journal.state, expected);
  return { ...journal, ignored_entries: ignored };
}

export function prepareCaseRecord(journal, expected, type, actor, data) {
  const { state, events } = journal;
  assertHead(state, expected);
  const record = makeRecord(state, type, actor, data);
  applyRecord(state, record);
  // Reserve enough space to round-trip every successful change as one bounded archive.
  serializeArtifact(archive([...events, record], state));
  return record;
}

export function appendCase(dir, journal, expected, type, actor, data) {
  const { state } = journal;
  const record = prepareCaseRecord(journal, expected, type, actor, data);
  // All writers on a given head contend for exactly the same exclusive file.
  writeExclusiveArtifactText(join(dir, revisionFile(state.revision)), compact(record));
  return state;
}

export function writeCaseArtifact(target, value) {
  guardDestination(target);
  writeExclusiveArtifactText(target, serializeArtifact(value));
}
export function exportCase(journal, target) {
  writeCaseArtifact(target, archive(journal.events, journal.state));
}
export function restoreCase(dir, input, expected) {
  const journal = pinnedArchive(input, expected);
  initialize(dir, input);
  return journal.state;
}
