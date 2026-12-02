import { cli, h, icon, shell } from "./lib/cli.js";
import {
  ACCESS_POLL_MS,
  PHASES,
  accessCheckCommand,
  canImport,
  commandFor,
  importCounts,
  initialState,
  phaseIndex,
  reduce,
  restartNotes,
  setupRows,
  siteRows,
} from "./lib/onboarding.js";

const LOADING_TEXT = {
  loadingProfiles: "Reading your Chrome profiles…",
  loadingSites: "Reading the sites in your Chrome history…",
  importing: "Importing. Baton stops the agent browser first if it runs.",
  loadingAgents: "Looking for coding agents on this Mac…",
  settingUp: "Installing the browser skill…",
};

const NEVER_IMPORTED = ["Saved passwords", "Autofill and addresses", "Payment cards", "Chrome sync data", "Extensions"];

let state;
let siteQuery = "";
let running = null;

function dispatch(event) {
  const before = state;
  state = reduce(state, event);
  if (state === before) return;
  render();
  runWork();
  pollAccess();
}

const failedEvent = (error) => ({ type: "failed", kind: error.kind ?? "generic", message: error.message, at: Date.now() });

/** Runs the CLI call the current work step waits on, once per step entry. */
async function runWork() {
  const args = commandFor(state);
  if (!args || running === state) return;
  const entered = state;
  running = entered;
  try {
    const data = await cli(args);
    if (state === entered) dispatch({ type: "loaded", data });
  } catch (error) {
    if (state === entered) dispatch(failedEvent(error));
  }
}

let accessTimer = null;
let checking = false;

/** Re-runs the blocked Chrome read; the first success moves the machine on. */
async function checkAccess() {
  const args = accessCheckCommand(state);
  if (!args || checking) return;
  checking = true;
  try {
    const data = await cli(args);
    if (state.step === "fullDiskAccess") dispatch({ type: "loaded", data });
  } catch (error) {
    if (state.step === "fullDiskAccess") dispatch(failedEvent(error));
  } finally {
    checking = false;
  }
}

/** Polls while the Full Disk Access step is shown and stops as soon as it is not. */
function pollAccess() {
  const shown = state.step === "fullDiskAccess";
  if (shown && !accessTimer) accessTimer = setInterval(checkAccess, ACCESS_POLL_MS);
  if (!shown && accessTimer) {
    clearInterval(accessTimer);
    accessTimer = null;
  }
}

window.addEventListener("focus", () => dispatch({ type: "returned", at: Date.now() }));

const neverImported = () =>
  h(
    "div",
    {},
    h("h3", { class: "aside-title" }, "Never imported"),
    h("p", { class: "aside-text" }, "Baton never copies these from Chrome, for any site."),
    h("ul", { class: "never" }, NEVER_IMPORTED.map((item) => h("li", {}, icon("i-ban", "icon"), item))),
  );

/** A Use / Keep out switch, the same control as the popover's hand-off switch. */
function useSwitch(row) {
  const toggle = () => dispatch({ type: "toggleSite", domain: row.domain });
  return row.use
    ? h(
        "div",
        { class: "handoff handoff--agent", role: "group", "aria-label": `${row.domain}: Use` },
        h("span", { class: "handoff-lit" }, h("span", { class: "dot" }), "Use"),
        h("button", { onclick: toggle }, "Keep out"),
      )
    : h(
        "div",
        { class: "handoff handoff--you", role: "group", "aria-label": `${row.domain}: Keep out` },
        h("button", { onclick: toggle }, "Use"),
        h("span", { class: "handoff-lit" }, icon("i-lock", "icon"), "Keep out"),
      );
}

function modeSwitch(mode) {
  const half = (value, label) =>
    mode === value ? h("span", { class: "handoff-lit" }, label) : h("button", { onclick: () => dispatch({ type: "setMode", mode: value }) }, label);
  return h(
    "div",
    { class: "handoff handoff--idle", role: "group", "aria-label": "Which sites" },
    half("except", "All sites except…"),
    half("only", "Only these sites"),
  );
}

/**
 * Each view returns the parts of the sheet. `next` is the primary button,
 * which ⌘↵ also presses; `back` adds a Back button and `secondary` lists
 * more plain buttons beside it.
 */
