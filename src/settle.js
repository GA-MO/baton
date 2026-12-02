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

/** Runs in the page: resolves true once the DOM has been still for `quiet` ms, false after `max` ms. */
export function domQuietInPage(/** @type {{ quiet: number, max: number }} */ { quiet, max }) {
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
    const observer = new MutationObserver(arm);
    const end = setTimeout(() => finish(false), max);
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    arm();
  });
}
