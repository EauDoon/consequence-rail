// Integrity checks for a settlement bundle, in the browser, with WebCrypto.
//
// This recomputes every digest and checks every Ed25519 signature against
// the keys it is given. It does not replay the lifecycle rules; crctl bundle
// verify does that. A plain script with no imports, so the page also works
// when it is opened from disk.

(function (root) {
  "use strict";

  const encoder = new TextEncoder();
  const DIGEST = /^[A-Za-z0-9_-]{43}$/;
  // No signature covers these three objects themselves, so an added field
  // would go unnoticed.
  const BUNDLE_FIELDS = [
    "schema_version", "profile", "action", "recourse_reservation", "action_permit", "evidence_manifest",
    "outcome_evidence", "simulation_result", "settlement_receipt", "events", "trust_hint",
  ];
  const ACTION_FIELDS = ["action_id", "action_digest", "action_type", "resource_id_digest", "proposal"];
  const SIGNATURE_FIELDS = ["algorithm", "key_id", "value"];

  const extraField = (value, allowed) => Object.keys(value).find((key) => !allowed.includes(key));

  // The canonical form that src/canonical.js signs: keys in code-unit order,
  // no spaces, leaves as JSON.stringify writes them.
  function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
    if (value !== null && typeof value === "object") {
      return `{${Object.keys(value)
        .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
        .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
        .join(",")}}`;
    }
    return JSON.stringify(value);
  }

  function base64Url(bytes) {
    let text = "";
    for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
    return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function fromBase64(text) {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  }

  async function digest(value) {
    return base64Url(await crypto.subtle.digest("SHA-256", encoder.encode(canonicalJson(value))));
  }

  function without(value, field) {
    const copy = { ...value };
    delete copy[field];
    return copy;
  }

  const importedKeys = new Map();
  function importKey(spki) {
    if (!importedKeys.has(spki)) {
      importedKeys.set(spki, crypto.subtle.importKey("spki", fromBase64(spki), { name: "Ed25519" }, false, ["verify"]));
    }
    return importedKeys.get(spki);
  }

  /** Null when the signature holds, or one sentence saying why it does not. */
  async function signatureProblem(artifact, role, keys) {
    const signature = artifact?.signature;
    if (!signature || signature.algorithm !== "Ed25519" || typeof signature.value !== "string") return "It is not signed.";
    if (extraField(signature, SIGNATURE_FIELDS)) return "Its signature has an extra field.";
    const key = Object.hasOwn(keys, signature.key_id) ? keys[signature.key_id] : null;
    if (!key || key.role !== role) return `Signed by ${signature.key_id}, which this page does not trust as a ${role} key.`;
    let bytes;
    try {
      bytes = fromBase64(signature.value);
    } catch {
      return "The signature is not valid base64url.";
    }
    // Two spellings can decode to the same bytes. Only one is canonical.
    if (base64Url(bytes) !== signature.value) return "The signature is not valid base64url.";
    const signed = encoder.encode(canonicalJson(without(artifact, "signature")));
    const valid = await crypto.subtle.verify({ name: "Ed25519" }, await importKey(key.spki), bytes, signed);
    return valid ? null : "The content does not match its signature.";
  }

  async function eventProblem(events, keys) {
    if (!Array.isArray(events) || events.length === 0) return "The bundle has no events.";
    let previous = null;
    for (const [index, event] of events.entries()) {
      const at = `Event ${index + 1} of ${events.length}`;
      if (event?.sequence !== index || event.previous_hash !== previous || event.action_id !== events[0].action_id) {
        return `${at} does not follow the one before it.`;
      }
      const signed = without(event, "event_hash");
      const problem = await signatureProblem(signed, "rail", keys);
      if (problem) return `${at}: ${problem}`;
      if (event.event_hash !== await digest(signed)) return `${at} does not match its own hash.`;
      previous = event.event_hash;
    }
    return null;
  }

  async function bindingProblem(bundle) {
    const { action, recourse_reservation: reservation, action_permit: permit, settlement_receipt: receipt } = bundle;
    if (!action || !DIGEST.test(action.action_digest ?? "")) return "The bundle names no action.";
    const extra = extraField(bundle, BUNDLE_FIELDS) ?? extraField(action, ACTION_FIELDS);
    if (extra) return `The bundle has an extra field, ${extra}, that nothing signs.`;
    if (!DIGEST.test(action.resource_id_digest ?? "")) return "The bundle names no target.";
    if (!["audit", "receipt"].includes(bundle.profile) || !Array.isArray(bundle.outcome_evidence)) {
      return "The bundle does not say which parts it holds.";
    }
    if (bundle.schema_version !== receipt.schema_version.replace("settlement-receipt", "settlement-bundle")) {
      return "The bundle and the receipt use different formats.";
    }
    const proposed = bundle.events[0].payload;
    if (proposed.action_digest !== action.action_digest || proposed.action_type !== action.action_type) {
      return "The first event proposed a different action.";
    }
    if (action.action_id !== `act_${action.action_digest.slice(0, 20)}`) return "The action has the wrong id.";
    if (action.proposal) {
      if (await digest(action.proposal) !== action.action_digest) {
        return "The proposal is different from the one that was authorized.";
      }
      if (await digest(action.proposal.target.resource_id) !== action.resource_id_digest) {
        return "The action names a different target than its proposal.";
      }
    }
    for (const [name, artifact] of [["permit", permit], ["receipt", receipt], ["event log", bundle.events[0]]]) {
      if (artifact.action_id !== action.action_id) return `The ${name} belongs to a different action.`;
    }
    for (const [name, artifact] of [["reservation", reservation], ["permit", permit], ["receipt", receipt]]) {
      if (artifact.action_digest !== action.action_digest) return `The ${name} belongs to a different action.`;
    }
    if (permit.recourse_reservation_digest !== await digest(reservation)) return "The permit was issued against a different remedy.";
    if (bundle.profile === "audit" && permit.simulation_digest && !bundle.simulation_result) return "The dry run is missing.";
    if (bundle.simulation_result && permit.simulation_digest !== await digest(bundle.simulation_result)) {
      return "The permit was issued against a different dry run.";
    }
    if (receipt.recourse_reservation_digest !== await digest(reservation)) return "The receipt names a different remedy.";
    if (receipt.action_permit_digest !== await digest(permit)) return "The receipt names a different permit.";
    const evidence = await Promise.all(bundle.outcome_evidence.map(digest));
    const signedOver = canonicalJson(receipt.evidence_digests);
    if (canonicalJson(bundle.evidence_manifest) !== signedOver) return "The evidence list is not the one in the receipt.";
    // A receipt-profile bundle carries the evidence digests and nothing else.
    const complete = bundle.profile === "audit" ? canonicalJson(evidence) === signedOver && action.proposal : evidence.length === 0;
    if (!complete) return "The receipt was signed over different evidence.";
    const last = bundle.events.at(-1);
    if (receipt.event_chain_head !== last.event_hash) return "The receipt closes a different event chain.";
    const outcome = receipt.outcome;
    if (last.payload?.to_state !== "CLOSED" || last.payload.reason_code !== `SETTLEMENT_${String(outcome).toUpperCase()}`) {
      return "The receipt's outcome is not the one the last event recorded.";
    }
    return null;
  }

  async function artifactProblem(bundle, keys) {
    const artifacts = [
      ["reservation", bundle.recourse_reservation, "rail"],
      ["connector's commitment", bundle.recourse_reservation?.connector_commitment, "connector"],
      ["permit", bundle.action_permit, "rail"],
      ...(bundle.simulation_result ? [["dry run", bundle.simulation_result, "connector"]] : []),
      ...(bundle.outcome_evidence ?? []).map((item) => ["evidence", item, "rail"]),
    ];
    for (const [name, artifact, role] of artifacts) {
      const problem = await signatureProblem(artifact, role, keys);
      if (problem) return `The ${name}: ${problem}`;
    }
    return null;
  }

  const CHECKS = [
    { id: "events", label: "Every event follows the last and is signed", run: (bundle, keys) => eventProblem(bundle.events, keys) },
    { id: "artifacts", label: "The remedy, permit and evidence are signed", run: artifactProblem },
    { id: "receipt", label: "The receipt is signed by the rail", run: (bundle, keys) => signatureProblem(bundle.settlement_receipt, "rail", keys) },
    { id: "bindings", label: "All of them describe the same action", run: bindingProblem },
  ];

  /**
   * @param {object} bundle A parsed settlement bundle.
   * @param {object} keys { [key_id]: { role: "rail" | "connector", spki } }
   * @returns {Promise<{ valid: boolean, checks: { id, label, problem }[] }>}
   */
  async function verifyIntegrity(bundle, keys) {
    if (bundle === null || typeof bundle !== "object" || Array.isArray(bundle) || !bundle.settlement_receipt) {
      throw new Error("This is not a settlement bundle.");
    }
    const checks = [];
    for (const { id, label, run } of CHECKS) {
      let problem;
      try {
        problem = await run(bundle, keys);
      } catch {
        problem = "This part is missing or malformed.";
      }
      checks.push({ id, label, problem });
    }
    return { valid: checks.every((check) => check.problem === null), checks };
  }

  /** Whether this browser can check Ed25519 signatures at all. */
  async function supported(keys) {
    try {
      await importKey(Object.values(keys)[0].spki);
      return true;
    } catch {
      return false;
    }
  }

  root.RailVerify = { canonicalJson, digest, supported, verifyIntegrity };
})(typeof window === "undefined" ? globalThis : window);
