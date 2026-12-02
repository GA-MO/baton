// Pure mapping from `baton status --json` to what the tray popover renders.

/** @typedef {"running" | "waiting" | "idle" | "stopped"} SpaceState */
/** @typedef {"show" | "takeover" | "release" | "stop"} SpaceAction */

/**
 * Everything the popover shows per space state. The hand-off switch has a lit
 * half naming who drives and an unlit half naming the action that flips it;
 * Take over and Return to agent are that one switch seen from each side.
 */
export const SPACE_STATES = {
  waiting: {
    pill: "Waiting for you", tone: "you", group: "Needs you",
    handoff: { lit: "You're driving", action: "release", label: "Return to agent" },
    tools: ["show", "stop"],
  },
  running: {
    pill: "Running", tone: "agent", group: "Running",
    handoff: { lit: "Agent driving", action: "takeover", label: "Take over", kbd: "⌘T" },
    tools: ["show", "stop"],
  },
  idle: {
    pill: "Idle", tone: "idle", group: "Idle",
    handoff: { lit: "Agent idle", action: "takeover", label: "Take over", kbd: "⌘T" },
    tools: ["show", "stop"],
  },
  stopped: { pill: "Stopping", tone: "stopped", group: "Stopping", handoff: null, tools: [] },
};

/** Popover order: what needs you first, then what the agent drives. */
const GROUP_ORDER = ["waiting", "running", "idle", "stopped"];

export const TOOL_LABELS = { show: "Show", stop: "Stop" };

const BROWSER_LABELS = {
  running: "Agent browser running",
  stopped: "Agent browser stopped",
  unresponsive: "Agent browser not responding",
  "port-conflict": "Another program uses the agent browser's port",
};

/** CLI arguments for a popover button. */
export function actionArgs(id, action) {
  return ["space", String(id), action, "--json"];
}

function pageTitle(pages) {
  const page = pages?.[0];
  if (!page) return "No pages open";
  if (page.title) return page.title;
  try {
    return new URL(page.url).host || page.url;
  } catch {
    return page.url ?? "Untitled page";
  }
}

/** `lastAction` is `{ t, action, label }`; the agent's label reads better than the bare verb. */
function lastActionText(lastAction) {
  if (!lastAction) return null;
  return lastAction.label || lastAction.action || null;
}

export function statusView(status) {
  const spaces = (status.spaces ?? []).map((space) => {
    const state = Object.hasOwn(SPACE_STATES, space.state) ? space.state : "idle";
    const def = SPACE_STATES[state];
    return {
      id: space.id,
      name: space.name || `Space ${space.id}`,
      state,
      pill: def.pill,
      tone: def.tone,
      title: pageTitle(space.pages),
      agent: space.agent || "Agent",
      startedAt: space.startedAt ?? null,
      pages: space.pages ?? [],
      lastAction: lastActionText(space.lastAction),
      helpReason: state === "waiting" ? (space.helpReason ?? null) : null,
      handoff: def.handoff,
      tools: def.tools.map((action) => ({ action, label: TOOL_LABELS[action] })),
    };
  });
  const groups = GROUP_ORDER.map((state) => ({
    label: SPACE_STATES[state].group,
    spaces: spaces.filter((s) => s.state === state),
  })).filter((g) => g.spaces.length > 0);
  const browser = status.browser ?? { state: "stopped" };
  return {
    runningCount: spaces.filter((s) => s.state === "running").length,
    waitingCount: spaces.filter((s) => s.state === "waiting").length,
    spaces,
    groups,
    browser: {
      state: browser.state,
      label: BROWSER_LABELS[browser.state] ?? `Agent browser ${browser.state}`,
      port: browser.port ?? null,
      ram: browser.state === "running" && Number.isFinite(browser.rssMB) ? `${Math.round(browser.rssMB)} MB` : null,
    },
    imported: status.imported ?? null,
  };
}

/**
 * Spaces that entered `waiting` since the previous poll. The first poll
 * (previous = null) only records a baseline, so launching the app does not
 * replay old hand-offs. A space first seen already waiting counts as entering it.
 * @param {Map<number, string> | null} previous
 * @param {{ id: number, state: string }[]} spaces
 */
export function waitingTransitions(previous, spaces) {
  const states = new Map(spaces.map((s) => [s.id, s.state]));
  if (previous === null) return { entered: [], states };
  const entered = spaces.filter((s) => s.state === "waiting" && previous.get(s.id) !== "waiting");
  return { entered, states };
}
