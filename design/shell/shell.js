// Tilth shell prototype. Mock data only; nothing is saved. See NOTES.md.
// URL params: view, subject, os=mac|win, focus=1, empty=1, collapsed=1, details=0|1, kbfocus=side|composer.

const P = new URLSearchParams(location.search);
const root = document.documentElement;
const $ = (sel, from = document) => from.querySelector(sel);
const $$ = (sel, from = document) => [...from.querySelectorAll(sel)];
const SVG = "http://www.w3.org/2000/svg";

function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value == null) continue;
    if (key === "text") node.textContent = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...kids.filter((kid) => kid != null && kid !== false));
  return node;
}

function icon(id, cls = "ico") {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", cls);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG, "use");
  use.setAttribute("href", "#" + id);
  svg.append(use);
  return svg;
}

// ---------- Platform ----------

const os = P.get("os") === "mac" || (!P.get("os") && /Mac/i.test(navigator.platform)) ? "mac" : "win";
root.dataset.os = os;
const mod = (e) => (os === "mac" ? e.metaKey : e.ctrlKey);
const hotkeys =
  os === "mac"
    ? { start: "⌥⌘G", open: "⌥⌘O", widget: "⌥⌘W", side: "⌘B", details: "⌘I" }
    : { start: "Ctrl+Alt+G", open: "Ctrl+Alt+O", widget: "Ctrl+Alt+W", side: "Ctrl+B", details: "Ctrl+I" };

// ---------- Mock data ----------
// Subjects, points, leaf, streak, goal and inbox count are copied from assets/catalog/demo.json.
// Everything else here (sections, sessions, rules, times) is invented for the prototype.

const empty = P.get("empty") === "1";
const NOW = "Thu 10:27";

const data = {
  streakDays: empty ? 0 : 6,
  focusedMin: empty ? 0 : 72,
  goalMin: 120,
  sections: empty
    ? []
    : [
        {
          id: "ib",
          name: "IB",
          open: true,
          subjects: [
            {
              id: "econ", name: "ECON", c: 0, points: 900, leaf: 1, today: 48,
              rules: ["Economics", "IB Econ"],
              sessions: [
                { day: "Last Friday", at: "18:20", source: "manual", plant: "grass", rarity: "common", tl: [["f", 22], ["i", 2], ["f", 11]] },
                { day: "Monday", at: "17:45", source: "auto", plant: "bluebell", rarity: "uncommon", tl: [["f", 27], ["d", 4], ["f", 19]] },
                { day: "Tuesday", at: "16:05", source: "manual", plant: "fern", rarity: "uncommon", tl: [["f", 38], ["i", 3], ["f", 24]] },
                { day: "Yesterday", at: "20:10", source: "auto", plant: "tulip", rarity: "common", tl: [["f", 40], ["d", 2], ["f", 22]] },
                { day: "Today", at: "09:28", source: "manual", plant: "moonflower", rarity: "rare", tl: [["f", 31], ["i", 3], ["f", 9], ["d", 1], ["f", 8]] },
              ],
            },
            {
              id: "math-aa", name: "MATH AA", c: 1, points: 720, leaf: 0.9, today: 24,
              rules: ["Math AA", "Kognity"],
              sessions: [
                { day: "Yesterday", at: "17:30", source: "manual", plant: "sunflower", rarity: "uncommon", tl: [["f", 58]] },
                { day: "Today", at: "10:19", source: "manual", plant: "daisy", rarity: "common", tl: [["f", 24]] },
              ],
            },
            {
              id: "chinese-b", name: "CHINESE B", c: 2, points: 420, leaf: 0.8, today: 0,
              rules: ["Mandarin|HSK"],
              sessions: [
                { day: "Monday", at: "19:00", source: "manual", plant: "lavender", rarity: "uncommon", tl: [["f", 26], ["i", 2], ["f", 12]] },
              ],
            },
          ],
        },
        {
          id: "sat",
          name: "SAT",
          open: true,
          subjects: [
            {
              id: "sat", name: "SAT", c: 3, points: 260, leaf: 0.55, today: 0,
              rules: ["SAT", "Bluebook"],
              sessions: [
                { day: "Last Saturday", at: "11:00", source: "manual", plant: "mushroom", rarity: "common", tl: [["f", 20], ["d", 3], ["f", 15]] },
              ],
            },
          ],
        },
      ],
  news: empty ? null : "ECON branch grew 4 cells. New rare: moonflower.",
  inbox: empty
    ? []
    : [
        { id: "r1", subjectId: "chinese-b", when: "Wed 19:40", rule: "Mandarin|HSK", tl: [["f", 19], ["i", 4], ["f", 12], ["d", 3]] },
        { id: "r2", subjectId: null, when: "Today 08:12", rule: null, tl: [["f", 18], ["i", 2]] },
      ],
  // 30 mock days of focused minutes, oldest first; the last one is today.
  days: [0, 45, 60, 0, 90, 30, 120, 75, 0, 60, 110, 95, 0, 40, 125, 80, 60, 0, 130, 70, 55, 90, 40, 125, 75, 60, 130, 120, 120, 72],
};

