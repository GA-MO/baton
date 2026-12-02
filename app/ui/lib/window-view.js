// Pure mapping from CLI results to what the main window renders. The window
// takes `statusView(status)` for spaces and calls these with `now` so the
// clocks and placements stay testable.

import { sensitiveReason } from "./sites.js";

/** Only a space the agent is working in, or that waits for you, changes under the user's eyes. */
const LIVE = new Set(["running", "waiting"]);
/**
 * Each poll spawns the CLI, and `status` costs the most (about 0.12 s of CPU,
 * measured with the real CLI), so the sidebar refreshes every 5 s; a finished
 * space shows up sooner through its actions poll failing with not-found. The
 * selected live space is followed by one `baton space <id> watch` instead of
 * the actions and preview polls, which remain the fallback if it fails.
 */
export const POLL_MS = { status: 5000, preview: 2000, actions: 1000 };

/**
 * The timeline after a watch "actions" event: the new lines appended, or the whole list on reset,
 * capped as the CLI caps the file.
 */
export function mergeActions(list, event) {
  return (event.reset ? event.actions : [...list, ...event.actions]).slice(-200);
}

/** The key that tells whether the timeline changed, as the actions poll computes it. */
export function actionsKey(list) {
  const last = list.at(-1);
  return `${list.length}|${last?.t}|${last?.outcome}`;
}

/**
 * What the window polls for the selected space. Nothing polls while the
 * window is hidden, and an idle or stopping space is read once, not polled.
 * @returns {{ preview: number, actions: number } | null}
 */
export function pollPlan(visible, state) {
  return visible && LIVE.has(state) ? { preview: POLL_MS.preview, actions: POLL_MS.actions } : null;
}

