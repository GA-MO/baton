// @ts-check
// Why a selector found nothing to act on. When an action times out before sending anything, baton
// looks at every element the selector could mean, hidden ones included, and says what stood in the
// way: hidden, disabled, off screen, or covered by another element such as a dialog's overlay.

import { BatonError } from "./errors.js";

/**
 * @typedef {{ what: string, visible: boolean, disabled: boolean, inViewport: boolean, inDialog: boolean, coveredBy: string | null }} Candidate
 * @typedef {{ count: number, dialogOpen: boolean, candidates: Candidate[] }} Candidates
 * @typedef {{ covered?: boolean, disabled?: boolean }} Blockers what stops an action that Playwright would wait out
 */

/**
 * Runs in the page over every element the selector's steps match, hidden ones included, given as the
 * first element's handle and the others'. @param {Element} first @param {Element[]} others @returns {Candidates}
 */
export function readCandidates(first, others) {
  const els = [first, ...others];
  const describe = (/** @type {Element} */ el) => {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : "";
    const cls = !id && typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
    const role = el.getAttribute("role");
    const text = ((el instanceof HTMLElement ? el.innerText : el.textContent) ?? "").trim().replace(/\s+/g, " ");
    const shown = text.length > 40 ? `${text.slice(0, 39)}…` : text;
    return `<${tag}${id}${cls}${role ? ` role=${role}` : ""}>${shown ? ` "${shown}"` : ""}`;
  };
  /** Whether `inner` is `outer` or inside it, across shadow roots. @param {Node} outer @param {Node} inner */
  const holds = (outer, inner) => {
    for (let n = /** @type {Node | null} */ (inner); n; n = n instanceof ShadowRoot ? n.host : n.parentNode) if (n === outer) return true;
    return false;
  };
  const dialogs = [...document.querySelectorAll("[role=dialog], [role=alertdialog], dialog[open]")].filter((d) => d.checkVisibility());
  return {
    count: els.length,
    dialogOpen: dialogs.length > 0,
    candidates: els.slice(0, 5).map((el) => {
      const r = el.getBoundingClientRect();
      const visible = el.checkVisibility({ visibilityProperty: true }) && r.width > 0 && r.height > 0;
      const disabled = el.matches(":disabled") || el.closest("[aria-disabled=true], [inert]") !== null;
      const inViewport = r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
      let coveredBy = null;
      if (visible && inViewport) {
        const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
        const y = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
        // The point's element through open shadow roots, as Playwright's own hit test finds it: the
        // document's answer for anything inside a component is the component's host.
        let hit = document.elementFromPoint(x, y);
        for (let inner = hit?.shadowRoot?.elementFromPoint(x, y); inner && inner !== hit; inner = hit?.shadowRoot?.elementFromPoint(x, y)) hit = inner;
        if (hit && !holds(el, hit) && !holds(hit, el)) coveredBy = describe(hit);
      }
      return { what: describe(el), visible, disabled, inViewport, inDialog: dialogs.some((d) => d.contains(el)), coveredBy };
    }),
  };
}

/**
 * The error for an action that never found an element it could act on. Nothing was sent, so the
 * agent may fix the selector and try again.
 * @param {string} selector @param {number} ms @param {Candidates | undefined} c @param {string} [log] Playwright's last call-log lines
 */
export function notActionable(selector, ms, c, log) {
  const head = `no actionable element for "${selector}" within ${ms} ms`;
  const tail = "Nothing was sent to the page.";
  if (!c) return new BatonError("not-actionable", `${head}${log ? ` (${log})` : ""}. Take a snapshot to find it. ${tail}`);
  if (c.count === 0) return new BatonError("not-actionable", `${head}: nothing on the page matches it. Take a snapshot to find the element. ${tail}`);
  const listed = c.count > c.candidates.length ? ` (the first ${c.candidates.length} of ${c.count})` : "";
  const shown = c.candidates.filter((x) => x.visible);
  if (shown.length === 0)
    return new BatonError(
      "not-actionable",
      `${head}: it matches ${c.count === 1 ? "1 element, which is hidden" : `${c.count} elements, all hidden`}${listed}: ${c.candidates.map((x) => x.what).join(", ")}. ` +
        `Selectors match visible elements only; take a snapshot to find the one on screen. ${tail}`,
    );
  const hidden = c.count - shown.length;
  const why = shown.map((x) => `${x.what} ${reason(x)}`);
  const behindDialog = c.dialogOpen && shown.some((x) => !x.inDialog && x.coveredBy);
  const fix = behindDialog
    ? `A dialog is open in front of the page: scope the selector to it, as in "loc=role:dialog >> ${selector}", or close the dialog first.`
    : "Take a snapshot to see the element's state.";
  return new BatonError("not-actionable", `${head}: ${why.join("; ")}${hidden > 0 ? ` (${hidden} more ${hidden === 1 ? "match is" : "matches are"} hidden)` : ""}. ${fix} ${tail}`);
}

/** Node's timers fire at once past this, so Playwright would time out after 1 ms. */
const MAX_TIMEOUT = 2 ** 31 - 1;

/** An action's `timeout` option, checked where the agent passes it. 0 waits with no limit, as in Playwright. @param {string} call @param {unknown} timeout */
export function actionTimeout(call, timeout) {
  if (typeof timeout === "number" && timeout >= 0 && timeout <= MAX_TIMEOUT) return timeout;
  const shown = typeof timeout === "string" ? JSON.stringify(timeout) : String(timeout);
  throw new Error(`${call}() option "timeout" must be a number of milliseconds from 0 to ${MAX_TIMEOUT} (0 waits with no limit), not ${shown}`);
}

/**
 * The element a selector picked is on screen but cannot take the action yet, for one of the reasons
 * the action names: waiting for it rarely helps. @param {Candidates} c @param {Blockers} blockers
 */
export function isBlocked(c, blockers) {
  return c.candidates.some((x) => x.visible && ((blockers.disabled === true && x.disabled) || (blockers.covered === true && x.coveredBy !== null)));
}

/** @param {Candidate} x */
function reason(x) {
  if (x.coveredBy) return `is covered by ${x.coveredBy}`;
  if (x.disabled) return "is disabled";
  if (!x.inViewport) return "is off screen";
  return "looked ready when baton checked, so it moved or re-rendered while baton waited";
}