const PLANTS = ["daisy", "mushroom", "fern", "tulip", "bluebell", "sunflower", "lavender", "grass"];

const subjects = () => data.sections.flatMap((sec) => sec.subjects);
const subjectById = (id) => subjects().find((s) => s.id === id);
const sectionOf = (id) => data.sections.find((sec) => sec.subjects.some((s) => s.id === id));
const hm = (min) => `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;

// ---------- Glyph bars ----------

function meter(cells, fraction) {
  const on = Math.round(cells * Math.min(1, Math.max(0, fraction)));
  return el("span", { class: "meter", "aria-hidden": "true" },
    el("span", { class: "on", text: "━".repeat(on) }),
    el("span", { class: "off", text: "─".repeat(cells - on) }));
}

function totals(tl) {
  const sum = (state) => tl.filter(([s]) => s === state).reduce((n, [, amount]) => n + amount, 0);
  return { f: sum("f"), i: sum("i"), d: sum("d"), longest: Math.max(0, ...tl.filter(([s]) => s === "f").map(([, a]) => a)) };
}

// One cell per slice of the session, in order: heavy line = focused, light line = idle, heavy dashes = distracted.
const RUN_GLYPH = { f: "━", i: "─", d: "┅" };

function runbar(tl, cells = 24, unit = 1) {
  const total = tl.reduce((n, [, amount]) => n + amount, 0) || 1;
  const t = totals(tl);
  const bar = el("span", {
    class: "runbar",
    role: "img",
    "aria-label": `${Math.floor(t.f / unit)} min focused, ${Math.floor(t.i / unit)} idle, ${Math.floor(t.d / unit)} distracted`,
  });
  let run = null;
  for (let cell = 0; cell < cells; cell++) {
    const at = ((cell + 0.5) / cells) * total;
    let acc = 0;
    let state = tl[tl.length - 1][0];
    for (const [s, amount] of tl) {
      acc += amount;
      if (at < acc) { state = s; break; }
    }
    if (!run || run.className !== state) bar.append((run = el("span", { class: state })));
    run.textContent += RUN_GLYPH[state];
  }
  return bar;
}

const runLegend = (tl) => {
  const t = totals(tl);
  return `${t.f} focused · ${t.i} idle · ${t.d} distracted · longest run ${t.longest}`;
};

// ---------- State ----------

const VIEWS = {
  garden: "Garden",
  subject: "",
  inbox: "Inbox",
  stats: "Stats",
  collection: "Collection",
  rules: "Rules",
  settings: "Settings",
};

const narrow = matchMedia("(max-width: 899px)");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

const state = {
  view: "garden",
  subject: null,
  side: P.get("collapsed") === "1" ? "rail" : "auto", // auto follows the window width
  details: P.has("details") ? P.get("details") === "1" : innerWidth >= 1000,
  mode: empty ? "add" : "start", // what the composer does: start a session or add a subject
  session: null,
  motion: !reduced.matches,
  ticker: [],
};

const say = (text) => { $("#live").textContent = text; };

// ---------- Sidebar ----------

function renderGoal() {
  const fraction = data.focusedMin / data.goalMin;
  $("#goal-now").textContent = data.focusedMin;
  $("#goal-of").textContent = data.goalMin;
  $("#goal-mini").textContent = `${data.focusedMin}/${data.goalMin}`;
  $("#goal-wide").replaceChildren(...meter(31, fraction).childNodes);
  $("#goal-rail").replaceChildren(...meter(8, fraction).childNodes);
}

function subjectRow(s) {
  const running = state.session && state.session.subjectId === s.id;
  const fig = running
    ? el("span", { class: "row-fig live-fig", text: "now" })
    : s.today > 0 && el("span", { class: "row-fig" }, `${s.today}m`, el("span", { class: "vh", text: " today" }));
  return el("button", {
    type: "button",
    class: `row subject c${s.c}${s.today > 0 || running ? " studied" : ""}`,
    "data-subject": s.id,
    title: s.name,
    "aria-current": state.view === "subject" && state.subject === s.id ? "page" : null,
  },
    el("span", { class: "dot" }),
    el("span", { class: "row-label", text: s.name }),
    el("span", { class: "row-code", "aria-hidden": "true", text: s.name.slice(0, 2) }),
    fig);
}

function renderSide() {
  const box = $("#sections");
  // Rebuilding the rows would drop keyboard focus, so remember which row had it.
  const had = box.contains(document.activeElement) && document.activeElement;
  const again = had && (had.dataset.subject ? `[data-subject="${had.dataset.subject}"]` : had.dataset.section ? `[data-section="${had.dataset.section}"]` : "#add-subject");
  box.replaceChildren();
  if (!data.sections.length) box.append(el("p", { class: "side-empty", text: "No subjects yet" }));
  for (const sec of data.sections) {
    const listId = "sec-" + sec.id;
    box.append(el("div", { class: "section" },
      el("button", { type: "button", class: "row section-head", "data-section": sec.id, "aria-expanded": String(sec.open), "aria-controls": listId },
        icon("i-chev", "ico chev"),
        el("span", { class: "row-label", text: sec.name })),
      el("ul", { id: listId, hidden: !sec.open }, ...sec.subjects.map((s) => el("li", {}, subjectRow(s))))));
  }
  box.append(el("button", { type: "button", class: "row add", id: "add-subject", title: "Add subject" },
    icon("i-plus"),
    el("span", { class: "row-label", text: "Add subject" })));
  if (again) $(again, box)?.focus();

  for (const row of $$(".nav .row")) {
    if (row.dataset.view === state.view) row.setAttribute("aria-current", "page");
    else row.removeAttribute("aria-current");
  }
  const left = data.inbox.filter((item) => !item.done).length;
  $("#inbox-count").textContent = left;
  $("#inbox-badge").hidden = left === 0;
}

function isRail() {
  return state.side === "rail" || (state.side === "auto" && narrow.matches);
}

function applySide() {
  const rail = isRail();
  root.toggleAttribute("data-rail", rail);
  const toggle = $("#side-toggle");
  toggle.setAttribute("aria-expanded", String(!rail));
  const label = `${rail ? "Show" : "Hide"} sidebar`;
  toggle.setAttribute("aria-label", label);
  toggle.title = `${label} (${hotkeys.side})`;
}

function toggleSide() {
  state.side = isRail() ? "full" : "rail";
  applySide();
}

function toggleSection(head, open) {
  const sec = data.sections.find((x) => x.id === head.dataset.section);
  sec.open = open ?? !sec.open;
  head.setAttribute("aria-expanded", String(sec.open));
  $("#sec-" + sec.id).hidden = !sec.open;
}

$("#side").addEventListener("click", (e) => {
  const row = e.target.closest("button");
  if (!row) return;
  if (row.dataset.view) setView(row.dataset.view);
  else if (row.dataset.subject) setView("subject", row.dataset.subject);
  else if (row.dataset.section) toggleSection(row);
  else if (row.id === "add-subject") setMode("add");
});

// Arrow keys walk the sidebar; Left and Right fold and open a section.
$("#side").addEventListener("keydown", (e) => {
  const rows = $$("button", e.currentTarget).filter((b) => b.offsetParent !== null);
  const at = rows.indexOf(document.activeElement);
  if (at < 0) return;
  const row = rows[at];
  const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[e.key];
  if (next !== undefined) {
    e.preventDefault();
    rows[Math.min(rows.length - 1, Math.max(0, next))].focus();
  } else if (e.key === "ArrowRight" && row.dataset.section) {
    toggleSection(row, true);
  } else if (e.key === "ArrowLeft" && row.dataset.section) {
    toggleSection(row, false);
  } else if (e.key === "ArrowLeft" && row.dataset.subject) {
    $(".section-head", row.closest(".section")).focus();
  }
});

$("#side-toggle").addEventListener("click", toggleSide);
narrow.addEventListener("change", applySide);

// ---------- Views ----------

function sessionText(s) {
  const t = totals(s.tl);
  return `${t.f} min focused. Planted a ${s.plant}.`;
}

function setView(view, subjectId) {
  if (!(view in VIEWS)) view = "garden";
  if (view === "subject") {
    const s = subjectById(subjectId) || subjectById(state.subject) || subjects()[0];
    if (!s) view = "garden";
    else state.subject = s.id;
  }
  state.view = view;
  const stub = view === "collection" || view === "rules";
  for (const section of $$(".view")) section.hidden = section.dataset.view !== (stub ? "stub" : view);

  const s = view === "subject" ? subjectById(state.subject) : null;
  const left = data.inbox.filter((item) => !item.done).length;
  const toGoal = data.goalMin - data.focusedMin;
  $("#view-title").textContent = s ? s.name : VIEWS[view];
  $("#head-dot").hidden = !s;
  $("#head-dot").className = s ? `dot c${s.c}` : "dot";
  $("#view-context").textContent = {
    garden: empty && !subjects().length
      ? "No sessions yet"
      : `${NOW}  ·  Streak ${data.streakDays} days  ·  ${toGoal > 0 ? `${toGoal} min to goal` : "Goal reached"}`,
    subject: s && `${sectionOf(s.id).name}  ·  ${s.today} min today  ·  ${hm(s.points)} total`,
    inbox: left ? `${left} to review` : "Clear",
    stats: "Last 30 days",
    settings: "Goals, motion and hotkeys",
    collection: "Not in this round",
    rules: "Not in this round",
  }[view];

  $("#motion-btn").hidden = view !== "garden";
  $("#details-toggle").hidden = view !== "subject";
  if (s) {
    renderFeed(s);
    renderDetails(s);
    if (!state.session) pickSubject(s.id);
  }
  applyDetails();
  renderSide();
  renderDock();

  const params = new URLSearchParams(location.search);
  params.set("view", view);
  if (s) params.set("subject", s.id);
  else params.delete("subject");
  history.replaceState(null, "", "?" + params);
}

// ----- Garden ticker -----

function renderTicker() {
  const list = $("#ticker-list");
  list.replaceChildren(...state.ticker.map((item) => {
    const s = item.subjectId && subjectById(item.subjectId);
    return el("li", { class: `tick${s ? " c" + s.c : ""}` },
      el("span", { class: `mark ${s ? item.source || "" : "tilth"}` }),
      el("span", { class: "tick-who", text: s ? s.name : "Tilth" }),
      el("span", { class: "tick-text", text: item.text }),
      item.rarity && item.rarity !== "common" && el("span", { class: "tag", text: item.rarity }),
      item.tl && runbar(item.tl, 16),
      el("time", { text: item.at }),
      item.news && el("button", { type: "button", class: "btn btn-small", "data-dismiss": "", text: "Dismiss" }));
  }));
  $("#ticker").hidden = state.ticker.length === 0;
}

$("#ticker").addEventListener("click", (e) => {
  if (!e.target.closest("[data-dismiss]")) return;
  state.ticker = state.ticker.filter((item) => !item.news);
  renderTicker();
  $("#ticker").focus();
  say("What's new dismissed.");
});

// ----- Subject feed and details -----

function renderFeed(s) {
  const out = [];
  let day = null;
  for (const session of s.sessions) {
    if (session.day !== day) out.push(el("h2", { class: "daysep", text: (day = session.day) }));
    const t = totals(session.tl);
    out.push(el("article", { class: `msg c${s.c}` },
      el("span", { class: `mark ${session.source}` }),
      el("div", {},
        el("p", { class: "msg-head" },
          el("b", { text: session.source === "auto" ? "Tracker" : session.source === "tilth" ? "Tilth" : "You" }),
          el("span", { text: session.source === "auto" ? "auto-detected, planted from the inbox" : session.source === "tilth" ? "" : "manual session" }),
          el("time", { text: session.at })),
        el("p", { class: "msg-text" },
          session.text || sessionText(session),
          session.rarity && session.rarity !== "common" && el("span", { class: "tag", text: session.rarity })),
        t.f + t.i + t.d > 0 && el("p", { class: "msg-run" }, runbar(session.tl, 32), runLegend(session.tl)))));
  }
  $("#feed-inner").replaceChildren(...out);
  const feed = $("#feed");
  feed.scrollTop = feed.scrollHeight;
}

function renderDetails(s) {
  const longest = Math.max(...subjects().map((x) => Math.sqrt(x.points)));
  const cells = Math.round(Math.sqrt(s.points));
  const leaf = Math.round(s.leaf * 100);
  const leafNote = s.leaf >= 0.85 ? "Full. Studied in the last 3 days." : s.leaf >= 0.7 ? "Good." : "Thinning. Leaves come back when you study it.";
  $("#details").replaceChildren(
    el("div", { class: "details-head" },
      el("h2", { text: "Details" }),
      el("button", { type: "button", class: "icon-btn", id: "details-close", "aria-label": "Close details" }, icon("i-close"))),
    el("dl", { class: "facts" },
      el("div", {}, el("dt", { text: "Total" }), el("dd", { text: hm(s.points) })),
      el("div", {}, el("dt", { text: "Today" }), el("dd", { text: `${s.today} min` })),
      el("div", {}, el("dt", { text: "Branch length" }), el("dd", { text: `${cells} cells` }),
        el("dd", { class: "wide" }, meter(30, Math.sqrt(s.points) / longest))),
      el("div", {}, el("dt", { text: "Leaf health" }), el("dd", { text: `${leaf}%` }),
        el("dd", { class: "wide" }, meter(30, s.leaf), leafNote))),
    el("h3", { text: "Keyword rules" }),
    el("ul", { class: "rules" }, ...s.rules.map((rule) => el("li", {}, el("code", { text: rule })))),
    el("p", { class: "note", text: "A window title that matches a rule is sorted into this subject. Titles are never stored." }),
    el("button", { type: "button", class: "btn", id: "edit-rules", text: "Edit rules" }));
}

function applyDetails() {
  const open = state.view === "subject" && state.details;
  $("#details").hidden = !open;
  const toggle = $("#details-toggle");
  toggle.setAttribute("aria-expanded", String(open));
  const label = `${open ? "Hide" : "Show"} details`;
  toggle.setAttribute("aria-label", label);
  toggle.title = `${label} (${hotkeys.details})`;
}

function toggleDetails(open = !state.details) {
  state.details = open;
  applyDetails();
  if (!open && state.view === "subject") $("#details-toggle").focus();
}

$("#details-toggle").addEventListener("click", () => toggleDetails());
$("#details").addEventListener("click", (e) => {
  if (e.target.closest("#details-close")) toggleDetails(false);
  else if (e.target.closest("#edit-rules")) setView("rules");
});

// ----- Inbox -----

function subjectOptions(select, selected, placeholder) {
  select.replaceChildren(
    ...(placeholder ? [el("option", { value: "", text: placeholder })] : []),
    ...subjects().map((s) => el("option", { value: s.id, selected: s.id === selected, text: s.name })),
  );
}

function renderInbox() {
  const left = data.inbox.filter((item) => !item.done).length;
  $("#inbox-lede").textContent = left
    ? "Sessions the tracker found. Nothing here grows the tree until you plant it."
    : "Inbox is clear. Sessions the tracker finds will wait here.";
  $("#reviews").replaceChildren(...data.inbox.map((item) => {
    const s = item.subjectId && subjectById(item.subjectId);
    const t = totals(item.tl);
    const select = el("select", { class: "plain", "data-assign": item.id });
    subjectOptions(select, item.subjectId, "Pick a subject");
    return el("li", { class: `review${s ? " c" + s.c : ""}`, id: "review-" + item.id, tabindex: "-1" },
      el("span", { class: "mark auto" }),
      el("div", {},
        el("p", { class: "msg-head" },
          el("b", { text: s ? s.name : "Unsorted" }),
          el("span", { text: item.rule ? "sorted by the rule " : "no rule matched" }),
          item.rule && el("code", { text: item.rule }),
          el("time", { text: item.when })),
        el("p", { class: "msg-text", text: `${t.f} focused min in a ${t.f + t.i + t.d} min session.` }),
        el("p", { class: "msg-run" }, runbar(item.tl, 32), runLegend(item.tl)),
        item.done
          ? el("p", { class: "review-done", text: item.done })
          : el("div", { class: "actions" },
              el("button", { type: "button", class: "btn accent", "data-act": "plant", "data-id": item.id, disabled: !s, text: "Plant" }),
              el("button", { type: "button", class: "btn", "data-act": "reassign", "data-id": item.id, "aria-expanded": String(!!item.assigning || !s), text: "Reassign" }),
              el("button", { type: "button", class: "btn", "data-act": "split", "data-id": item.id, text: "Split" }),
              el("button", { type: "button", class: "btn", "data-act": "discard", "data-id": item.id, text: "Discard" }),
              (item.assigning || !s) && el("label", { class: "field" }, "Move to", select)),
        item.note && !item.done && el("p", { class: "review-done", text: item.note })));
  }));
  renderSide();
  if (state.view === "inbox") $("#view-context").textContent = left ? `${left} to review` : "Clear";
}

$("#reviews").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const item = data.inbox.find((x) => x.id === btn.dataset.id);
  const s = item.subjectId && subjectById(item.subjectId);
  const act = btn.dataset.act;
  if (act === "plant") item.done = `Planted in ${s.name}. A new plant is at the foot of the tree.`;
  if (act === "discard") item.done = "Discarded. You can restore it from Trash in Settings.";
  if (act === "reassign") item.assigning = !item.assigning;
  if (act === "split") item.note = "Split is not built in this prototype.";
  renderInbox();
  const li = $("#review-" + item.id);
  if (item.done) { li.focus(); say(item.done); }
  else if (act === "reassign" && item.assigning) $("select", li).focus();
  else { $(`[data-act="${act}"]`, li).focus(); if (item.note) say(item.note); }
});

$("#reviews").addEventListener("change", (e) => {
  const id = e.target.dataset.assign;
  if (!id || !e.target.value) return;
  const item = data.inbox.find((x) => x.id === id);
  item.subjectId = e.target.value;
  item.assigning = false;
  renderInbox();
  $('[data-act="plant"]', $("#review-" + id)).focus();
});

// ----- Stats -----

function renderStats() {
  const max = Math.max(1, ...subjects().map((s) => s.points));
  $("#by-subject").replaceChildren(...subjects().map((s) =>
    el("li", { class: `c${s.c}` },
      el("span", { class: "dot" }),
      el("span", { text: s.name }),
      meter(40, s.points / max),
      el("span", { class: "fig", text: hm(s.points) }))));

  // Placeholder bar chart built from block characters, one column per day.
  const chart = $("#chart");
  chart.replaceChildren();
  const last = data.days.length - 1;
  for (let level = 150; level >= 15; level -= 15) {
    const goal = level === data.goalMin;
    const label = level % 30 === 0 ? String(level).padStart(4) : "    ";
    chart.append(`${label} │`);
    data.days.forEach((value, day) => {
      const filled = value >= level;
      const cell = filled ? "█" : goal ? "-" : " ";
      chart.append(el("span", { class: filled ? (day === last ? "on" : "bar") : null, text: cell + " " }));
    });
    chart.append(goal ? " goal\n" : "\n");
  }
  chart.append(`     └${"─".repeat(data.days.length * 2)}\n`);
  chart.append(`      30 days ago${" ".repeat(data.days.length * 2 - 17)}today`);
}

$("#range").addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  for (const other of $$("button", e.currentTarget)) other.setAttribute("aria-pressed", String(other === btn));
});

// ----- Settings -----

function applyMotion() {
  root.dataset.motion = state.motion ? "on" : "off";
  $("#motion-btn").setAttribute("aria-pressed", String(state.motion));
  $("#motion-btn").textContent = `Motion: ${state.motion ? "on" : "off"}`;
  $("#pause-motion").setAttribute("aria-checked", String(!state.motion));
}

function toggleMotion() {
  state.motion = !state.motion;
  applyMotion();
}

$("#motion-btn").addEventListener("click", toggleMotion);
$("#pause-motion").addEventListener("click", toggleMotion);
$("#settings-form").addEventListener("submit", (e) => e.preventDefault());

function renderHotkeys() {
  for (const kbd of $$("[data-hotkey]")) kbd.textContent = hotkeys[kbd.dataset.hotkey];
}

// "Change" listens for the next key combination. Escape leaves it as it was.
let capturing = null;
$("#settings-form").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-change]");
  if (!btn) return;
  if (capturing) capturing.textContent = "Change";
  capturing = btn;
  btn.textContent = "Press keys";
});

function captureKey(e) {
  if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key !== "Escape" && e.key !== "Tab") {
    const key = e.code.replace(/^Key|^Digit/, "");
    hotkeys[capturing.dataset.change] =
      os === "mac"
        ? `${e.ctrlKey ? "⌃" : ""}${e.altKey ? "⌥" : ""}${e.shiftKey ? "⇧" : ""}${e.metaKey ? "⌘" : ""}${key}`
        : [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", key].filter(Boolean).join("+");
    renderHotkeys();
    say(`Hotkey set to ${hotkeys[capturing.dataset.change]}.`);
  }
  capturing.textContent = "Change";
  capturing = null;
}

// ---------- Dock: composer, then timer bar ----------

const note = $("#note");
const pick = $("#pick");

function pickSubject(id) {
  if (!subjectById(id)) return;
  pick.value = id;
  $("#chip-dot").className = `dot c${subjectById(id).c}`;
}

function setMode(mode) {
  if (state.session) return;
  state.mode = subjects().length ? mode : "add";
  if (state.view !== "garden" && state.view !== "subject") setView("garden");
  renderDock();
  note.focus();
}

function renderDock() {
  const running = !!state.session;
  $("#dock").hidden = !(running || state.view === "garden" || state.view === "subject");
  $("#composer").hidden = running;
  $("#timerbar").hidden = !running;
  const add = state.mode === "add";
  const prompt = add ? (subjects().length ? "Name a subject" : "What are you studying for?") : "What are you studying?";
  $("#chip").hidden = add;
  $(".composer .hint").hidden = add;
  $("#composer").setAttribute("aria-label", add ? "Add a subject" : "Start a session");
  $("#note-label").textContent = prompt;
  note.placeholder = prompt;
  note.required = add;
  $("#submit").textContent = add ? "Add subject" : "Start";
}

function addSubject(name) {
  if (subjects().some((s) => s.name.toLowerCase() === name.toLowerCase())) {
    note.setCustomValidity(`You already have a subject called ${name}.`);
    $("#composer").reportValidity();
    return;
  }
  if (!data.sections.length) data.sections.push({ id: "mine", name: "Subjects", open: true, subjects: [] });
  const sec = data.sections[data.sections.length - 1];
  const s = { id: "s" + Date.now(), name, c: subjects().length % 8, points: 0, leaf: 1, today: 0, rules: [], sessions: [] };
  sec.subjects.push(s);
  sec.open = true;
  note.value = "";
  state.mode = "start";
  subjectOptions(pick, s.id);
  pickSubject(s.id);
  renderSide();
  renderDock();
  renderStats();
  say(`${name} added. Start a session to grow its branch.`);
  note.focus();
}

note.addEventListener("input", () => note.setCustomValidity(""));
pick.addEventListener("change", () => pickSubject(pick.value));

$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = note.value.trim();
  if (state.mode === "add") {
    if (text) addSubject(text);
    return;
  }
  startSession(pick.value, text, [["f", 0]]);
  $("#stop").focus();
});

const clock = (sec) => {
  const h = Math.floor(sec / 3600);
  const m = String(Math.floor((sec % 3600) / 60)).padStart(h ? 2 : 1, "0");
  return `${h ? h + ":" : ""}${m}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
};

