// @ts-check
// `baton status`: the browser, every live task space with its derived state, the last import, and the
// last time Baton restarted a Chrome that stopped rendering.

import { lastAction } from "./actions.js";
import { browserState, browserStats } from "./browser.js";
import { readImportRecord } from "./imported.js";
import { lastRenderHang } from "./render-hang.js";
import { finishUnneededSpaces } from "./space.js";
import { leaseHolder, listSpaces, readControl, spaceState, spaceUpdatedAt } from "./store.js";

/** @typedef {import("./store.js").Paths} Paths */

/**
 * One space as `status --json` lists it. `targets` are the browser's open pages; a stopped Chrome has none.
 * @param {Paths} p @param {import("./store.js").SpaceRecord} r @param {Map<string, { url: string, title: string }>} targets
 */
export function spaceStatus(p, r, targets) {
  const control = readControl(p, r.id);
  const leasePid = leaseHolder(p, r.id);
  return {
    id: r.id,
    name: r.name,
    state: spaceState(control, leasePid),
    control,
    leasePid: leasePid ?? null,
    pages: r.pages.flatMap((pg) => {
      const t = targets.get(pg.targetId);
      return t ? [{ label: pg.label, targetId: pg.targetId, url: t.url, title: t.title }] : [];
    }),
    updatedAt: spaceUpdatedAt(p, r.id),
    agent: r.agent ?? null,
    startedAt: r.startedAt ?? null,
    lastAction: lastAction(p, r.id),
    // A reason left by a run that ended while waiting means nothing once the user has given the space back.
    helpReason: control === "user" ? (r.helpReason ?? null) : null,
  };
}

/** @param {Paths} p @param {number} port */
export async function status(p, port) {
  // The app polls status every 5 s, which makes it the place where forgotten spaces get finished.
  await finishUnneededSpaces(p, port).catch(() => []);
  const st = await browserState(p, port);
  const stats = st.state === "running" ? await browserStats(p, st.port) : undefined;
  const spaces = listSpaces(p).map((r) => spaceStatus(p, r, stats?.targets ?? new Map()));
  return {
    home: p.home,
    browser: {
      state: st.state,
      pid: "pid" in st ? st.pid : null,
      port: ("port" in st ? st.port : undefined) ?? port,
      rssMB: stats?.rssMB ?? null,
    },
    spaces,
    imported: readImportRecord(p.imported),
    lastRenderHang: lastRenderHang(p),
  };
}
