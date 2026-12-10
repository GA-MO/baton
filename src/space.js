// @ts-check

import { readActions, safeUrl } from "./actions.js";
import { BrowserUnavailableError, browserState, raiseAgentChrome, withCdp } from "./browser.js";
import { connectCdp, getJson } from "./cdp.js";
import { DIALOG_DETACH, UNLOAD_RESTORE, UNLOAD_SHIM } from "./dialogs.js";
import { BatonError, asBatonError } from "./errors.js";
import { OVERLAY_ATTR, setOverlayAttr } from "./overlay-page.js";
import { IDLE_FINISH_MINUTES, acquireLease, clearUserControl, finishSpace, leaseHolder, listSpaces, loadSpace, readControl, saveSpace, spaceLastUsed, writeControl } from "./store.js";

/** @typedef {import("./store.js").Paths} Paths */
/** @typedef {"takeover" | "release" | "stop" | "show"} SpaceAction */
export const SPACE_ACTIONS = /** @type {const} */ (["takeover", "release", "stop", "show"]);
const PREVIEW_TIMEOUT = 2_000;

/**
 * `linger` is how long Stop leaves the pages open after the agent is stopped, so the overlay's bar can
 * say so before its window closes.
 * @param {Paths} p @param {number} port @param {number} id @param {SpaceAction} action @param {{ linger?: number }} [options]
 * @returns {Promise<{ id: number, control: import("./store.js").Control, targetId?: string }>}
 */
export async function controlSpace(p, port, id, action, options = {}) {
  const loaded = loadSpace(p, id);
  const control = readControl(p, id);
  if (loaded.state === "missing") throw new BatonError("not-found", `there is no task space ${id}; \`baton status\` lists them`);
  if (loaded.state === "finished") {
    if (action === "stop" && control === "stopped") return { id, control };
    throw new BatonError("not-found", `task space ${id} is finished`);
  }
  switch (action) {
    case "takeover": {
      if (control === null) writeControl(p, id, "user");
      const now = readControl(p, id);
      if (now === "user") await handPagesTo(p, port, loaded.record, "user");
      return { id, control: now };
    }
    case "release": {
      const now = clearUserControl(p, id);
      if (now === null) await handPagesTo(p, port, loaded.record, "agent");
      return { id, control: now };
    }
    case "stop": {
      writeControl(p, id, "stopped");
      if (options.linger) await new Promise((r) => setTimeout(r, options.linger));
      // Adopted tabs were the user's before the agent took them, so Stop leaves them open, as finish() does.
      const closing = loaded.record.pages.filter((pg) => pg.origin !== "adopted").map((pg) => pg.targetId);
      await onBrowser(p, port, (send) => Promise.all(closing.map((targetId) => send("Target.closeTarget", { targetId }).catch(() => {}))));
      finishIfUnheld(p, id);
      return { id, control: "stopped" };
    }
    case "show": {
      const targetId = await raiseAgentChrome(p, () =>
        onBrowser(p, port, async (send) => {
          const { targetInfos } = await send("Target.getTargets");
          const live = new Set(/** @type {{ targetId: string }[]} */ (targetInfos).map((t) => t.targetId));
          const first = loaded.record.pages.find((pg) => live.has(pg.targetId));
          if (!first) return undefined;
          await send("Target.activateTarget", { targetId: first.targetId });
          return first.targetId;
        }),
      );
      if (!targetId) throw new BatonError("not-found", `task space ${id} has no open page to show`);
      return { id, control, targetId };
    }
  }
}