// A session's timeline is in seconds; the last slice grows while it runs.
function liveTimeline() {
  const { tl, startedAt } = state.session;
  const grown = tl.map(([s, amount]) => [s, amount]);
  grown[grown.length - 1][1] += (Date.now() - startedAt) / 1000;
  return grown;
}

function tick() {
  if (!state.session) return;
  const tl = liveTimeline();
  const t = totals(tl);
  $("#t-time").textContent = clock(t.f + t.i + t.d);
  $("#t-bar").replaceChildren(runbar(tl, 24, 60));
  $("#t-legend").textContent = `${Math.floor(t.f / 60)} focused · ${Math.floor(t.i / 60)} idle · ${Math.floor(t.d / 60)} distracted`;
}

function startSession(subjectId, text, tl) {
  const s = subjectById(subjectId);
  if (!s) return;
  state.session = { subjectId, text, tl, startedAt: Date.now(), timer: setInterval(tick, 1000) };
  $("#t-dot").className = `dot c${s.c}`;
  $("#t-subject").textContent = s.name;
  $("#t-note").textContent = text;
  tick();
  renderSide();
  renderDock();
  say(`Session started for ${s.name}.`);
}

function stopSession() {
  const { subjectId, timer } = state.session;
  const tl = liveTimeline().map(([s, sec]) => [s, Math.floor(sec / 60)]);
  clearInterval(timer);
  state.session = null;
  const s = subjectById(subjectId);
  const t = totals(tl);
  // Spec 2.5: a session counts only with at least 10 focused minutes.
  const counts = t.f >= 10;
  const entry = counts
    ? { day: "Today", at: NOW.slice(4), source: "manual", plant: PLANTS[t.f % PLANTS.length], rarity: "common", tl }
    : { day: "Today", at: NOW.slice(4), source: "tilth", tl: [], text: `Session ended at ${t.f} min. Sessions under 10 focused minutes are not planted.` };
  s.sessions.push(entry);
  if (counts) {
    s.today += t.f;
    s.points += t.f;
    data.focusedMin += t.f;
  }
  state.ticker.push({ subjectId: counts ? s.id : null, source: "manual", text: entry.text || sessionText(entry), tl: counts ? tl : null, at: entry.at });
  note.value = "";
  renderGoal();
  renderTicker();
  renderStats();
  setView(state.view, state.subject);
  say(entry.text || `${s.name}: ${sessionText(entry)}`);
  note.focus();
}

