// The onboarding flow as an explicit state machine. `reduce` is pure; the
// window runs the CLI call that `commandFor` names whenever the machine sits
// in a work step, then feeds the result back as `loaded` or `failed`.

import { defaultExcluded, sensitiveReason } from "./sites.js";

/** @typedef {"loadingProfiles" | "profile" | "loadingSites" | "sites" | "importing" | "imported" | "loadingAgents" | "agents" | "settingUp" | "done" | "fullDiskAccess" | "error"} Step */

/** How often the Full Disk Access step checks whether Chrome is readable yet. */
export const ACCESS_POLL_MS = 2000;
/** How long checks may keep failing after the user comes back before Baton offers to relaunch. */
export const RELAUNCH_AFTER_MS = 20000;

/** Where each work step returns to when the user backs out of its error. */
const BACK_FROM_ERROR = {
  loadingProfiles: "loadingProfiles",
  loadingSites: "profile",
  importing: "sites",
  loadingAgents: "imported",
  settingUp: "agents",
};

/** The phase shown in the progress header for each step; done is past the last one. */
export const PHASES = ["Chrome profile", "Sites", "Import", "Agents"];
const PHASE_OF = {
  loadingProfiles: 0, profile: 0, loadingSites: 1, sites: 1, importing: 2, imported: 2,
  loadingAgents: 3, agents: 3, settingUp: 3, done: 4,
};

/**
 * @param {"import" | "agents"} start
 * @param {{ from?: string, filter?: { kind: "all", except: string[] } | { kind: "only", domains: string[] } } | null} previousImport
 */
export function initialState(start = "import", previousImport = null) {
  return {
    step: start === "agents" ? "loadingAgents" : "loadingProfiles",
    profiles: [],
    from: null,
    sites: [],
    mode: "except",
    excluded: new Set(),
    included: new Set(),
    previousImport,
    items: null,
    agents: [],
    chosen: new Set(),
    setup: null,
    error: null,
    access: null,
  };
}

export function phaseIndex(state) {
  if (state.step === "error") return PHASE_OF[state.error.retry];
  if (state.step === "fullDiskAccess") return PHASE_OF[state.access.retry];
  return PHASE_OF[state.step];
}