const VIEWS = {
  profile: (s) => ({
    title: "Choose a Chrome profile",
    lede: "Baton gives your coding agents their own Chrome. It copies sign-ins from one of your Chrome profiles, only for the sites you choose next. Nothing leaves this Mac.",
    main: [
      h(
        "div",
        { class: "list", role: "radiogroup", "aria-label": "Chrome profile" },
        s.profiles.map((p) => {
          const chosen = p.dir === s.from;
          return h(
            "button",
            { class: `row${chosen ? " row--chosen" : ""}`, role: "radio", "aria-checked": String(chosen), onclick: () => dispatch({ type: "selectProfile", dir: p.dir }) },
            h("span", { class: `tick${chosen ? " tick--on" : ""}` }, icon("i-check", "icon")),
            h("span", { class: "row-main" }, h("div", { class: "row-title" }, p.name), h("div", { class: "row-sub" }, p.dir)),
            p.lastUsed && h("span", { class: "row-end" }, "Last used"),
          );
        }),
      ),
    ],
    aside: [neverImported()],
    hint: "Chrome can stay open. Baton reads a private copy.",
    next: { label: "Continue", disabled: !s.from },
  }),

  sites: (s) => {
    const rows = siteRows(s);
    const query = siteQuery.trim().toLowerCase();
    const shown = rows.filter((r) => !query || r.domain.includes(query));
    const usable = rows.filter((r) => r.use).length;
    const profile = s.profiles.find((p) => p.dir === s.from)?.name ?? s.from;
    return {
      title: "Choose sites agents can use",
      lede: ["Sites from Chrome profile ", h("b", {}, profile), ". Baton copies sign-ins only for sites set to Use."],
      main: [
        h(
          "div",
          { class: "toolbar" },
          modeSwitch(s.mode),
          h("input", {
            class: "input",
            type: "search",
            placeholder: "Filter sites",
            "aria-label": "Filter sites",
            value: siteQuery,
            oninput: (e) => {
              siteQuery = e.target.value;
              render();
              document.querySelector(".toolbar .input").focus();
            },
          }),
        ),
        h(
          "ul",
          { class: "list list--grow", id: "sites" },
          shown.map((row) =>
            h(
              "li",
              { class: `row${row.use ? "" : " row--out"}` },
              h("span", { class: "fav", "aria-hidden": "true" }, row.domain[0].toUpperCase()),
              h(
                "span",
                { class: "row-main" },
                h("div", { class: "row-title" }, row.domain),
                row.reason && !row.use && h("div", { class: "row-sub row-sub--kept" }, icon("i-lock", "icon"), `${row.reason}, kept out for you`),
              ),
              h("span", { class: "visits num", style: { "--share": `${Math.round(row.share * 100)}%` } }, String(row.visits), h("i", {})),
              useSwitch(row),
            ),
          ),
        ),
      ],
      aside: [
        h(
          "div",
          {},
          h("h3", { class: "aside-title" }, "Agents can use"),
          h("p", { class: "big num" }, String(usable), h("small", {}, `of ${rows.length} sites`)),
          h("p", { class: "aside-text" }, "Sign-ins, history, bookmarks and site data for these sites."),
        ),
        neverImported(),
      ],
      hint: "Visits in the last 90 days.",
      back: true,
      next: { label: "Import", disabled: !canImport(s) },
    };
  },

  imported: (s) => ({
    title: "Imported",
    lede: "The agent browser now has these items from the sites you set to Use. A dash means your Chrome profile has none.",
    main: [
      h(
        "div",
        { class: "counts" },
        importCounts(s.items).map(({ label, value }) =>
          h("div", { class: "count" }, h("div", { class: "count-value num" }, value), h("div", { class: "count-label" }, label)),
        ),
      ),
    ],
    hint: "Import again from the menu bar when a site signs the agent out.",
    next: { label: "Set up agents" },
  }),

  agents: (s) => ({
    title: "Set up your agents",
    lede: [
      "Baton installs its browser skill for each coding agent you check, connects Claude Desktop through its config file, and puts the ",
      h("span", { class: "mono" }, "baton"),
      " command in ~/.local/bin.",
    ],
    main: [
      h(
        "div",
        { class: "list" },
        s.agents.map((a) => {
          const chosen = s.chosen.has(a.id);
          return h(
            "button",
            { class: "row", role: "checkbox", "aria-checked": String(chosen), onclick: () => dispatch({ type: "toggleAgent", id: a.id }) },
            h("span", { class: `tick${chosen ? " tick--on" : ""}` }, icon("i-check", "icon")),
            h("span", { class: "row-main" }, h("div", { class: "row-title" }, a.name), h("div", { class: "row-sub mono" }, a.path)),
            h("span", { class: "row-end" }, a.installed ? (a.kind === "mcp" ? "Connector installed" : "Skill installed") : a.detected ? "Found" : "Not found on this Mac"),
          );
        }),
      ),
    ],
    hint: "Baton changes nothing outside these paths.",
    next: { label: "Install" },
  }),

  done: (s) => ({
    title: "You're set",
    lede: "Ask your agent to use the browser. Baton shows each task in the menu bar and tells you when an agent hands a task to you.",
    main: [
      h(
        "div",
        { class: "list" },
        setupRows(s.setup, s.agents).map((row) =>
          h(
            "div",
            { class: "row" },
            h("span", { class: "row-main" }, h("div", { class: "row-title" }, row.name), h("div", { class: "row-sub mono" }, row.path)),
            h("span", { class: `row-end${row.conflict ? " result--conflict" : ""}` }, row.status),
          ),
        ),
      ),
      ...restartNotes(s.setup).map((note) => h("p", { class: "notice" }, note)),
    ],
    next: { label: "Done", run: () => shell.closeWindow() },
  }),

  fullDiskAccess: (s) => ({
    title: "Baton needs permission to read Chrome",
    lede: "macOS keeps each app's data private. To copy your sign-ins, Baton needs Full Disk Access.",
    main: [
      h(
        "ol",
        { class: "grant" },
        h("li", {}, h("span", { class: "grant-n num" }, "1"), h("span", {}, "Click ", h("b", {}, "Open System Settings"), ". It opens Privacy & Security.")),
        h("li", {}, h("span", { class: "grant-n num" }, "2"), h("span", {}, "Go to ", h("b", {}, "Full Disk Access"), ". If Baton is not in the list, click + and choose Baton in Applications.")),
        h(
          "li",
          {},
          h("span", { class: "grant-n num" }, "3"),
          h(
            "span",
            {},
            "Turn on ",
            h("b", {}, "Baton"),
            ". If macOS asks, choose Quit & Reopen. If Baton is already on, remove it with − and add it again: macOS treats each new version of Baton as a new app.",
          ),
        ),
      ),
      s.access.offerRelaunch
        ? h("p", { class: "notice" }, "Baton still can't read Chrome. If you turned it on, macOS applies the permission after Baton restarts.")
        : h(
            "p",
            { class: "grant-wait", role: "status" },
            h("span", { class: "spinner" }),
            "Baton checks every 2 seconds and continues on its own. macOS may need you to quit and reopen Baton first.",
          ),
    ],
    aside: [
      h(
        "div",
        {},
        h("h3", { class: "aside-title" }, "What Baton reads"),
        h(
          "p",
          { class: "aside-text" },
          "Only your Chrome profile list and the six kinds of data it imports: sign-in cookies, history, bookmarks, site icons, top sites and site databases. Nothing leaves this Mac.",
        ),
        h("p", { class: "aside-text" }, "You can turn the permission off after importing. Baton needs it again only to import again."),
      ),
      neverImported(),
    ],
    secondary: s.access.offerRelaunch
      ? [{ label: "Open System Settings", run: () => shell.openFullDiskAccessSettings() }]
      : [{ label: "Try again", run: () => checkAccess() }],
    next: s.access.offerRelaunch
      ? { label: "Quit and reopen Baton", run: () => shell.relaunch() }
      : { label: "Open System Settings", run: () => shell.openFullDiskAccessSettings() },
  }),

  error: (s) => ({
    title: "Something went wrong",
    main: [h("p", { class: "notice notice--danger" }, s.error.message)],
    back: true,
    next: { label: "Try again", run: () => dispatch({ type: "retry" }) },
  }),
};

