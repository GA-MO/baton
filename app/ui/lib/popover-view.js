// Pure mapping from `statusView(status)` to the tray popover, laid out like a macOS menu: a count
// in the header, an item for each space that needs the user, then an item for every other space.

/** @typedef {"help" | "driving" | "running" | "idle" | "stopping"} Kind */
/** @typedef {"open" | "show" | "takeover" | "release" | "stop"} PopoverAction */

const OPEN_AND_HELP = { action: "open", label: "Open and help" };
const RETURN = { action: "release", label: "Return to agent" };
const SHOW_PAGE = { action: "show", label: "Show page" };
const TAKE_OVER = { action: "takeover", label: "Take over" };

/** The … menu. Stop asks first, because it closes the space's pages for good. */
export const SPACE_MENU = [
  { action: "show", label: "Show window" },
  { action: "open", label: "Open in Baton" },
  { action: "stop", label: "Stop task…", confirm: true },
];

/**
 * How each kind of space shows, in popover order. A space that needs the user carries two push
 * buttons, the primary first; any other space has a quick action that shows on hover or focus.
 * A help request and a take-over both wait for the user (`state: "waiting"`); only the help request
 * has a reason, and there Return to agent ends the agent's wait as if the user had finished.
 */
export const KINDS = {
  help: {
    word: "Needs your help",
    needsYou: true,
    line: (s) => `${s.agent} asks: ${s.helpReason}`,
    primary: OPEN_AND_HELP,
    secondary: RETURN,
  },
  driving: {
    word: "You're driving",
    needsYou: true,
    line: (s) => `You're driving · ${s.agent} paused`,
    primary: RETURN,
    secondary: SHOW_PAGE,
  },
  running: {
    word: "Running",
    line: (s) => `${s.agent} · ${s.lastAction ?? s.title}`,
    quick: { ...TAKE_OVER, kbd: "⌘T" },
  },
  idle: {
    word: "Idle",
    line: (s) => `${s.agent} · idle`,
    quick: TAKE_OVER,
  },
  stopping: {
    word: "Stopping",
    line: (s) => `${s.agent} · stopping…`,
    busy: true,
  },
};

const ORDER = Object.keys(KINDS);

/** @returns {Kind} */
export function kindOf(space) {
  if (space.state === "waiting") return space.helpReason ? "help" : "driving";
  if (space.state === "stopped") return "stopping";
  return space.state === "running" ? "running" : "idle";
}

/** "now", "7m", "2h 5m", "3d" since `fromIso`, or null without a start time. */
export function age(fromIso, now) {
  const start = Date.parse(fromIso ?? "");
  if (Number.isNaN(start)) return null;
  const minutes = Math.max(0, Math.floor((now - start) / 60000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function present(space, now) {
  const kind = kindOf(space);
  const def = KINDS[kind];
  return {
    id: space.id,
    name: space.name,
    agent: space.agent,
    kind,
    word: def.word,
    line: def.line(space),
    age: def.busy ? null : age(space.startedAt, now),
    primary: def.primary ?? null,
    secondary: def.secondary ?? null,
    quick: def.quick ?? null,
    busy: def.busy === true,
    menu: def.busy ? [] : SPACE_MENU,
  };
}

/** The header's grey count: what needs the user, else how many agents run, else nothing. */
function count(needsYou, runningCount) {
  if (needsYou > 0) return `${needsYou} ${needsYou === 1 ? "needs" : "need"} you`;
  return runningCount > 0 ? `${runningCount} running` : null;
}

/** @param {ReturnType<typeof import("./status-view.js").statusView>} view */
export function popoverView(view, now) {
  const spaces = view.spaces.map((s) => present(s, now)).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const attention = spaces.filter((s) => KINDS[s.kind].needsYou);
  const others = spaces.filter((s) => !KINDS[s.kind].needsYou);
  return {
    count: count(attention.length, view.runningCount),
    attention,
    others,
    empty: spaces.length === 0,
  };
}