/** @param {Paths} p @param {number} port @param {number} [now] @returns {Promise<number[]>} the ids finished */
export async function finishUnneededSpaces(p, port, now = Date.now()) {
  const cutoff = now - IDLE_FINISH_MINUTES * 60_000;
  const unheld = listSpaces(p).filter((r) => leaseHolder(p, r.id) === undefined);
  const open = unheld.some((r) => readControl(p, r.id) === "user") ? await openTargets(p, port) : undefined;
  /** @param {import("./store.js").SpaceRecord} r @returns {"idle" | "closed" | undefined} */
  const unneeded = (r) => {
    const control = readControl(p, r.id);
    if (control === null) return spaceLastUsed(p, r.id) < cutoff ? "idle" : undefined;
    if (control === "user" && open && !r.pages.some((pg) => open.has(pg.targetId))) return "closed";
    return undefined;
  };
  /** @type {number[]} */
  const finished = [];
  for (const { id } of unheld.filter(unneeded)) {
    let lease;
    try {
      lease = acquireLease(p, id);
    } catch (e) {
      if (asBatonError(e).code === "space-busy") continue;
      throw e;
    }
    try {
      const loaded = loadSpace(p, id);
      if (loaded.state !== "live") continue;
      const why = unneeded(loaded.record);
      if (why === undefined) continue;
      if (why === "idle") {
        const closing = loaded.record.pages.filter((pg) => pg.origin !== "adopted").map((pg) => pg.targetId);
        if (closing.length) await onBrowser(p, port, (send) => Promise.all(closing.map((targetId) => send("Target.closeTarget", { targetId }).catch(() => {}))));
        saveSpace(p, { ...loaded.record, finishedBy: "idle" });
      }
      finishSpace(p, id);
      finished.push(id);
    } finally {
      lease.release();
    }
  }
  return finished;
}

/** @param {Paths} p @param {number} port @returns {Promise<Set<string> | undefined>} */
async function openTargets(p, port) {
  const st = await browserState(p, port);
  if (st.state !== "running") return undefined;
  const list = await getJson(st.port, "/json/list").catch(() => undefined);
  return Array.isArray(list) ? new Set(list.map((t) => String(t?.id))) : undefined;
}

/** The space's timeline, newer than `since` when given. @param {Paths} p @param {number} id @param {string} [since] an ISO time */
export function spaceActions(p, id, since) {
  liveRecord(p, id);
  return readActions(p, id, since);
}

/**
 * A JPEG of the viewport of the space's most recently used page, scaled down to `width` CSS pixels
 * wide, with the point of the latest pointer action on that page. It goes over a connection to the
 * page's own CDP endpoint, which neither selects the tab nor raises its window. It leaves out the
 * in-page overlay unless `withOverlay`: hiding it for each of watch's previews would make it blink in
 * the window the person looks at, which shows it anyway.
 * @param {Paths} p @param {number} port @param {number} id @param {number} width @param {{ withOverlay?: boolean }} [options]
 */
export async function spacePreview(p, port, id, width, options = {}) {
  const record = liveRecord(p, id);
  const st = await browserState(p, port);
  if (st.state !== "running") throw new BrowserUnavailableError(`the agent browser is ${st.state}`);
  const { targetInfos } = await withCdp(st.wsUrl, (send) => send("Target.getTargets"));
  /** @type {Map<string, { url: string, title: string }>} */
  const live = new Map(/** @type {any[]} */ (targetInfos).map((t) => [t.targetId, t]));
  const lines = readActions(p, id);
  const page = currentPage(record, live, lines);
  if (!page) throw new BatonError("not-found", `task space ${id} has no open page to preview`);
  const capture = withCdp(`ws://127.0.0.1:${st.port}/devtools/page/${page.targetId}`, async (send) => {
    const { cssLayoutViewport: css, layoutViewport: device } = await send("Page.getLayoutMetrics");
    const scale = Math.min(1, width / css.clientWidth);
    const dpr = device.clientWidth / css.clientWidth;
    const overlay = (/** @type {string | null} */ value) => send("Runtime.evaluate", { expression: `(${setOverlayAttr})(${JSON.stringify([OVERLAY_ATTR.shot, value])})` });
    if (!options.withOverlay) await overlay("1");
    try {
      const { data } = await send("Page.captureScreenshot", {
        format: "jpeg",
        quality: 70,
        clip: { x: css.pageX, y: css.pageY, width: css.clientWidth, height: css.clientHeight, scale: scale / dpr },
      });
      return { data, scale };
    } finally {
      if (!options.withOverlay) await overlay(null);
    }
  });
  // Measured: a page showing alert() or confirm() answers neither call until the dialog closes.
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const busy = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new BatonError("page-busy", `page ${page.label} of task space ${id} is not answering, most likely because it shows a dialog; try again after it closes`)),
      PREVIEW_TIMEOUT,
    );
  });
  capture.catch(() => {});
  const shot = await Promise.race([capture, busy]).finally(() => clearTimeout(timer));
  const pointer = lines.findLast((l) => l.page === page.label && l.cursor);
  const info = /** @type {{ url: string, title: string }} */ (live.get(page.targetId));
  const size = jpegSize(Buffer.from(shot.data, "base64"));
  return {
    targetId: page.targetId,
    label: page.label,
    url: info.url,
    title: info.title,
    image: `data:image/jpeg;base64,${shot.data}`,
    width: size.width,
    height: size.height,
    cursor: pointer?.cursor
      ? { x: Math.round(pointer.cursor.x * shot.scale), y: Math.round(pointer.cursor.y * shot.scale), label: pointer.label ?? pointer.target ?? pointer.action }
      : null,
  };
}

