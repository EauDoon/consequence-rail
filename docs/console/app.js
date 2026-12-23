// The console page: replays recorded runs on a track diagram, checks their
// bundles in the browser, and switches the code samples. data.js holds the
// runs and verify.js the checks. A plain script, so it also runs from disk.

(function () {
  "use strict";

  const { runs, keys } = window.RAIL_DATA;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const narrow = window.matchMedia("(max-width: 900px)");
  const $ = (id) => document.getElementById(id);

  function make(tag, attributes = {}, text) {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    if (text !== undefined) element.textContent = text;
    return element;
  }

  // ---- The track ----
  // Stations sit at [distance, lane]. Lane 0 is the main line, -1 the loop
  // for an unknown result, 1 the remedy siding, 2 the disputed line.

  const STATIONS = {
    propose: { at: [0, 0], name: "Propose" },
    authorize: { at: [1, 0], name: "Authorize" },
    reserve: { at: [2, 0], name: "Reserve" },
    permit: { at: [3, 0], name: "Permit" },
    execute: { at: [4, 0], name: "Execute" },
    verify: { at: [5.4, 0], name: "Verify" },
    settled: { at: [8, 0], name: "Settled", end: true },
    status: { at: [4.75, -1], name: "Ask tool" },
    noeffect: { at: [6.3, -1], name: "No effect", end: true },
    refused: { at: [3, 1], name: "Refused", end: true },
    remedy: { at: [6.2, 1], name: "Remedy" },
    recheck: { at: [7.1, 1], name: "Recheck" },
    compensated: { at: [8, 1], name: "Compensated", end: true },
    disputed: { at: [8, 2], name: "Disputed", end: true },
  };
  const LINKS = [
    ["propose", "authorize"],
    ["authorize", "reserve"],
    ["reserve", "permit"],
    ["permit", "execute"],
    ["execute", "verify"],
    ["verify", "settled"],
    ["execute", "status", [4.1, 0], [4.45, -1]],
    ["status", "verify", [4.9, -1], [5.25, 0]],
    ["status", "noeffect"],
    ["reserve", "refused", [2.27, 0], [2.62, 1]],
    ["verify", "remedy", [5.55, 0], [5.9, 1]],
    ["remedy", "recheck"],
    ["recheck", "compensated"],
    ["verify", "disputed", [5.55, 0], [6.25, 2]],
    ["remedy", "disputed", [6.35, 1], [6.7, 2]],
    ["recheck", "disputed", [7.25, 1], [7.6, 2]],
  ].map(([from, to, ...bends]) => ({ from, to, points: [STATIONS[from].at, ...bends, STATIONS[to].at] }));
  const GATE = [2.6, 0];

  const STATE_STATION = {
    PROPOSED: "propose",
    AUTHORIZED: "authorize",
    RECOURSE_RESERVED: "reserve",
    PERMITTED: "permit",
    EXECUTING: "execute",
    EXECUTED: "execute",
    UNKNOWN: "status",
    FAILED: "noeffect",
    VERIFYING: "verify",
    SATISFIED: "verify",
    BREACHED: "verify",
    REMEDY_DUE: "verify",
    INCONCLUSIVE: "verify",
    REMEDIATING: "remedy",
    REMEDY_FAILED: "remedy",
    REMEDY_VERIFYING: "recheck",
    REMEDIATED: "recheck",
    REMEDY_INCONCLUSIVE: "recheck",
  };

  const LAYOUTS = {
    landscape: {
      size: [1200, 344],
      place: ([distance, lane]) => [52 + distance * 134, 126 + lane * 84],
      // Above the line where a branch leaves below it, and under it elsewhere.
      label: ([x, y], { at: [, lane], end }) => [x, lane < 0 || (lane === 1 && !end) ? y - 20 : y + 36, "middle"],
      gate: ([x, y]) => ({ post: [x - 5, y - 38], arm: [x, y - 30, x, y + 14], turn: -78 }),
      stop: ([x, y]) => [x + 27, y - 13, x + 27, y + 13],
    },
    portrait: {
      size: [376, 616],
      place: ([distance, lane]) => [128 + lane * 92, 26 + distance * 66],
      label: ([x, y], { end }) => (end ? [x, y + 50, "middle"] : [x + 15, y + 5, "start"]),
      gate: ([x, y]) => ({ post: [x - 38, y - 5], arm: [x - 30, y, x + 14, y], turn: 78 }),
      stop: ([x, y]) => [x - 13, y + 27, x + 13, y + 27],
    },
  };

  const SVG = "http://www.w3.org/2000/svg";
  function draw(tag, attributes, parent, text) {
    const element = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    if (text !== undefined) element.textContent = text;
    parent.append(element);
    return element;
  }

  let view;
  function buildTrack() {
    const name = narrow.matches ? "portrait" : "landscape";
    const layout = LAYOUTS[name];
    const [width, height] = layout.size;
    $("track").dataset.layout = name;
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("role", "img");
    svg.setAttribute("class", name);
    const path = (points) => `M${points.map((point) => layout.place(point).join(" ")).join("L")}`;
    const beds = draw("g", {}, svg);
    const rails = draw("g", {}, svg);
    const links = LINKS.map((link) => {
      draw("path", { class: "sleepers", d: path(link.points), "stroke-width": 16, "stroke-dasharray": "3 8" }, beds);
      return { ...link, rail: draw("path", { class: "rail", d: path(link.points) }, rails) };
    });
    const gate = layout.gate(layout.place(GATE));
    draw("rect", { class: "post", x: gate.post[0], y: gate.post[1], width: 10, height: 10 }, svg);
    const [x1, y1, x2, y2] = gate.arm;
    const arm = draw("line", { class: "gate", x1, y1, x2, y2 }, svg);
    arm.style.transformOrigin = `${x1}px ${y1}px`;
    const carriage = draw("g", {}, svg);
    draw("rect", { class: "carriage", x: -21, y: -8, width: 42, height: 16, rx: 3 }, carriage);
    const stations = {};
    for (const [id, station] of Object.entries(STATIONS)) {
      const point = layout.place(station.at);
      const parts = [];
      if (station.end) {
        const [ax, ay, bx, by] = layout.stop(point);
        parts.push(draw("line", { class: "stop", x1: ax, y1: ay, x2: bx, y2: by }, svg));
      } else {
        parts.push(draw("circle", { class: "lamp", cx: point[0], cy: point[1], r: 7 }, svg));
      }
      const [x, y, anchor] = layout.label(point, station);
      parts.push(draw("text", { class: "name", x, y, "text-anchor": anchor }, svg, station.name));
      stations[id] = parts;
    }
    // The carriage travels over the lamps.
    svg.append(carriage);
    $("track").replaceChildren(svg);
    view = { svg, layout, links, stations, arm, gateTurn: gate.turn, carriage, at: null };
  }

  /** The bends between two stations, or a straight cut when they do not join. */
  function route(from, to) {
    if (from === to) return [STATIONS[to].at];
    const open = [[from, []]];
    const seen = new Set([from]);
    while (open.length > 0) {
      const [here, points] = open.shift();
      for (const link of LINKS) {
        if (link.from !== here || seen.has(link.to)) continue;
        const next = [...points, ...link.points];
        if (link.to === to) return next;
        seen.add(link.to);
        open.push([link.to, next]);
      }
    }
    return [STATIONS[to].at];
  }

  let travel;
  function moveCarriage(to, animate) {
    const { layout, carriage } = view;
    const from = view.at;
    view.at = to;
    travel?.cancel();
    const resting = layout.place(STATIONS[to].at);
    const upright = layout === LAYOUTS.portrait ? 90 : 0;
    const transform = ([x, y], angle) => `translate(${x}px, ${y}px) rotate(${angle}deg)`;
    carriage.style.transform = transform(resting, upright);
    if (!animate || from === null || from === to || reducedMotion.matches) return;
    const points = route(from, to).map(layout.place)
      .filter((point, index, all) => index === 0 || point[0] !== all[index - 1][0] || point[1] !== all[index - 1][1]);
    if (points.length < 2) return;
    const lengths = points.slice(1).map((point, index) => Math.hypot(point[0] - points[index][0], point[1] - points[index][1]));
    const total = lengths.reduce((sum, length) => sum + length, 0);
    let covered = 0;
    const frames = [];
    points.slice(1).forEach((point, index) => {
      const start = points[index];
      const angle = (Math.atan2(point[1] - start[1], point[0] - start[0]) * 180) / Math.PI;
      frames.push({ transform: transform(start, angle), offset: covered / total });
      covered += lengths[index];
      frames.push({ transform: transform(point, angle), offset: Math.min(1, covered / total) });
    });
    travel = carriage.animate(frames, { duration: 620, easing: "cubic-bezier(.45, 0, .2, 1)" });
  }

  // ---- What each event means ----

  const MEANING = {
    ACTION_PROPOSED: ["The agent proposes one exact action", "The ticket, the text and the condition for success are fixed now. Any later change gives a different action."],
    POLICY_ALLOWED: ["Policy allows it", "Permission alone does not let the action run. It still has no way back."],
    RECOURSE_VERIFIED: ["The ticket tool reserves the undo", "It signs a promise to delete one comment if this goes wrong. The gate opens."],
    SIMULATION_ACCEPTED: ["A dry run looks right", "The tool predicts one matching comment. Nothing has been posted."],
    PERMIT_ISSUED: ["One permit is issued", "It works once, for this action only."],
    PERMIT_CONSUMED: ["The permit is spent", "The rail calls the tool. This permit can never be used again."],
    CONNECTOR_EXECUTED: ["The tool says it is done", "The rail records that answer, then checks it."],
    EXECUTION_AMBIGUOUS: ["No answer comes back", "The comment may or may not be there. A retry could post it twice, so the rail does not retry."],
    STATUS_CONFIRMED_EXECUTED: ["The tool finds the comment", "The first call had worked. Only its answer was lost."],
    STATUS_CONFIRMED_NO_EFFECT: ["The tool finds nothing", "The call never took effect, so there is nothing to undo."],
    OUTCOME_VERIFICATION_STARTED: ["The rail looks at the ticket", "It reads the real comments and compares them with the condition fixed at the start."],
    EVIDENCE_ACCEPTED: ["The evidence is fresh and signed", "The rail keeps what it saw as part of the record."],
    SIMULATION_COMPARED: ["The dry run is compared with the result", "Any difference is written down."],
    POSTCONDITION_SATISFIED: ["The condition holds", "There is exactly one comment, and its text matches."],
    POSTCONDITION_BREACHED: ["The condition fails", "There are two comments where one was approved."],
    RESERVED_REMEDY_DUE: ["The reserved undo is due", "No new permission is needed. The remedy was agreed before the action ran."],
    REMEDY_STARTED: ["The tool deletes the extra comment", "It may delete one comment, and only one that this action made."],
    REMEDY_EXECUTION_CONFIRMED: ["The tool says the extra one is gone", "The rail does not take its word for it. It looks again."],
    REMEDY_EVIDENCE_ACCEPTED: ["The ticket is read a second time", "One comment remains."],
    REMEDY_VERIFIED: ["The remedy worked", "The condition holds again."],
    REMEDY_CONNECTOR_FAILED: ["The remedy fails", "Both comments are still there. The rail does not improvise another fix."],
    EVIDENCE_REJECTED: ["The evidence is an hour old", "Old evidence cannot show what is true now, so the rail refuses it."],
    EVIDENCE_STALE: ["The result cannot be confirmed", "The comment may well be right. The rail does not guess."],
    RECOURSE_FINALIZED: ["The reservation is closed", "The undo was used, or is no longer needed."],
    RECOURSE_STATUS_RECORDED: ["The reservation stays on record", "A person can still use it while the case is open."],
    SETTLEMENT_SETTLED: ["Settled", "The action did what was approved. The receipt is signed."],
    SETTLEMENT_COMPENSATED: ["Compensated", "It went wrong, and the reserved undo put it right. The receipt says both."],
    SETTLEMENT_DISPUTED: ["Disputed", "The rail could not confirm a good result. The receipt says so, and a person takes over."],
    REFUSED: ["Refused before it runs", "The email tool has no way to unsend a message, so no remedy can be reserved. The email is never sent."],
  };
  const EMAIL_MEANING = {
    ACTION_PROPOSED: ["The agent proposes to send an email", "The recipient, the subject and the condition for success are fixed now."],
  };
  const NO_EFFECT_MEANING = {
    RECOURSE_FINALIZED: ["No effect", "Nothing was posted and nothing is owed. The reserved undo is released."],
  };

  function describe(run, index) {
    const events = run.bundle?.events ?? run.events;
    const event = events[index];
    if (!event) return { station: "refused", key: "REFUSED", raw: `reserveRecourse refused: ${run.refusal}` };
    const { from_state: from, to_state: to, reason_code: reason } = event.payload;
    if (event.event_type !== "STATE_TRANSITION") {
      return { key: event.event_type, raw: `${event.event_type} by ${event.actor}`, station: index === 0 ? "propose" : null };
    }
    return { key: reason, raw: `${from} to ${to}, ${reason}`, station: to === "CLOSED" ? run.outcome : STATE_STATION[to] };
  }

  // ---- The player ----

  let run = runs[0];
  let position = 0;
  let timer = null;

  const lastStep = () => run.steps.length - 1;

  function visited(until) {
    const stations = [];
    for (let index = 0; index <= until; index += 1) {
      const { station } = describe(run, index);
      if (station && station !== stations.at(-1)) stations.push(station);
      // The refused run stops at Reserve before it leaves the main line.
      if (index < lastStep() && describe(run, index + 1).key === "REFUSED" && until > index) stations.push("reserve");
    }
    return stations;
  }

  function show(index, { animate = true } = {}) {
    position = Math.max(0, Math.min(index, lastStep()));
    const step = describe(run, position);
    const path = visited(position);
    const ended = position === lastStep();
    const tone = run.outcome ?? (run.refusal ? "refused" : "open");

    view.svg.setAttribute("class", `${view.svg.classList[0]} tone-${tone}${ended ? " ended" : ""}`);
    for (const [id, parts] of Object.entries(view.stations)) {
      const lit = path.includes(id);
      for (const part of parts) {
        part.classList.toggle("lit", lit);
        part.classList.toggle("end", ended && lit && id === path.at(-1));
      }
    }
    for (const link of view.links) {
      const lit = path.some((id, at) => id === link.from && path[at + 1] === link.to);
      link.rail.classList.toggle("lit", lit);
      // Branches share their first stretch, so a lit rail goes on top.
      if (lit) link.rail.parentNode.append(link.rail);
    }
    const reserved = path.includes("permit") || step.key === "RECOURSE_VERIFIED" || step.key === "SIMULATION_ACCEPTED";
    view.arm.classList.toggle("open", reserved);
    view.arm.style.transform = reserved ? `rotate(${view.gateTurn}deg)` : "none";
    moveCarriage(path.at(-1), animate);

    const special = run.refusal ? EMAIL_MEANING : run.state === "FAILED" ? NO_EFFECT_MEANING : {};
    const [title, text] = special[step.key] ?? MEANING[step.key];
    $("now-title").textContent = title;
    $("now-text").textContent = text;
    $("now-raw").textContent = step.raw;
    view.svg.setAttribute("aria-label", `Track diagram. Step ${position + 1} of ${run.steps.length}: ${title}.`);

    const { calls, comments } = run.steps[position];
    $("calls").replaceChildren(...[["Execute", calls.execute], ["Ask for status", calls.status], ["Remedy", calls.remedy]].map(([name, count]) => {
      const row = make("div");
      row.append(make("dt", {}, name), make("dd", {}, String(count)));
      return row;
    }));
    $("panel-title").textContent = run.refusal
      ? "An agent tries to send an email. Pick what happens."
      : "An agent posts one comment on a support ticket. Pick what happens.";
    $("calls-title").textContent = run.refusal ? "Calls to the email tool" : "Calls to the ticket tool";
    $("ticket-title").textContent = run.refusal ? "In the outbox" : "On the ticket";
    const items = comments.map((status, index) => {
      const item = make("li", status === "deleted" ? { class: "gone" } : {});
      item.append(make("span", {}, `Comment ${index + 1}`), status === "deleted" ? " deleted" : "");
      return item;
    });
    $("ticket").replaceChildren(...(items.length ? items : [make("li", { class: "none" }, run.refusal ? "No email was sent" : "No comment")]));

    $("scrub").value = String(position);
    $("scrub").setAttribute("aria-valuetext", title);
    $("count").textContent = `${position + 1} of ${run.steps.length}`;
    $("back").disabled = position === 0;
    $("step").disabled = ended;
  }

  function pause() {
    clearInterval(timer);
    timer = null;
    $("play").textContent = position === lastStep() ? "Replay" : "Play";
  }

  function play() {
    if (position === lastStep()) show(0, { animate: false });
    $("play").textContent = "Pause";
    timer = setInterval(() => {
      show(position + 1);
      if (position === lastStep()) pause();
    }, 1150);
  }

  function choose(next, { autoplay = true } = {}) {
    clearInterval(timer);
    timer = null;
    run = next;
    for (const chip of $("incidents").children) chip.setAttribute("aria-pressed", String(chip.dataset.run === run.id));
    $("scrub").max = String(lastStep());
    // Without motion, show the finished run. The steps are there to walk back.
    show(reducedMotion.matches ? lastStep() : 0, { animate: false });
    pause();
    if (autoplay && !reducedMotion.matches) play();
    if (run.bundle) useBundle(run.bundle);
  }

  for (const item of runs) {
    const chip = make("button", { type: "button", class: "chip", "data-run": item.id, "aria-pressed": "false" }, item.label);
    chip.addEventListener("click", () => choose(item));
    $("incidents").append(chip);
  }
  $("play").addEventListener("click", () => (timer === null ? play() : pause()));
  const jump = (index) => { show(index); pause(); };
  $("back").addEventListener("click", () => jump(position - 1));
  $("step").addEventListener("click", () => jump(position + 1));
  $("scrub").addEventListener("input", (event) => jump(Number(event.target.value)));
  narrow.addEventListener("change", () => { buildTrack(); show(position, { animate: false }); });

  // ---- The receipt check ----

  const TAMPERS = [
    { label: "As signed", facts: [], change: () => {} },
    {
      label: "Change the outcome",
      facts: ["Outcome"],
      change: (bundle) => {
        const { settlement_receipt: receipt } = bundle;
        receipt.outcome = receipt.outcome === "settled" ? "compensated" : "settled";
      },
    },
    {
      label: "Edit the comment",
      facts: ["Comment"],
      change: (bundle) => { bundle.action.proposal.parameters.body = "We have refunded everything."; },
    },
    {
      label: "Drop an event",
      facts: ["Events"],
      change: (bundle) => { bundle.events.splice(4, 1); },
    },
  ];

  let source = null;
  let pasted = false;
  let ticket = 0;

  function useBundle(bundle) {
    source = bundle;
    selectTamper(0);
  }

  function selectTamper(index) {
    [...$("tampers").children].forEach((chip, at) => chip.setAttribute("aria-pressed", String(at === index)));
    pasted = false;
    const bundle = structuredClone(source);
    TAMPERS[index].change(bundle);
    return report(bundle, TAMPERS[index].facts);
  }

  function bundleFacts(bundle) {
    const receipt = bundle.settlement_receipt ?? {};
    const recorded = runs.find((item) => item.bundle && item.bundle === source);
    const facts = [
      ["Run", pasted ? undefined : recorded?.label],
      ["Outcome", receipt.outcome],
      ["Remedy", receipt.recourse_final_status],
      ["Comment", bundle.action?.proposal?.parameters?.body],
      ["Events", Array.isArray(bundle.events) ? bundle.events.length : undefined],
      ["Receipt", receipt.receipt_id],
      ["Signed by", receipt.signature?.key_id],
    ];
    return facts.filter(([, value]) => typeof value === "string" || typeof value === "number");
  }

  function verdict(text, bad) {
    $("verdict").textContent = text;
    $("verdict").classList.toggle("bad", bad);
  }

  async function report(bundle, changed = []) {
    ticket += 1;
    const mine = ticket;
    let result;
    let failure = null;
    if (!window.crypto?.subtle || !(await window.RailVerify.supported(keys))) {
      failure = "This browser cannot check Ed25519 signatures";
    } else {
      try {
        result = await window.RailVerify.verifyIntegrity(bundle, keys);
      } catch (error) {
        failure = error.message.replace(/\.$/, "");
      }
    }
    // A newer request replaced this one while it was running.
    if (mine !== ticket) return;
    if (failure) {
      verdict(failure, true);
      $("facts").replaceChildren();
      $("checks").replaceChildren();
      return;
    }
    const failed = result.checks.filter((check) => check.problem).length;
    $("receipt-note").hidden = bundle.profile !== "receipt";
    verdict(result.valid ? "Intact. Every check passes." : `Altered. ${failed} of ${result.checks.length} checks fail.`, !result.valid);
    $("facts").replaceChildren(...bundleFacts(bundle).map(([name, value]) => {
      const row = make("div");
      row.append(make("dt", {}, name), make("dd", changed.includes(name) ? { class: "changed" } : {}, String(value)));
      return row;
    }));
    $("checks").replaceChildren(...result.checks.map(({ label, problem }) => {
      const item = make("li", problem ? { class: "bad" } : {});
      const words = make("span", {}, label);
      if (problem) words.append(make("small", {}, problem));
      item.append(make("b", {}, problem ? "Fail" : "Pass"), words);
      return item;
    }));
  }

  TAMPERS.forEach(({ label }, index) => {
    const chip = make("button", { type: "button", class: "chip", "aria-pressed": "false" }, label);
    chip.addEventListener("click", () => {
      if (!source) return;
      selectTamper(index);
    });
    $("tampers").append(chip);
  });

  function checkOwn() {
    let bundle;
    try {
      bundle = JSON.parse($("own").value);
    } catch {
      ticket += 1;
      verdict("That is not valid JSON", true);
      $("facts").replaceChildren();
      $("checks").replaceChildren();
      return;
    }
    for (const chip of $("tampers").children) chip.setAttribute("aria-pressed", "false");
    pasted = true;
    report(bundle);
  }
  $("own-check").addEventListener("click", checkOwn);
  $("own-file").addEventListener("change", async (event) => {
    const [file] = event.target.files;
    if (!file) return;
    $("own").value = await file.text();
    checkOwn();
  });

  // ---- Code samples ----

  const tabs = [...$("tabs").children];
  function openTab(tab, focus) {
    for (const item of tabs) {
      const selected = item === tab;
      item.setAttribute("aria-selected", String(selected));
      item.tabIndex = selected ? 0 : -1;
      $(item.getAttribute("aria-controls")).hidden = !selected;
    }
    if (focus) tab.focus();
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => openTab(tab));
    tab.addEventListener("keydown", (event) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      openTab(tabs[(index + step + tabs.length) % tabs.length], true);
    });
  });
  if (navigator.clipboard) {
    for (const pre of document.querySelectorAll(".pane pre")) {
      const button = make("button", { type: "button", class: "button copy" }, "Copy");
      button.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(pre.textContent);
          button.textContent = "Copied";
        } catch {
          button.textContent = "Copy failed";
        }
        setTimeout(() => { button.textContent = "Copy"; }, 1600);
      });
      pre.after(button);
    }
  }

  buildTrack();
  choose(runs[0]);
})();
