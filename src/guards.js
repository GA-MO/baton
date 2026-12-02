// @ts-check
// Chrome opens some of its own windows from a page: the context menu, a <select>'s options, and a new
// window for a link with a target. From the agent's background window they open over the user's screen,
// or bring the agent Chrome to the front (measured in the live-view prototype). The live view
// (src/live.js) runs GUARD_SCRIPT on the pages it follows, in an isolated world the page's own scripts
// cannot see, and draws these in Baton instead.

/** The isolated world's name, and the binding the script reports through. */
export const GUARD_WORLD = "baton";
export const GUARD_BINDING = "__batonGuard";

/**
 * @typedef {{ x: number, y: number, width: number, height: number }} Rect
 * @typedef {{ kind: "contextmenu", x: number, y: number, link: string | null, selection: string }
 *   | { kind: "select", rect: Rect, options: { label: string, disabled: boolean }[], selected: number }
 *   | { kind: "open", url: string }} GuardEvent
 */

/**
 * `on` is false once the live view has gone, so the page behaves as Chrome's own again. `user` is true
 * while the user drives: only then are links with a target opened by Baton, so a run still sees its
 * popups. Points are in the top document's CSS pixels.
 */
export const GUARD_SCRIPT = `(() => {
  if (globalThis.__baton) return;
  const state = { on: true, user: false };
  const emit = (event) => { try { globalThis.${GUARD_BINDING}(JSON.stringify(event)); } catch {} };
  const offset = () => {
    let x = 0, y = 0, w = window;
    try {
      while (w !== w.top && w.frameElement) {
        const r = w.frameElement.getBoundingClientRect();
        x += r.x; y += r.y; w = w.parent;
      }
    } catch {}
    return { x, y };
  };
  const single = (el) => el && el.tagName === "SELECT" && !el.multiple && !(el.size > 1) && !el.disabled;
  let open = null;
  const showSelect = (s) => {
    open = s;
    const r = s.getBoundingClientRect(), o = offset();
    const options = [...s.options].map((op) => ({ label: op.label || op.text, disabled: op.disabled || Boolean(op.parentElement && op.parentElement.tagName === "OPTGROUP" && op.parentElement.disabled) }));
    emit({ kind: "select", rect: { x: r.x + o.x, y: r.y + o.y, width: r.width, height: r.height }, options, selected: s.selectedIndex });
  };
  addEventListener("contextmenu", (e) => {
    if (!state.on) return;
    e.preventDefault();
    const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    const o = offset();
    emit({ kind: "contextmenu", x: e.clientX + o.x, y: e.clientY + o.y, link: a ? a.href : null, selection: String(getSelection()) });
  }, true);
  addEventListener("mousedown", (e) => {
    if (!state.on || e.button !== 0) return;
    const s = e.target && e.target.closest ? e.target.closest("select") : null;
    if (!single(s)) return;
    e.preventDefault();
    s.focus();
    showSelect(s);
  }, true);
  addEventListener("keydown", (e) => {
    if (!state.on || !single(e.target)) return;
    if (![" ", "ArrowUp", "ArrowDown", "Enter"].includes(e.key) || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    showSelect(e.target);
  }, true);
  addEventListener("click", (e) => {
    if (!state.on || !state.user || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const a = e.target && e.target.closest ? e.target.closest("a[href][target]") : null;
    if (!a || ["", "_self", "_top", "_parent"].includes(a.target.toLowerCase())) return;
    e.preventDefault();
    emit({ kind: "open", url: a.href });
  });
  globalThis.__baton = {
    set(next) { Object.assign(state, next); },
    pick(index) {
      const s = open;
      open = null;
      if (!s || index < 0 || index >= s.options.length || s.options[index].disabled) return false;
      s.focus();
      if (s.selectedIndex === index) return true;
      s.selectedIndex = index;
      s.dispatchEvent(new Event("input", { bubbles: true }));
      s.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    },
  };
})();`;

/** @param {{ on: boolean, user: boolean }} state */
export const guardState = (state) => `void (globalThis.__baton && globalThis.__baton.set(${JSON.stringify(state)}))`;

/** @param {number} index */
export const pickOption = (index) => `globalThis.__baton ? globalThis.__baton.pick(${Number(index)}) : false`;

/** The CSS cursor under a point, as the page would show it. Runs in the guard's world. */
export const cursorAt = (/** @type {number} */ x, /** @type {number} */ y) => `(() => {
  const e = document.elementFromPoint(${Number(x)}, ${Number(y)});
  if (!e) return "default";
  const c = getComputedStyle(e).cursor;
  if (c && c !== "auto") return c;
  if (e.isContentEditable || e.tagName === "TEXTAREA" || (e.tagName === "INPUT" && /^(text|password|email|search|url|tel|number|)$/.test(e.type))) return "text";
  return e.closest("a[href]") ? "pointer" : "default";
})()`;

/** The focused editable element's box, for the IME's candidate window. Runs in the guard's world. */
export const CARET = `(() => {
  const e = document.activeElement;
  if (!e || e === document.body || !(e.isContentEditable || e.tagName === "TEXTAREA" || e.tagName === "INPUT")) return null;
  const r = e.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
})()`;

/**
 * A guard report, parsed: it comes from a page, so a malformed one is dropped.
 * @param {string} payload @returns {GuardEvent | null}
 */
export function parseGuardEvent(payload) {
  let e;
  try {
    e = JSON.parse(payload);
  } catch {
    return null;
  }
  const num = (/** @type {unknown} */ v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  if (e?.kind === "contextmenu")
    return { kind: "contextmenu", x: num(e.x), y: num(e.y), link: typeof e.link === "string" ? e.link : null, selection: String(e.selection ?? "").slice(0, 100_000) };
  if (e?.kind === "select" && Array.isArray(e.options))
    return {
      kind: "select",
      rect: { x: num(e.rect?.x), y: num(e.rect?.y), width: num(e.rect?.width), height: num(e.rect?.height) },
      options: e.options.slice(0, 5000).map((/** @type {any} */ o) => ({ label: String(o?.label ?? ""), disabled: o?.disabled === true })),
      selected: Number.isInteger(e.selected) ? e.selected : -1,
    };
  if (e?.kind === "open" && typeof e.url === "string" && /^https?:/i.test(e.url)) return { kind: "open", url: e.url };
  return null;
}