function toggled(set, value) {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

function defaultProfile(profiles, previousImport) {
  const dirs = profiles.map((p) => p.dir);
  if (previousImport?.from && dirs.includes(previousImport.from)) return previousImport.from;
  return (profiles.find((p) => p.lastUsed) ?? profiles[0])?.dir ?? null;
}

function sitesLoaded(state, sites) {
  const filter = state.previousImport?.filter;
  if (filter?.kind === "only") {
    return { ...state, step: "sites", sites, mode: "only", included: new Set(filter.domains ?? []), excluded: defaultExcluded(sites) };
  }
  const excluded = filter?.kind === "all" ? new Set(filter.except ?? []) : defaultExcluded(sites);
  return { ...state, step: "sites", sites, mode: "except", excluded, included: new Set() };
}

/** One row per site with its Use / Keep out position, whichever mode is on. */
export function siteRows(state) {
  const most = Math.max(1, ...state.sites.map((s) => s.visits));
  return state.sites.map((site) => ({
    domain: site.domain,
    visits: site.visits,
    share: site.visits / most,
    use: state.mode === "except" ? !state.excluded.has(site.domain) : state.included.has(site.domain),
    reason: sensitiveReason(site.domain),
  }));
}

export function canImport(state) {
  return state.step === "sites" && (state.mode === "except" || state.included.size > 0);
}

/** `event.kind` is the CLI boundary's ErrorKind. */
const failed = (state, event) =>
  event.kind === "needs-full-disk-access"
    ? { ...state, step: "fullDiskAccess", access: { retry: state.step, returnedAt: null, offerRelaunch: false } }
    : { ...state, step: "error", error: { message: event.message, retry: state.step, back: BACK_FROM_ERROR[state.step] } };

/** The work step the Full Disk Access step stands in for, as if it had never left it. */
const resumed = (state) => ({ ...state, step: state.access.retry, access: null });

function stillDenied(state, event) {
  const { returnedAt, offerRelaunch } = state.access;
  if (offerRelaunch || returnedAt == null || event.at - returnedAt < RELAUNCH_AFTER_MS) return state;
  return { ...state, access: { ...state.access, offerRelaunch: true } };
}

/** Each step lists the events it accepts. Any other event leaves the state unchanged. */
const TRANSITIONS = {
  loadingProfiles: {
    loaded: (s, e) => ({ ...s, step: "profile", profiles: e.data, from: defaultProfile(e.data, s.previousImport) }),
    failed,
  },
  profile: {
    selectProfile: (s, e) => ({ ...s, from: e.dir }),
    next: (s) => (s.from ? { ...s, step: "loadingSites" } : s),
  },
  loadingSites: {
    loaded: (s, e) => sitesLoaded(s, e.data),
    failed,
  },
  sites: {
    setMode: (s, e) => ({ ...s, mode: e.mode }),
    toggleSite: (s, e) =>
      s.mode === "except" ? { ...s, excluded: toggled(s.excluded, e.domain) } : { ...s, included: toggled(s.included, e.domain) },
    back: (s) => ({ ...s, step: "profile" }),
    next: (s) => (canImport(s) ? { ...s, step: "importing" } : s),
  },
  importing: {
    loaded: (s, e) => ({ ...s, step: "imported", items: e.data.items }),
    failed,
  },
  imported: {
    next: (s) => ({ ...s, step: "loadingAgents" }),
  },
  loadingAgents: {
    loaded: (s, e) => ({ ...s, step: "agents", agents: e.data, chosen: new Set(e.data.filter((a) => a.detected).map((a) => a.id)) }),
    failed,
  },
  agents: {
    toggleAgent: (s, e) => ({ ...s, chosen: toggled(s.chosen, e.id) }),
    next: (s) => ({ ...s, step: "settingUp" }),
  },
  settingUp: {
    loaded: (s, e) => ({ ...s, step: "done", setup: e.data }),
    failed,
  },
  done: {},
  // The window re-runs the blocked work step's command every ACCESS_POLL_MS
  // and reports each result here; `returned` marks the user coming back to Baton.
  fullDiskAccess: {
    loaded: (s, e) => reduce(resumed(s), e),
    failed: (s, e) => (e.kind === "needs-full-disk-access" ? stillDenied(s, e) : reduce(resumed(s), e)),
    returned: (s, e) => ({ ...s, access: { ...s.access, returnedAt: e.at } }),
  },
  error: {
    retry: (s) => ({ ...s, step: s.error.retry, error: null }),
    back: (s) => ({ ...s, step: s.error.back, error: null }),
  },
};

export function reduce(state, event) {
  const handler = TRANSITIONS[state.step][event.type];
  return handler ? handler(state, event) : state;
}

function sortedList(set) {
  return [...set].sort().join(",");
}

export function importArgs(state) {
  const filter =
    state.mode === "only"
      ? ["--only", sortedList(state.included)]
      : state.excluded.size > 0
        ? ["--all", "--except", sortedList(state.excluded)]
        : ["--all"];
  return ["import", ...filter, "--from", state.from, "--stop-browser", "--json"];
}

export function setupArgs(state) {
  const agents = state.agents.map((a) => a.id).filter((id) => state.chosen.has(id));
  // An empty --agents installs no skill; leaving it out would install into every detected agent.
  return ["setup", "--agents", agents.join(","), "--cli", "--json"];
}

const ITEM_LABELS = {
  cookies: "Sign-in cookies",
  history: "History entries",
  bookmarks: "Bookmarks",
  favicons: "Site icons",
  topSites: "Top sites",
  indexedDB: "Site databases",
};

/** Import counts for display. The CLI reports null for an item the source profile lacks. */
export function importCounts(items) {
  return Object.entries(ITEM_LABELS).map(([key, label]) => {
    const n = items?.[key];
    return { key, label, value: typeof n === "number" ? String(n) : "—" };
  });
}

const SETUP_RESULTS = {
  installed: "Installed",
  unchanged: "Already set up",
  conflict: "Not changed: another file is in the way",
};

/** One row per agent and the command-line tool, from `setup --json`. */
export function setupRows(setup, agents) {
  const name = (id) => agents.find((a) => a.id === id)?.name ?? id;
  const rows = (setup?.agents ?? []).map((a) => ({ name: name(a.id), path: a.path, result: a.result }));
  if (setup?.cli) rows.push({ name: "Command-line tool", path: setup.cli.path, result: setup.cli.result });
  return rows.map((r) => ({ ...r, status: SETUP_RESULTS[r.result] ?? r.result, conflict: r.result === "conflict" }));
}

/** Apps that load Baton only after a restart, such as Claude Desktop after its config changed. */
export function restartNotes(setup) {
  return (setup?.agents ?? []).filter((a) => a.restart).map((a) => `Quit and reopen ${a.restart} to load Baton.`);
}

/** The CLI call a work step waits on, or null in a step that waits on the user. */
export function commandFor(state) {
  switch (state.step) {
    case "loadingProfiles":
      return ["profiles", "--json"];
    case "loadingSites":
      return ["sites", "--from", state.from, "--json"];
    case "importing":
      return importArgs(state);
    case "loadingAgents":
      return ["agents", "--json"];
    case "settingUp":
      return setupArgs(state);
    default:
      return null;
  }
}

/** The command the Full Disk Access step re-runs until Chrome is readable. */
export function accessCheckCommand(state) {
  return state.step === "fullDiskAccess" ? commandFor(resumed(state)) : null;
}