/** "0:41", "12:05", "1:02:03" since `fromIso`, or null without a start time. */
export function elapsed(fromIso, now) {
  const start = Date.parse(fromIso ?? "");
  if (Number.isNaN(start)) return null;
  const total = Math.max(0, Math.floor((now - start) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** The sidebar list in the popover's order (waiting first); running and waiting spaces show their clock. */
export function sidebarSpaces(view, now) {
  return view.groups.flatMap((g) => g.spaces).map((s) => ({
    id: s.id,
    name: s.name,
    tone: s.tone,
    pill: s.pill,
    time: LIVE.has(s.state) ? elapsed(s.startedAt, now) : null,
  }));
}

/** The space to show: the current one while it exists, else the first in the sidebar. */
export function pickSelection(spaces, selectedId) {
  if (spaces.some((s) => s.id === selectedId)) return selectedId;
  return spaces[0]?.id ?? null;
}

function host(url) {
  try {
    return new URL(url).host || url;
  } catch {
    return url ?? "";
  }
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The space header: who drives, for how long, where, and which controls apply. */
export function spaceDetail(space, now) {
  const time = space.state === "running" || space.state === "waiting" ? elapsed(space.startedAt, now) : null;
  const tools = new Set(space.tools.map((t) => t.action));
  // Only a help request waits for the user; after a take-over the user drives.
  const pill = space.state === "waiting" && space.helpReason == null ? "You're driving" : space.pill;
  return {
    id: space.id,
    name: space.name,
    state: space.state,
    tone: space.tone,
    pill: time ? `${pill} ${time}` : pill,
    agent: space.agent,
    site: space.pages[0] ? host(space.pages[0].url) : null,
    pageCount: space.pages.length === 0 ? "No pages open" : plural(space.pages.length, "page"),
    handoff: space.handoff,
    canStop: tools.has("stop"),
    canShow: tools.has("show") && space.pages.length > 0,
    helpReason: space.state === "waiting" ? space.helpReason : null,
    live: LIVE.has(space.state),
  };
}

/** A URL target reads as its host (the receipt chip carries the path); anything else (role and name, a selector) as given. */
function targetText(target) {
  if (typeof target !== "string") return "";
  if (!/^https?:\/\//.test(target)) return target;
  try {
    return new URL(target).host;
  } catch {
    return target;
  }
}

/** Where a navigation landed: the path on the same host, host and path on another. */
function urlChip({ from, to }) {
  try {
    const a = new URL(from);
    const b = new URL(to);
    const path = b.pathname === "/" ? "" : b.pathname;
    return a.host === b.host && path ? path : `${b.host}${path}`;
  } catch {
    return to;
  }
}

/**
 * Receipt chips from the logged receipt `{ url?: {from, to}, title?: {from, to},
 * dialogs?: {from, to}, popups?: string[] }`: where the page went, what opened
 * or closed, and the error code of a failed action.
 */
function chips(line) {
  const out = [];
  if (line.outcome !== "ok") out.push({ kind: "error", text: line.outcome || "error" });
  const r = line.receipt ?? {};
  if (r.url) out.push({ kind: "url", text: urlChip(r.url) });
  if (r.dialogs) {
    const n = r.dialogs.to - r.dialogs.from;
    if (n > 0) out.push({ kind: "event", text: n === 1 ? "dialog opened" : `${n} dialogs opened` });
    if (n < 0) out.push({ kind: "event", text: n === -1 ? "dialog closed" : `${-n} dialogs closed` });
  }
  for (const label of r.popups ?? []) out.push({ kind: "event", text: `popup ${label} opened` });
  return out;
}

/** Actions that read or wait rather than drive the page; the timeline shows them quieter. */
const QUIET = new Set(["wait", "evaluate", "cdp", "snapshot", "innerText", "screenshot", "fetch", "inspect"]);

/**
 * Timeline rows oldest first, as the agent did them. A row reads as the
 * agent's label, or its target when it gave none. A run of quiet rows of the
 * same kind (waits polling a page) folds into one row with a count. The newest
 * row of a live space is `fresh`, the one the cursor is on.
 * @param {{ t: string, page: string, action: string, label: string | null, target: string | null, outcome: string, receipt: object | null }[]} actions
 */
export function timelineRows(actions, { live, timeZone } = {}) {
  const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone });
  const rows = [];
  actions.forEach((line, i) => {
    const row = {
      key: `${line.t}#${i}`,
      verb: line.action,
      text: line.label || targetText(line.target),
      detail: line.label ? line.target : null,
      time: clock.format(new Date(line.t)),
      ok: line.outcome === "ok",
      quiet: QUIET.has(line.action),
      count: 1,
      chips: chips(line),
      fresh: false,
    };
    const prev = rows.at(-1);
    const folds = (r) => r.quiet && r.ok && r.chips.length === 0;
    if (prev && folds(prev) && folds(row) && prev.verb === row.verb) rows[rows.length - 1] = { ...row, key: prev.key, count: prev.count + 1 };
    else rows.push(row);
  });
  if (live && rows.length > 0) rows[rows.length - 1].fresh = true;
  return rows;
}

const withoutQuery = (url) => {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url;
  }
};

/** The page's URL just before line `i`, as far as the log tells. */
function urlBefore(lines, i) {
  for (let j = i - 1; j >= 0; j--) {
    if (lines[j].receipt?.url) return lines[j].receipt.url.to;
    if (lines[j].action === "goto" && lines[j].outcome === "ok") return lines[j].target;
  }
  return null;
}

/**
 * Whether the preview's cursor still points at something on screen. The CLI
 * leaves the cursor at its old coordinates after a click navigates, so it is
 * drawn only while the page is the one the cursor's action happened on:
 * nothing navigated since, or the page is back at that URL.
 */
export function cursorIsCurrent(actions, preview) {
  if (!preview?.cursor) return false;
  const lines = actions.filter((l) => l.page === preview.label);
  const i = lines.findLastIndex((l) => l.cursor);
  if (i < 0) return false;
  if (!lines.slice(i).some((l) => l.receipt?.url)) return true;
  const at = lines[i].receipt?.url?.from ?? urlBefore(lines, i);
  return at != null && withoutQuery(at) === withoutQuery(preview.url);
}

export function timelineSummary(actions) {
  return actions.length === 0 ? "" : plural(actions.length, "step");
}

/** The agent's name tag: "Claude · คลิก ค้นหา", or just the agent before it labels anything. */
export function cursorTag(agent, label) {
  return label ? `${agent} · ${label}` : agent;
}

/** Arrow tip to tag corner, in CSS px. */
const TAG_GAP = { x: 12, y: 18 };

/**
 * Where the agent cursor sits over the preview, drawn with `object-fit:
 * contain` into `box`. The tag hangs below-right of the tip and flips left or
 * above when it would leave the box, the way multiplayer cursors do near an edge.
 * @param {{ width: number, height: number, cursor: { x: number, y: number } | null }} preview
 * @param {{ width: number, height: number }} box
 * @param {{ width: number, height: number }} tag
 * @returns {{ x: number, y: number, flipX: boolean, flipY: boolean } | null}
 */
export function cursorPlacement(preview, box, tag) {
  const c = preview?.cursor;
  if (!c || !(preview.width > 0 && preview.height > 0)) return null;
  if (c.x < 0 || c.y < 0 || c.x > preview.width || c.y > preview.height) return null;
  const scale = Math.min(box.width / preview.width, box.height / preview.height);
  const x = (box.width - preview.width * scale) / 2 + c.x * scale;
  const y = (box.height - preview.height * scale) / 2 + c.y * scale;
  return {
    x,
    y,
    flipX: x + TAG_GAP.x + tag.width > box.width,
    flipY: y + TAG_GAP.y + tag.height > box.height,
  };
}

/** The Sites page: what the last import let agents use. */
export function sitesView(imported) {
  if (!imported) return null;
  const f = imported.filter ?? { kind: "all", except: [] };
  const domains = (f.kind === "only" ? f.domains : f.except) ?? [];
  const rows = [...domains].sort().map((domain) => ({ domain, reason: sensitiveReason(domain) }));
  if (f.kind === "only") {
    return { from: imported.from, at: imported.at, mode: "only", summary: `Only ${plural(rows.length, "site")}`, listLabel: "Agents use", rows };
  }
  return {
    from: imported.from,
    at: imported.at,
    mode: "except",
    summary: rows.length === 0 ? "All sites" : `All sites except ${rows.length}`,
    listLabel: "Kept out",
    rows,
  };
}

/** The Agents page: one row per agent `baton agents` knows. */
export function agentRows(agents) {
  return agents.map((a) => {
    const what = a.kind === "mcp" ? "Baton connector" : "browser skill";
    const installed = a.kind === "mcp" ? `Baton connector installed${a.via === "extension" ? " (extension)" : ""}` : "Browser skill installed";
    return {
      id: a.id,
      name: a.name,
      path: a.path,
      tone: a.installed ? "ok" : a.detected ? "todo" : "absent",
      status: a.installed ? installed : a.detected ? `Found, ${what} not installed` : "Not found on this Mac",
    };
  });
}