function loadingView(s) {
  return { main: [h("div", { class: "loading" }, h("span", { class: "spinner" }), h("p", {}, LOADING_TEXT[s.step]))] };
}

function steps() {
  const current = phaseIndex(state);
  return PHASES.map((label, i) =>
    h(
      "li",
      { class: `steps-item${i < current ? " steps-item--done" : i === current ? " steps-item--current" : ""}`, "aria-current": i === current ? "step" : false },
      i < current ? icon("i-check", "icon") : h("span", { class: "steps-n" }, String(i + 1)),
      label,
    ),
  );
}

function primary() {
  const next = VIEWS[state.step]?.(state).next;
  if (!next || next.disabled) return;
  if (next.run) next.run();
  else dispatch({ type: "next" });
}

function render() {
  const view = (VIEWS[state.step] ?? loadingView)(state);
  const scroll = document.getElementById("sites")?.scrollTop ?? 0;
  document.getElementById("steps").replaceChildren(...steps());

  const body = document.getElementById("body");
  body.className = `sheet-body${view.aside ? " sheet-body--aside" : ""}`;
  body.replaceChildren(
    ...[
      h("main", { class: "step-main" }, view.title && h("h1", { class: "step-title" }, view.title), view.lede && h("p", { class: "step-lede" }, view.lede), view.main),
      view.aside && h("aside", { class: "step-aside" }, view.aside),
    ].filter(Boolean),
  );
  const sites = document.getElementById("sites");
  if (sites) sites.scrollTop = scroll;

  document.getElementById("footer").replaceChildren(
    ...[
      h("span", {}, view.hint ?? ""),
      h("span", { class: "spacer" }),
      view.back && h("button", { class: "btn", onclick: () => dispatch({ type: "back" }) }, "Back"),
      ...(view.secondary ?? []).map((b) => h("button", { class: "btn", onclick: b.run }, b.label)),
      view.next && h("button", { class: "cta", disabled: view.next.disabled, onclick: primary }, view.next.label, h("kbd", {}, "⌘↵")),
    ].filter(Boolean),
  );
}

window.addEventListener("keydown", (e) => {
  if (e.metaKey && e.key === "Enter") {
    e.preventDefault();
    primary();
  }
});

async function previousImport() {
  try {
    return (await cli(["status", "--json"])).imported ?? null;
  } catch {
    return null;
  }
}

const start = new URLSearchParams(location.search).get("start") === "agents" ? "agents" : "import";
state = initialState(start, start === "import" ? await previousImport() : null);
render();
runWork();
