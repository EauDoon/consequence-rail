// Argument parsing for cmd/crctl.js. It lives here, not in the command file,
// because crctl runs main() on import and so cannot be unit-tested in place.

import { MAX_AUDIT_ORIGINALS } from "./case-source-audit.js";
import { RailError } from "./errors.js";

export const VALUE_FLAGS = Object.freeze({
  "--fault": "fault",
  "--scenario": "scenario",
  "--result": "result",
  "--assurance": "assurance",
  "--out": "out",
  "--at": "at",
  "--scan-revision": "scan-revision",
  "--since-revision": "since-revision",
  "--next-for": "next-for",
  "--predecessor-archive": "predecessor-archive",
  "--supporting-document": "supporting-document",
  "--expect-digest": "expect-digest",
  "--from-head": "from-head",
  "--adopted-original": "adopted-original",
  "--adopted-support": "adopted-support",
  "--at-original": "at-original",
  "--at-support": "at-support",
  "--change-id": "change-id",
  "--link": "link",
  "--prior-original": "prior-original",
  "--prior-support": "prior-support",
  "--chain-receipt": "chain-receipt",
  "--chain-decision": "chain-decision",
  "--owner-record": "owner-record",
  "--expect-owner-digest": "expect-owner-digest",
  "--expect-other-digest": "expect-other-digest",
  "--require-outcome": "require-outcome",
  "--trusted-keys": "trusted-keys",
  "--expect-checkpoint": "expect-checkpoint",
});

export const BOOL_FLAGS = Object.freeze({
  "--unassigned": "unassigned",
  "--json": "json",
  "--markdown": "markdown",
  "--summary": "summary",
  "--require-qualified": "require-qualified",
  "--allow-receipt-profile": "allow-receipt-profile",
  "--commit": "commit",
  "--compare": "compare",
});

// An unpadded base64url SHA-256 digest starts with "-" about 1 time in 64.
// No flag name has this shape, so a digest pin may begin with a dash.
const DIGEST_PIN_FLAGS = new Set(["--expect-digest", "--expect-other-digest", "--from-head", "--expect-owner-digest", "--change-id"]);
const DIGEST_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function usage(message) {
  return new RailError("USAGE_INVALID", `${message} Run with --help.`);
}

function acceptsNextValue(flag, value) {
  if (value === undefined) return false;
  if (!value.startsWith("-")) return true;
  return DIGEST_PIN_FLAGS.has(flag) && DIGEST_TOKEN.test(value);
}

export const MAX_ADOPTION_LINKS = 16;
const repeatLimits = new Map([
  ["chain-receipt", MAX_ADOPTION_LINKS], ["chain-decision", MAX_ADOPTION_LINKS],
  ["adopted-original", MAX_AUDIT_ORIGINALS], ["adopted-support", 256],
  ["at-original", 4096], ["at-support", 4096],
  ["prior-original", MAX_AUDIT_ORIGINALS], ["prior-support", 256],
  ["predecessor-archive", 16], ["supporting-document", 256],
]);

export function parseCliArgs(args) {
  const positional = [];
  const options = {};
  const setValue = (flag, name, value) => {
    if (repeatLimits.has(name)) {
      const files = options[name] ?? [];
      const limit = repeatLimits.get(name);
      if (files.length >= limit) throw usage("Too many values for --" + name + " (maximum " + limit + ").");
      files.push(value);
      options[name] = files;
      return;
    }
    if (Object.hasOwn(options, name)) {
      throw usage(`Flag ${flag} was supplied more than once.`);
    }
    options[name] = value;
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--") {
      positional.push(...args.slice(index + 1));
      break;
    }
    if (!arg.startsWith("-")) {
      positional.push(arg);
      continue;
    }
    const separator = arg.startsWith("--") ? arg.indexOf("=") : -1;
    if (separator !== -1) {
      const flag = arg.slice(0, separator);
      const value = arg.slice(separator + 1);
      if (Object.hasOwn(BOOL_FLAGS, flag)) {
        throw usage(`Flag ${flag} does not take a value.`);
      }
      if (!Object.hasOwn(VALUE_FLAGS, flag)) {
        throw usage(`Unknown flag ${flag}.`);
      }
      if (value === "") {
        throw usage(`${flag} requires a value.`);
      }
      setValue(flag, VALUE_FLAGS[flag], value);
      continue;
    }
    if (Object.hasOwn(BOOL_FLAGS, arg)) {
      setValue(arg, BOOL_FLAGS[arg], true);
      continue;
    }
    if (Object.hasOwn(VALUE_FLAGS, arg)) {
      const value = args[index + 1];
      if (!acceptsNextValue(arg, value)) {
        throw usage(`${arg} requires a value.`);
      }
      setValue(arg, VALUE_FLAGS[arg], value);
      index += 1;
      continue;
    }
    throw usage(`Unknown flag ${arg}.`);
  }
  return { positional, options };
}