$("#stop").addEventListener("click", stopSession);

// ---------- Keys ----------

document.addEventListener("keydown", (e) => {
  if (capturing) return captureKey(e);
  if (mod(e) && e.altKey && e.code === "KeyG") {
    e.preventDefault();
    if (state.session) stopSession();
    else if (state.mode === "start") $("#composer").requestSubmit();
  } else if (mod(e) && !e.altKey && !e.shiftKey && e.code === "KeyB") {
    e.preventDefault();
    toggleSide();
  } else if (mod(e) && !e.altKey && !e.shiftKey && e.code === "KeyI" && state.view === "subject") {
    e.preventDefault();
    toggleDetails();
  } else if (e.key === "Escape" && state.mode === "add" && subjects().length) {
    setMode("start");
  }
}, true);

// ---------- Boot ----------

if (!empty) {
  state.ticker = subjects()
    .flatMap((s) => s.sessions.filter((x) => x.day === "Today").map((x) => ({ subjectId: s.id, source: x.source, text: sessionText(x), rarity: x.rarity, tl: x.tl, at: x.at })))
    .sort((a, b) => a.at.localeCompare(b.at));
  state.ticker.push({ news: true, text: `What's new: ${data.news}`, at: NOW.slice(4) });
}
$("#garden-img").hidden = empty;
$("#stage-empty").hidden = !empty;

subjectOptions(pick);
if (subjects().length) pickSubject(subjects()[0].id);
renderGoal();
renderHotkeys();
renderTicker();
renderInbox();
renderStats();
applyMotion();
applySide();
setView(P.get("view") || "garden", P.get("subject"));

// focus=1 opens on a session that has been running for 31:12 (mock).
if (P.get("focus") === "1" && subjects().length) {
  startSession(state.subject || subjects()[0].id, "Chapter 4 notes", [["f", 840], ["i", 120], ["f", 540], ["d", 60], ["f", 312]]);
}

// Screenshot hook: put keyboard focus somewhere without a keyboard.
const kb = { side: '.nav [data-view="stats"]', composer: "#note" }[P.get("kbfocus")];
if (kb) $(kb).focus();