/**
 * The page a person watching the space wants to see: the page of the newest timeline line that is still
 * open, otherwise the last open page.
 * @param {import("./store.js").SpaceRecord} record @param {{ has: (targetId: string) => boolean }} live
 * @param {import("./actions.js").ActionLine[]} lines @returns {import("./store.js").PageRecord | undefined}
 */
export function currentPage(record, live, lines) {
  const open = record.pages.filter((pg) => live.has(pg.targetId));
  const recent = lines.findLast((l) => open.some((pg) => pg.label === l.page));
  return open.find((pg) => pg.label === recent?.page) ?? open.at(-1);
}

/** Pixel size from a JPEG's start-of-frame segment; Chrome's rounding of a scaled clip is its own. @param {Buffer} jpeg */
export function jpegSize(jpeg) {
  for (let i = 2; i + 9 < jpeg.length; ) {
    if (jpeg[i] !== 0xff) break;
    const marker = jpeg[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return { width: jpeg.readUInt16BE(i + 7), height: jpeg.readUInt16BE(i + 5) };
    i += 2 + jpeg.readUInt16BE(i + 2);
  }
  throw new Error("the browser returned an image that is not a JPEG");
}

/** @param {Paths} p @param {number} id */
function liveRecord(p, id) {
  const loaded = loadSpace(p, id);
  if (loaded.state === "missing") throw new BatonError("not-found", `there is no task space ${id}; \`baton status\` lists them`);
  if (loaded.state === "finished") throw new BatonError("not-found", `task space ${id} is finished`);
  return loaded.record;
}

/**
 * Runs `fn` against the agent Chrome if it is up. A stopped Chrome has no pages to close or show.
 * @template T @param {Paths} p @param {number} port @param {(send: (method: string, params?: object) => Promise<any>) => Promise<T>} fn
 * @returns {Promise<T | undefined>}
 */
async function onBrowser(p, port, fn) {
  const st = await browserState(p, port);
  return st.state === "running" ? withCdp(st.wsUrl, fn) : undefined;
}

/** @param {Paths} p @param {number} port @param {import("./store.js").SpaceRecord} record @param {"user" | "agent"} holder */
async function handPagesTo(p, port, record, holder) {
  const targets = record.pages.filter((pg) => pg.origin !== "adopted").map((pg) => pg.targetId);
  const st = await browserState(p, port);
  if (targets.length === 0 || st.state !== "running") return;
  const cdp = await connectCdp(st.wsUrl).catch(() => undefined);
  if (!cdp) return;
  try {
    await Promise.all(targets.map((targetId) => inEveryDocument(cdp, targetId, holder === "user" ? UNLOAD_RESTORE : UNLOAD_SHIM)));
  } finally {
    cdp.close();
  }
}

/**
 * Runs `expression` in every document of a page: the top one and its iframes in the same process, and
 * the iframes in other processes through the targets Chrome attaches for them. A page that is gone,
 * or does not answer within PREVIEW_TIMEOUT because it shows a dialog, is skipped.
 * @param {import("./cdp.js").Cdp} cdp @param {string} targetId @param {string} expression
 */
async function inEveryDocument(cdp, targetId, expression) {
  /** @type {Set<string>} */
  const sessions = new Set();
  /** @type {Promise<unknown>[]} */
  const work = [];
  const send = (/** @type {string} */ method, /** @type {object} */ params, /** @type {string} */ sessionId) => work.push(cdp.send(method, params, sessionId).catch(() => {}));
  const enter = (/** @type {string} */ sessionId) => {
    sessions.add(sessionId);
    send("Runtime.enable", {}, sessionId);
    send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
  };
  // Runtime.enable reports each existing document as a context, and auto-attach each iframe target, before it answers.
  const off = cdp.on((e) => {
    if (!e.sessionId || !sessions.has(e.sessionId)) return;
    if (e.method === "Runtime.executionContextCreated" && e.params.context.auxData?.isDefault) send("Runtime.evaluate", { expression, contextId: e.params.context.id }, e.sessionId);
    if (e.method === "Target.attachedToTarget" && e.params.targetInfo.type === "iframe") enter(e.params.sessionId);
  });
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  try {
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    enter(sessionId);
    const all = (async () => {
      for (let i = 0; i < work.length; i++) await work[i];
    })();
    await Promise.race([all, new Promise((resolve) => (timer = setTimeout(resolve, PREVIEW_TIMEOUT)))]);
    await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
  } catch {
  } finally {
    clearTimeout(timer);
    off();
  }
}

const ANSWER_TIMEOUT = 1_000;

/**
 * Stops the load of each page of a space no one holds that answers nothing because its next document
 * has not arrived: Chrome holds every command for such a page until it does (settle.js NextDocument),
 * and Playwright's connect waits for every page. A space a run or the user holds, a tab the user
 * brought into a space, and a tab in no space may be waiting for that load, so they are left alone, as is a page that still answers
 * nothing after the stop, such as one showing a dialog. Each stopped page is told no run attends it,
 * which the run that left it could not do.
 * @param {Paths} p @param {string} wsUrl @returns {Promise<{ id: number, label: string, url: string }[]>}
 */
export async function stopHeldLoads(p, wsUrl) {
  const pages = listSpaces(p)
    .filter((r) => leaseHolder(p, r.id) === undefined && readControl(p, r.id) !== "user")
    .flatMap((r) => r.pages.filter((pg) => pg.origin !== "adopted").map((pg) => ({ id: r.id, label: pg.label, targetId: pg.targetId })));
  if (pages.length === 0) return [];
  const cdp = await connectCdp(wsUrl);
  try {
    const stopped = await Promise.all(
      pages.map(async (pg) => {
        try {
          const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: pg.targetId, flatten: true });
          const answers = () => answersWithin(cdp.send("Runtime.evaluate", { expression: "0" }, sessionId), ANSWER_TIMEOUT);
          if (await answers()) return [];
          await cdp.send("Page.stopLoading", {}, sessionId);
          if (!(await answers())) return [];
          await answersWithin(cdp.send("Runtime.evaluate", { expression: `${DIALOG_DETACH}; (${setOverlayAttr})(${JSON.stringify([OVERLAY_ATTR.run, null])})` }, sessionId), ANSWER_TIMEOUT);
          const { targetInfo } = await cdp.send("Target.getTargetInfo", { targetId: pg.targetId });
          return [{ id: pg.id, label: pg.label, url: safeUrl(targetInfo.url) }];
        } catch {
          return [];
        }
      }),
    );
    return stopped.flat();
  } finally {
    cdp.close();
  }
}

/** @param {Promise<unknown>} p @param {number} ms */
function answersWithin(p, ms) {
  /** @type {NodeJS.Timeout | undefined} */
  let t;
  return Promise.race([p.then(() => true, () => true), new Promise((r) => (t = setTimeout(r, ms, false)))]).finally(() => clearTimeout(t));
}

/**
 * A run that holds the lease finishes the space itself at its next call; otherwise the lease is free
 * and this process finishes it, so only a lease holder ever writes the record.
 * @param {Paths} p @param {number} id
 */
function finishIfUnheld(p, id) {
  let lease;
  try {
    lease = acquireLease(p, id);
  } catch (e) {
    if (asBatonError(e).code === "space-busy") return;
    throw e;
  }
  try {
    finishSpace(p, id);
  } finally {
    lease.release();
  }
}
