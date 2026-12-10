// @ts-check
// How long an action waits for the page to finish reacting to it. A click on a single-page app starts
// requests, and the page renders when they answer, so the action returns once every request it
// started is done and the DOM has been still for QUIET_MS, or after SETTLE_CAP_MS. Pure apart from
// the probes it is given.

import { DIALOG_URL } from "./dialogs.js";

export const QUIET_MS = 150;
export const SETTLE_CAP_MS = 5_000;
const POLL_MS = 50;

/** Request types a page renders from. Streams (EventSource, WebSocket) and images do not hold a click. */
const WAITED_FOR = new Set(["Document", "XHR", "Fetch", "Script"]);

/**
 * The page's open requests, each with its frame and when baton saw it start. Fed from the page's
 * Network events and Page.frameDetached.
 */
export class Inflight {
  /** @type {Map<string, { frameId: string, at: number }>} */
  #open = new Map();

  /** @param {string} method @param {any} e @param {number} now */
  onEvent(method, e, now) {
    if (method === "Network.requestWillBeSent") {
      // A blocked alert() waits on this request until the agent answers; the receipt reports the dialog.
      // A worker's own script has no document loader, and its end is reported to the worker's target.
      if (WAITED_FOR.has(e.type) && e.loaderId !== "" && !String(e.request?.url).startsWith(DIALOG_URL) && !this.#open.has(e.requestId))
        this.#open.set(e.requestId, { frameId: e.frameId, at: now });
    } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
      this.#open.delete(e.requestId);
    } else if (method === "Page.frameDetached") {
      // A cross-site iframe's document starts here, then the frame swaps to a target of its own, which
      // reports how its requests end. A removed frame's requests hold nothing either.
      for (const [id, r] of this.#open) if (r.frameId === e.frameId) this.#open.delete(id);
    }
  }

  /** Open requests that started at or after `since`, so a long poll from before the action is ignored. @param {number} since */
  openSince(since) {
    let n = 0;
    for (const r of this.#open.values()) if (r.at >= since) n++;
    return n;
  }
}

const SAME_DOCUMENT = new Set(["sameDocument", "historySameDocument"]);
/** A download or a 204 ends a load without a new document. */
const LOAD_ENDS = new Set(["Network.responseReceived", "Network.loadingFailed", "Network.loadingFinished"]);

/**
 * The document the page's top frame is loading and has not shown yet. Until it commits, Chrome holds
 * every command for the page (measured, Chrome 158: Runtime.evaluate and Page.enable answer nothing
 * while the server has not answered), so a call made then waits as long as the server does. Fed from
 * the page's Page and Network events, which Chrome sends meanwhile.
 */
export class NextDocument {
  #frameId;
  /** @type {{ url: string, loaderId: string, since: number } | undefined} */
  #loading;

  /** @param {string} frameId the top frame's id, which is the page's target id */
  constructor(frameId) {
    this.#frameId = frameId;
  }

  /** @param {string} method @param {any} e @param {number} now */
  onEvent(method, e, now) {
    if (method === "Page.frameStartedNavigating") {
      if (e.frameId === this.#frameId && !SAME_DOCUMENT.has(e.navigationType)) this.#loading = { url: e.url, loaderId: e.loaderId, since: now };
    } else if (method === "Page.frameNavigated") {
      if (!e.frame.parentId) this.#loading = undefined;
    } else if (LOAD_ENDS.has(method) && this.#loading?.loaderId === e.requestId) {
      // Chrome gives a document's request the id of its loader.
      this.#loading = undefined;
    }
  }

  /** @returns {{ url: string, since: number } | undefined} */
  get loading() {
    return this.#loading;
  }
}

/**
 * How long a call with timeout `wait` waits for the page's next document, counted from the load's
 * start: 0 waits with no limit, as a timeout of 0 does, and a value that is no timeout, such as
 * undefined, a negative number or a string, waits `fallback` ms; Playwright then answers for the value.
 * @param {unknown} wait @param {number} fallback
 */
export function loadingLimit(wait, fallback) {
  if (wait === 0) return Infinity;
  return typeof wait === "number" && wait > 0 ? wait : fallback;
}

/**
 * `domQuiet` resolves "quiet" once the DOM has not changed for `quietMs`, "busy" if it kept changing
 * for `maxMs`, and "gone" when a navigation replaced the document.
 * @typedef {{ open: () => number, domQuiet: (quietMs: number, maxMs: number) => Promise<"quiet" | "busy" | "gone">, now: () => number, sleep: (ms: number) => Promise<unknown> }} SettleProbe
 * @typedef {{ ms: number, busy?: string }} Settled `busy` says why the page was not quiet at the cap
 */

/** @param {SettleProbe} probe @param {number} [capMs] @returns {Promise<Settled>} */
export async function settle(probe, capMs = SETTLE_CAP_MS) {
  const start = probe.now();
  for (;;) {
    const elapsed = probe.now() - start;
    const open = probe.open();
    if (elapsed >= capMs) return { ms: elapsed, busy: open ? `${open} request${open === 1 ? "" : "s"} still open` : "the page kept changing" };
    if (open) {
      await probe.sleep(Math.min(POLL_MS, capMs - elapsed));
      continue;
    }
    const dom = await probe.domQuiet(QUIET_MS, capMs - elapsed);
    if (dom === "quiet" && !probe.open()) return { ms: probe.now() - start };
    if (dom === "gone") await probe.sleep(POLL_MS);
  }
}

/**
 * Runs in the page: resolves true once the DOM has been still for `quiet` ms, false after `max` ms.
 * A popup matching `closedPopup` has closed: its exit animation and its removal are not changes, nor
 * are the focus guards Radix removes along with it.
 */
export function domQuietInPage(/** @type {{ quiet: number, max: number, closedPopup: string }} */ { quiet, max, closedPopup }) {
  return new Promise((resolve) => {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let still;
    const finish = (/** @type {boolean} */ ok) => {
      observer.disconnect();
      clearTimeout(still);
      clearTimeout(end);
      resolve(ok);
    };
    const arm = () => {
      clearTimeout(still);
      still = setTimeout(() => finish(true), quiet);
    };
    /** A removed node no longer shows where it sat, so closed popups are noted while they are in the page. */
    const closing = new WeakSet();
    const note = () => document.querySelectorAll(closedPopup).forEach((e) => closing.add(e));
    const inClosing = (/** @type {Node} */ n) => n.isConnected && (n instanceof Element ? n : n.parentElement)?.closest(closedPopup) != null;
    const leaves = (/** @type {Node} */ n) => closing.has(n) || (n instanceof Element && [...n.children].some((c) => closing.has(c)));
    const removes = (/** @type {MutationRecord} */ r, /** @type {(n: Node) => boolean} */ ok) => r.type === "childList" && r.addedNodes.length === 0 && [...r.removedNodes].every(ok);
    const observer = new MutationObserver((records) => {
      note();
      const popupLeft = records.some((r) => removes(r, leaves));
      const guard = (/** @type {Node} */ n) => popupLeft && n instanceof Element && n.matches("[data-radix-focus-guard]");
      if (records.some((r) => !inClosing(r.target) && !removes(r, (n) => leaves(n) || guard(n)))) arm();
    });
    note();
    const end = setTimeout(() => finish(false), max);
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    arm();
  });
}
