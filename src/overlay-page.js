// @ts-check
// overlay-listener.js puts OVERLAY_SOURCE into an isolated world of each page, so the page's own scripts cannot see it, call its binding or press its
// buttons, and its CSP does not apply to it. A `baton run` talks to it through attributes on its host
// element, which every world shares (OVERLAY_ATTR).

export const OVERLAY_WORLD = "baton-overlay";
export const OVERLAY_BINDING = "__batonOverlaySend";
export const OVERLAY_TAG = "baton-overlay";

/**
 * Host attributes a run sets from the page's main world. `acting`: the agent is sending input, so the
 * buttons let it through. `shot`: hidden for a screenshot. `point`: "x y" of the agent's pointer action,
 * drawn only with the cursor setting on. `step`: the OverlayStep markStep() names. `run`: a run is using
 * the page. All but `run` and a "next" step clear themselves after OVERLAY_ATTR_MAX_MS, in case the run
 * that set them died first; the listener's view clears `run`.
 */
export const OVERLAY_ATTR = /** @type {const} */ ({ acting: "data-acting", shot: "data-shot", point: "data-point", run: "data-run", step: "data-step" });
export const OVERLAY_ATTR_MAX_MS = 8_000;
/** Dispatched on the step's element, so the overlay's world gets the element itself: worlds share the DOM, not objects. */
export const OVERLAY_STEP_EVENT = "baton-overlay-step";

/** @typedef {{ kind: "doing" | "next", text: string, n: number | null }} OverlayStep */

/**
 * What the bar shows, from overlay.js. `next` is the step a run was about to take when the user took
 * over, `reason` what a requestHelp() asked; `step` numbers it in the space's timeline.
 * @typedef {{ mode: "agent", cursor: boolean, running: boolean }
 *   | { mode: "user", cursor: boolean, next: { text: string, step: number | null } | null, reason: string | null }
 *   | { mode: "stopped", cursor: boolean, closes: boolean }} OverlayView
 */
/** @typedef {{ type: "ready" } | { type: "action", action: "takeover" | "release" | "stop" }} OverlayMessage */

/**
 * Runs in the page's main world through Playwright, so it only touches the host element.
 * @param {[string, string | null]} arg
 */
export function setOverlayAttr([name, value]) {
  for (const el of document.getElementsByTagName("baton-overlay")) {
    if (value === null) el.removeAttribute(name);
    else el.setAttribute(name, value);
  }
}

/**
 * Returns false in a frame's document, which has no overlay: the top page's tag is then stale. A list
 * marks its one element, or none. With `fill`, the step's text becomes that verb on the element's own
 * name and role, read here because its selector named neither.
 * @param {Element | Element[]} target @param {{ tag: string, attr: string, event: string, step: string, fill?: string }} arg @returns {boolean}
 */
export function markStep(target, { tag, attr, event, step, fill }) {
  const hosts = document.getElementsByTagName(tag);
  const el = Array.isArray(target) ? (target.length === 1 ? target[0] : null) : target;
  if (hosts.length === 0 || !el) return window === window.top;
  let shown = step;
  if (fill) {
    const input = el instanceof HTMLInputElement ? el.type : "";
    const pressable = ["button", "submit", "reset"].includes(input);
    const roles = /** @type {Record<string, string>} */ ({ A: "link", BUTTON: "button", SELECT: "menu", TEXTAREA: "field", IMG: "image", SUMMARY: "button", H1: "heading", H2: "heading", H3: "heading", H4: "heading", H5: "heading", H6: "heading" });
    const role =
      { button: "button", link: "link", heading: "heading", tab: "tab", checkbox: "checkbox", radio: "radio", textbox: "field", searchbox: "search field", combobox: "menu", menuitem: "menu item", option: "option", switch: "switch", img: "image" }[el.getAttribute("role") ?? ""] ??
      (input ? (pressable ? "button" : input === "checkbox" || input === "radio" ? input : "field") : (roles[el.tagName] ?? ""));
    const labelled = el.getAttribute("aria-labelledby")?.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    const own = el instanceof HTMLElement ? el.innerText : el.textContent;
    const labels = "labels" in el && el.labels instanceof NodeList ? el.labels[0]?.textContent : undefined;
    const raw = el.getAttribute("aria-label") || labelled || labels || el.getAttribute("alt") || el.getAttribute("title") || el.getAttribute("placeholder") || (pressable && el instanceof HTMLInputElement ? el.value : "") || own || "";
    const name = raw.replace(/\s+/g, " ").trim();
    const what = name ? `“${name.length > 40 ? `${name.slice(0, 39)}…` : name}”${role ? ` ${role}` : ""}` : role;
    shown = JSON.stringify({ ...JSON.parse(step), text: what ? `${fill} ${what}` : fill });
  }
  for (const h of hosts) h.setAttribute(attr, shown);
  el.dispatchEvent(new Event(event, { composed: true }));
  return true;
}

/**
 * Serialized with toString(), so it uses nothing from this module's scope.
 * @param {{ binding: string, tag: string, attrs: typeof OVERLAY_ATTR, attrMaxMs: number, stepEvent: string }} config
 */
function overlayMain(config) {
  if (window !== window.top) return;
  /** @type {any} */
  const g = globalThis;
  // Already here (a listener that restarted runs this again): it only needs to say so to the new one.
  if (g.__batonOverlayHello) return g.__batonOverlayHello();
  if (typeof g[config.binding] === "function") start(g[config.binding]);

  /** @param {(payload: string) => void} send */
  function start(send) {
    // The page's own clock, which every world of the document shares, so a later overlay counts higher;
    // Chrome coarsens it, so a random second part settles a tie the same way on both sides.
    const generation = `${performance.timeOrigin + performance.now()} ${Math.random()}`;
    /** @param {string | undefined} other */
    const newer = (other) => {
      const [t, r] = (other ?? "").split(" ").map(Number);
      const [mt, mr] = generation.split(" ").map(Number);
      return t > mt || (t === mt && r > mr);
    };
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const STYLES = `
  :host { all: initial; }
  .root { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; contain: layout style;
    font: 500 12px/1 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif; -webkit-font-smoothing: antialiased;
    --fore: #f5f3f0; --mut: #a6a096; --faint: #938d83; --line: #3a3731; --live: #f0b45c; --danger: #ff9096; --ink: #0d0c0a;
    --glass: rgb(20 18 22 / 0.92); --ease: cubic-bezier(0.32, 0.72, 0, 1); --mark: 240 180 92; --mark-deep: 240 180 92;
    --pearl: linear-gradient(90deg, #bcc0ca -1.05%, #feeae1 41.74%, #c0cef2 102.46%);
    --pearl-hover: linear-gradient(90deg, #cbcfd8 -1.05%, #fff4ee 41.74%, #cfdaf7 102.46%);
    --aura: conic-gradient(#f0b45c, #fff1d9, #b8b2a8, #f0b45c); }
  .root:has(> .halo[data-tone="light"]) { --mark: 224 145 42; --mark-deep: 201 120 26; }
  :host([data-shot]) .root { visibility: hidden; }
  * { box-sizing: border-box; margin: 0; }

  .halo { position: fixed; inset: 0; contain: strict; overflow: hidden; }
  .vol, .lit, .hair { position: absolute; inset: 0; opacity: 0; }
  .vol { transition: opacity 0.5s var(--ease); animation: halo-turn 7s steps(140) infinite paused; }
  .root[data-mode="agent"] .vol { opacity: 1; animation-play-state: running; }
  .sweep { position: absolute; inset: 0;
    background: conic-gradient(from var(--baton-halo-a),
      transparent 0deg, rgb(240 180 92 / 0) 18deg, rgb(240 180 92 / 0.9) 64deg, #fff1d9 78deg, rgb(240 180 92 / 0.55) 96deg, transparent 150deg,
      transparent 196deg, rgb(228 230 233 / 0.55) 244deg, transparent 292deg, transparent 360deg); }
  .halo[data-tone="light"] .sweep { background: conic-gradient(from var(--baton-halo-a),
      transparent 0deg, rgb(224 145 42 / 0) 18deg, rgb(224 145 42 / 0.95) 64deg, #c9781a 78deg, rgb(224 145 42 / 0.6) 96deg, transparent 150deg,
      transparent 196deg, rgb(110 113 120 / 0.55) 244deg, transparent 292deg, transparent 360deg); }
  .rim { padding: 2px; mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0); }
  .glow { opacity: 0.5;
    mask: linear-gradient(to right, #000, transparent 34px, transparent calc(100% - 34px), #000),
          linear-gradient(to bottom, #000, transparent 34px, transparent calc(100% - 34px), #000); }
  .lit { padding: 1.5px; transition: opacity 0.5s var(--ease);
    background: linear-gradient(140deg, rgb(240 180 92 / 0.95), rgb(255 241 217 / 0.7) 30%, rgb(228 230 233 / 0.35) 55%, rgb(240 180 92 / 0.8));
    mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0); }
  .halo[data-tone="light"] .lit { background: linear-gradient(140deg, rgb(214 128 24 / 0.95), rgb(224 145 42 / 0.6) 30%, rgb(120 122 128 / 0.4) 55%, rgb(214 128 24 / 0.8)); }
  .root[data-mode="agent"] .lit { opacity: 1; }
  .hair { transition: opacity 0.35s var(--ease);
    box-shadow: inset 0 0 0 2px rgb(248 249 250 / 0.95), inset 0 0 0 3px rgb(13 12 10 / 0.3), inset 0 0 28px -6px rgb(228 230 233 / 0.75); }
  .halo[data-tone="light"] .hair { box-shadow: inset 0 0 0 1.5px rgb(13 12 10 / 0.75), inset 0 0 0 4px rgb(255 255 255 / 0.95); }
  .root[data-mode="user"] .hair { opacity: 1; }
  @keyframes halo-turn { to { --baton-halo-a: 360deg; } }
  .halo canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .halo.gl .vol, .halo.gl .lit { display: none; }
  @starting-style { .root[data-mode="agent"] .vol, .root[data-mode="agent"] .lit { opacity: 0; } }

  .dock { position: fixed; z-index: 1; left: 50%; bottom: 10px; translate: -50% 0; display: flex; flex-direction: column-reverse; align-items: center; gap: 6px;
    opacity: 0; transition: opacity 0.26s var(--ease); }
  .root[data-mode] .dock { opacity: 1; }
  .root[data-mode] .dock.aside { opacity: 0; }
  .root[data-mode] .dock.entering { opacity: 0; transition: none; }
  .dock.entering .bar, .dock.entering .status, .dock.entering .tools { transition: none; }

  .bar { position: relative; height: 44px; display: flex; align-items: center; padding: 0 6px 0 11px; border-radius: 999px; white-space: nowrap; overflow: hidden;
    transition: width 0.28s var(--ease); -webkit-backdrop-filter: blur(16px) saturate(140%); backdrop-filter: blur(16px) saturate(140%);
    background: var(--glass); color: var(--mut); box-shadow: 0 18px 40px -16px rgb(0 0 0 / 0.7), 0 0 0 1px rgb(255 255 255 / 0.08), inset 0 1px 1px rgb(255 255 255 / 0.08); }
  .status { display: inline-flex; align-items: center; gap: 8px; color: var(--fore); padding-right: 9px; }
  .orb { width: 22px; height: 22px; border-radius: 50%; padding: 2px; background: var(--aura); flex: none; }
  .orb i { display: block; width: 100%; height: 100%; border-radius: 50%; background: rgb(20 18 22); }
  .mark { display: contents; }
  .glyph { width: 22px; height: 22px; display: inline-flex; align-items: center; justify-content: center; flex: none; color: #e4e6e9; }
  .root[data-mode="stopped"] .glyph { color: var(--danger); }
  .tools { display: inline-flex; align-items: center; gap: 4px; }
  .status, .tools { transition: opacity 0.16s var(--ease) 0.08s; }
  .bar.swap > .status, .bar.swap > .tools { opacity: 0; transition: none; }
  .ghost { position: absolute; inset: 0 auto 0 0; display: flex; align-items: center; padding: 0 6px 0 11px; pointer-events: none; transition: opacity 0.12s var(--ease); }
  .ghost.gone { opacity: 0; }
  .ghost .b { height: 30px; padding: 0 13px; border-radius: 999px; display: inline-flex; align-items: center; }
  .sep { width: 1px; height: 20px; background: var(--line); margin: 0 5px 0 0; flex: none; }
  .note { color: var(--faint); font-weight: 400; padding: 0 10px 0 2px; }
  button { all: unset; pointer-events: none; cursor: pointer; height: 30px; padding: 0 13px; border-radius: 999px; display: inline-flex; align-items: center;
    font: inherit; white-space: nowrap; transition: background-color 0.11s, color 0.11s, transform 0.11s; }
  button:active { transform: scale(0.97); }
  .bar.armed button { pointer-events: auto; }
  :host([data-acting]) .bar.armed button { pointer-events: none; }
  .cta { color: var(--ink); background: var(--pearl); font-weight: 600; box-shadow: 0 1px 1px rgb(0 0 0 / 0.5), inset 0 1px 0 rgb(255 255 255 / 0.6); }
  .cta:hover { background: var(--pearl-hover); }
  .stop { color: var(--mut); }
  .stop:hover { color: var(--danger); background: rgb(232 99 107 / 0.14); }

  .panel { -webkit-backdrop-filter: blur(16px) saturate(140%); backdrop-filter: blur(16px) saturate(140%); width: 0; min-width: 100%; max-width: calc(100vw - 16px); padding: 12px 14px; border-radius: 14px; display: flex; flex-direction: column; gap: 9px;
    background: var(--glass); color: var(--mut); box-shadow: 0 18px 40px -16px rgb(0 0 0 / 0.7), 0 0 0 1px rgb(255 255 255 / 0.08), inset 0 1px 1px rgb(255 255 255 / 0.08);
    transition: opacity 0.2s var(--ease), transform 0.2s var(--ease); }
  .panel[hidden] { display: none; }
  .panel.dodge { opacity: 0; transform: translateY(6px); }
  .k { color: var(--faint); font-weight: 400; font-size: 11px; letter-spacing: 0.02em; }
  .step { display: flex; align-items: baseline; gap: 10px; padding: 9px 10px; border-radius: 10px; background: rgb(0 0 0 / 0.32); color: var(--fore); line-height: 1.4; }
  .n { color: var(--live); font: 500 11px ui-monospace, Menlo, monospace; flex: none; }
  .n:empty { display: none; }
  .t { overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }
  .foot { color: var(--faint); font-weight: 400; font-size: 11px; }

  .cursor { position: fixed; z-index: 2; left: 0; top: 0; opacity: 0; translate: var(--cx, 50vw) var(--cy, 100vh);
    transition: translate 0.28s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.3s; filter: drop-shadow(0 2px 3px rgb(0 0 0 / 0.35)); }
  .cursor.on { opacity: 1; }
  .cursor path { fill: rgb(var(--mark)); }
  .cursor, .ring { display: none; }
  .root.pointing .cursor, .root.pointing .ring { display: block; }
  .ring { position: fixed; z-index: 2; left: 0; top: 0; width: 34px; height: 34px; margin: -17px 0 0 -17px; border-radius: 50%; opacity: 0;
    border: 2.5px solid rgb(var(--mark-deep)); background: rgb(var(--mark) / 0.16); box-shadow: 0 0 14px rgb(var(--mark) / 0.55); translate: var(--cx, 0) var(--cy, 0); }
  .ring.go { animation: ripple 0.45s cubic-bezier(0.2, 0.8, 0.2, 1); }
  @keyframes ripple { from { opacity: 0.95; scale: 0.4; } to { opacity: 0; scale: 1.7; } }

  .outline, .tag { position: fixed; left: 0; top: 0; opacity: 0; will-change: transform;
    transition: opacity 0.2s var(--ease), transform 0.34s var(--ease), width 0.34s var(--ease), height 0.34s var(--ease); }
  .root.stepping .outline, .root.stepping .tag { opacity: 1; }
  .root.stepping.tucked .outline { opacity: 0; }
  .root.running .outline, .root.running .tag, .root.snap .outline, .root.snap .tag { transition: none; }
  .outline { border: 1.5px dashed rgb(var(--mark-deep) / 0.95); border-radius: 8px; box-shadow: 0 0 0 3px rgb(var(--mark) / 0.12), 0 0 18px rgb(var(--mark) / 0.18); }
  .tag { -webkit-backdrop-filter: blur(16px) saturate(140%); backdrop-filter: blur(16px) saturate(140%); height: 28px; display: flex; align-items: center; gap: 7px; padding: 0 11px 0 8px; border-radius: 999px; white-space: nowrap;
    background: var(--glass); color: var(--fore); box-shadow: 0 10px 26px -12px rgb(0 0 0 / 0.7), 0 0 0 1px rgb(255 255 255 / 0.1), inset 0 1px 1px rgb(255 255 255 / 0.08); }
  .tag .orb { width: 14px; height: 14px; padding: 1.5px; }
  .tag .you { display: inline-flex; color: #e4e6e9; flex: none; }
  .tag .when { color: var(--faint); font-weight: 400; }
  .tag .tt { overflow: hidden; text-overflow: ellipsis; max-width: min(340px, calc(100vw - 150px)); }
  .root[data-mode="user"] .tag .tt { max-width: min(300px, calc(100vw - 240px)); }

  @media (prefers-reduced-motion: reduce) {
    .vol { animation: none; }
    .vol, .lit, .hair, .dock, .bar, .status, .tools, .panel, .cursor, .outline, .tag, button { transition: none; }
    .ring.go { animation: none; opacity: 0.9; }
  }`;

    /** @param {string} tag @param {string} [cls] @param {(Node | string)[]} [kids] */
    const el = (tag, cls, kids = []) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      e.append(...kids);
      return e;
    };
    const SVG = "http://www.w3.org/2000/svg";
    /** @param {string} viewBox @param {[string, Record<string, string>][]} parts @param {number} w @param {number} h */
    const svg = (viewBox, parts, w, h) => {
      const s = document.createElementNS(SVG, "svg");
      s.setAttribute("viewBox", viewBox);
      s.setAttribute("width", String(w));
      s.setAttribute("height", String(h));
      for (const [tag, attrs] of parts) {
        const p = document.createElementNS(SVG, tag);
        for (const [k, v] of Object.entries(attrs)) p.setAttribute(k, v);
        s.append(p);
      }
      return s;
    };
    const youGlyph = () =>
      svg("0 0 14 14", [["circle", { cx: "7", cy: "4", r: "3", fill: "currentColor" }], ["path", { d: "M1.2 13.5c.4-3.4 2.7-5.2 5.8-5.2s5.4 1.8 5.8 5.2z", fill: "currentColor" }]], 14, 14);
    const stoppedGlyph = () =>
      svg("0 0 14 14", [["circle", { cx: "7", cy: "7", r: "6", fill: "none", stroke: "currentColor", "stroke-width": "1.4" }], ["rect", { x: "4.6", y: "4.6", width: "4.8", height: "4.8", rx: "1", fill: "currentColor" }]], 14, 14);

    const host = document.createElement(config.tag);
    host.dataset.generation = generation;
    const shadow = host.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    shadow.adoptedStyleSheets = [sheet];

    // @property is ignored inside a shadow root, so the sweep's angle is registered on the document.
    try {
      CSS.registerProperty({ name: "--baton-halo-a", syntax: "<angle>", inherits: true, initialValue: "0deg" });
    } catch {}
    const root = el("div", "root");
    const halo = el("div", "halo gl", [el("div", "vol", [el("div", "sweep glow"), el("div", "sweep rim")]), el("div", "lit"), el("div", "hair")]);
    const probe = /** @type {CanvasRenderingContext2D} */ (Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true }));
    const readTone = () => {
      for (const e of [document.body, document.documentElement]) {
        if (!e) continue;
        probe.clearRect(0, 0, 1, 1);
        probe.fillStyle = getComputedStyle(e).backgroundColor;
        probe.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
        if (a < 128) continue;
        return 0.2126 * r + 0.7152 * g + 0.0722 * b > 140 ? "light" : "dark";
      }
      return "light";
    };
    const syncTone = () => {
      const tone = readTone();
      if (halo.dataset.tone !== tone) halo.dataset.tone = tone;
    };
    const mark = el("span", "mark");
    const label = el("span");
    const status = el("span", "status", [mark, label]);
    const primary = el("button", "cta");
    const stop = el("button", "stop", ["Stop"]);
    const tools = el("span", "tools", [el("span", "sep"), primary, stop]);
    const note = el("span", "note");
    const bar = el("div", "bar", [status, tools]);
    const k = el("div", "k");
    const n = el("span", "n");
    const t = el("span", "t");
    const panel = el("div", "panel", [k, el("div", "step", [n, t]), el("div", "foot", ["It picks up from the page as you leave it"])]);
    panel.hidden = true;
    const dock = el("div", "dock entering", [bar, panel]);
    const cursor = el("div", "cursor", [
      svg("0 0 18 20", [["path", { d: "M1.5 1.5 16 9.2l-6.4 1.6-3.1 6.4z", stroke: "#2A1A05", "stroke-width": "1.3", "stroke-linejoin": "round" }]], 18, 20),
    ]);
    const ring = el("div", "ring");
    root.append(halo, dock);
    shadow.append(root);
    for (const b of [primary, stop]) {
      b.tabIndex = -1;
      // Keeps the page's focus and selection where the user or the agent left them.
      b.addEventListener("mousedown", (e) => e.preventDefault());
    }

    /** @type {OverlayView | null} */
    let view = null;
    let primaryAction = /** @type {"takeover" | "release"} */ ("takeover");
    // Take over turns into Return to agent under the pointer: the second click of a double click, or a
    // press just after the change, must not hand the page straight back.
    let primaryChangedAt = 0;
    const acting = () => host.hasAttribute(config.attrs.acting);
    /** @param {MouseEvent} e */
    const pressed = (e) => e.isTrusted && e.detail <= 1 && armed && !acting() && view !== null && view.mode !== "stopped" && Date.now() - primaryChangedAt > 400;
    primary.addEventListener("click", (e) => {
      if (!pressed(e) || !view) return;
      send(JSON.stringify({ type: "action", action: primaryAction }));
      if (primaryAction === "release") disarm();
      // Shown at once; the listener sends the full view (with the next step) a moment later.
      render(primaryAction === "takeover" ? { mode: "user", cursor: view.cursor, next: null, reason: null } : { mode: "agent", cursor: view.cursor, running: host.hasAttribute(config.attrs.run) });
    });
    stop.addEventListener("click", (e) => {
      if (!pressed(e)) return;
      send(JSON.stringify({ type: "action", action: "stop" }));
      render({ mode: "stopped", cursor: false, closes: view?.mode === "stopped" ? view.closes : true });
    });

    // A framework that rewrites <html>'s children removes the host; this puts it back.
    const reattachHost = new MutationObserver(() => {
      for (const other of document.getElementsByTagName(config.tag)) {
        if (other === host) continue;
        if (newer(/** @type {HTMLElement} */ (other).dataset.generation)) return teardown();
        other.remove();
      }
      if (view && !host.isConnected) attach();
    });
    const attach = () => {
      const html = document.documentElement;
      if (!html) return;
      html.append(host);
      reattachHost.observe(html, { childList: true });
    };
    const waitForHtml = new MutationObserver(() => {
      if (!document.documentElement) return;
      waitForHtml.disconnect();
      if (view) render(view);
    });

    let placedAt = 0;
    const place = () => {
      placedAt = Date.now();
      if (!view || !host.isConnected) return;
      syncTone();
      syncStep();
      if (syncCard()) placeTag();
      aimRim();
    };
    let placeTimer = 0;
    const placeSoon = (/** @type {number} */ ms) => {
      if (placeTimer) return;
      placeTimer = window.setTimeout(() => ((placeTimer = 0), place(), checkFocus()), Math.max(0, ms - (Date.now() - placedAt)));
    };
    const changes = new MutationObserver(() => placeSoon(1000));
    let watching = false;
    addEventListener("resize", () => (placeSoon(150), follow()), { passive: true });
    addEventListener("scroll", () => (placeSoon(300), follow()), { passive: true, capture: true });

    // The buttons take input only once a pointer has come to the bar as a person's does: several moves
    // and a short rest. Playwright's click is one move and a press at once, so the agent's clicks reach
    // the page under the bar without the run switching anything per action.
    /** @param {DOMRect} r @param {number} pad @param {number} x @param {number} y */
    const near = (r, pad, x, y) => x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
    // The next-step card steps aside for the pointer, and for a focused field it would cover.
    let pointerNearPanel = false;
    let focusUnderPanel = false;
    let focusUnderBar = false;
    const dodge = () => panel.classList.toggle("dodge", pointerNearPanel || focusUnderPanel);
    const checkFocus = () => {
      // The field itself: inside open shadow roots, not their host. A focused iframe or anything taller
      // than half the window (a page-wide web component, an editor) is where the person works, not a field
      // the card could step aside for.
      let f = document.activeElement;
      while (f?.shadowRoot?.activeElement) f = f.shadowRoot.activeElement;
      const field = !f || f === document.body || f === host || f.tagName === "IFRAME" || f.getBoundingClientRect().height > innerHeight / 2 ? null : f.getBoundingClientRect();
      const under = (/** @type {DOMRect} */ b) => field !== null && field.left < b.right + 8 && field.right > b.left - 8 && field.top < b.bottom + 8 && field.bottom > b.top - 8;
      focusUnderPanel = !panel.hidden && under(panel.getBoundingClientRect());
      focusUnderBar = under(bar.getBoundingClientRect());
      dodge();
      syncAside();
    };
    addEventListener("focusin", checkFocus, { passive: true, capture: true });
    addEventListener("focusout", () => queueMicrotask(checkFocus), { passive: true, capture: true });
    const ARM_MOVES = 3;
    const ARM_MS = 120;
    let armed = false;
    let moves = 0;
    let firstMove = 0;
    let armLate = 0;
    let disarmLate = 0;
    /** @param {boolean} on */
    const arm = (on) => {
      armed = on;
      bar.classList.toggle("armed", on);
      syncAside();
    };
    const disarm = () => {
      moves = 0;
      clearTimeout(armLate);
      clearTimeout(disarmLate);
      armLate = disarmLate = 0;
      arm(false);
    };
    const tryArm = () => {
      clearTimeout(armLate);
      armLate = 0;
      const waited = Date.now() - firstMove;
      if (moves < ARM_MOVES) return;
      if (waited >= ARM_MS) arm(true);
      else armLate = window.setTimeout(tryArm, ARM_MS - waited);
    };
    addEventListener(
      "pointermove",
      (e) => {
        if (!view || !e.isTrusted || acting()) return;
        const { clientX: x, clientY: y } = e;
        if (near(bar.getBoundingClientRect(), 12, x, y)) {
          clearTimeout(disarmLate);
          disarmLate = 0;
          if (!armed) {
            if (moves++ === 0) firstMove = Date.now();
            tryArm();
          }
        } else {
          moves = 0;
          clearTimeout(armLate);
          armLate = 0;
          if (armed && !disarmLate) disarmLate = window.setTimeout(() => ((disarmLate = 0), arm(false)), 450);
        }
        if (!panel.hidden) {
          pointerNearPanel = near(panel.getBoundingClientRect(), 28, x, y) && !near(bar.getBoundingClientRect(), 0, x, y);
          dodge();
        }
      },
      { passive: true },
    );
    // A press that came before the bar was armed is the agent's (move, then press at once): its moves
    // never add up to a person's approach.
    addEventListener(
      "pointerdown",
      () => {
        if (armed) return;
        moves = 0;
        clearTimeout(armLate);
        armLate = 0;
      },
      { passive: true, capture: true },
    );

    let hideCursor = 0;
    let rippleLate = 0;
    let at = "";
    // The ring goes off when the pointer lands, not on a clock that the glide may not match.
    const ripple = () => {
      clearTimeout(rippleLate);
      rippleLate = 0;
      ring.classList.remove("go");
      ring.offsetWidth;
      ring.classList.add("go");
      if (reduced.matches) window.setTimeout(() => ring.classList.remove("go"), 400);
    };
    cursor.addEventListener("transitionend", (e) => {
      if (e.propertyName === "translate" && rippleLate) ripple();
    });
    /** @param {string} value */
    const pointAt = (value) => {
      if (!view?.cursor) return;
      const [x, y] = value.split(" ").map(Number);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const moves = !reduced.matches && at !== `${x} ${y}`;
      at = `${x} ${y}`;
      // Made on first use, so with the setting off they are not in the page at all.
      if (!cursor.isConnected) root.append(cursor, ring);
      if (!root.classList.contains("pointing")) {
        root.classList.add("pointing");
        // Drawn from where it last stood, so the glide starts there.
        cursor.offsetWidth;
      }
      root.style.setProperty("--cx", `${x}px`);
      root.style.setProperty("--cy", `${y}px`);
      cursor.classList.add("on");
      ring.classList.remove("go");
      if (moves) {
        clearTimeout(rippleLate);
        rippleLate = window.setTimeout(ripple, 450);
      } else ripple();
      clearTimeout(hideCursor);
      hideCursor = window.setTimeout(hidePointer, 2500);
    };
    const hidePointer = () => {
      cursor.classList.remove("on");
      hideCursor = window.setTimeout(() => root.classList.remove("pointing"), 350);
    };

    const outline = el("div", "outline");
    const tagMark = el("span", "mark");
    const tagWhen = el("span", "when", ["When you return"]);
    const tagText = el("span", "tt");
    const tagN = el("span", "n tn");
    const tag = el("div", "tag", [tagMark, tagWhen, tagText, tagN]);
    /** @type {Element | null} */
    let stepEl = null;
    let stepShown = false;
    let tagVisible = false;
    let shownKey = "";
    /** @type {{ k: string, text: string, step: number | null } | null} */
    let cardInfo = null;
    /** @returns {OverlayStep | null} */
    const readStep = () => {
      try {
        const s = JSON.parse(host.getAttribute(config.attrs.step) ?? "null");
        return (s?.kind === "doing" || s?.kind === "next") && typeof s.text === "string" && (s.n === null || Number.isInteger(s.n)) ? s : null;
      } catch {
        return null;
      }
    };
    const shownStep = () => {
      const s = readStep();
      if (!s || !view || !stepEl?.isConnected) return null;
      if (view.mode === "agent") return s.kind === "doing" ? s : null;
      if (view.mode === "user") return s.kind === "next" && view.next !== null && view.reason === null ? s : null;
      return null;
    };
    const PAD = 4;
    const GAP = 6;
    const TAG_H = 28;
    const MARGIN = 8;
    const CLICK_CLEAR = 12;
    /** @param {{ left: number, top: number, right: number, bottom: number }} a @param {{ left: number, top: number, right: number, bottom: number }} b */
    const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    let stepUnderDock = false;
    const syncAside = () => dock.classList.toggle("aside", !armed && (view?.mode === "agent" ? stepUnderDock : view?.mode === "user" && focusUnderBar));
    const placeTag = () => {
      if (!stepShown || !stepEl) return;
      const r = stepEl.getBoundingClientRect();
      tagVisible = stepEl.isConnected && (r.width > 0 || r.height > 0) && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
      root.classList.toggle("stepping", tagVisible);
      stepUnderDock = tagVisible && overlaps(r, dock.getBoundingClientRect());
      root.classList.toggle("tucked", stepUnderDock && view?.mode === "user");
      syncAside();
      if (!tagVisible) return;
      outline.style.width = `${Math.round(r.width + PAD * 2)}px`;
      outline.style.height = `${Math.round(r.height + PAD * 2)}px`;
      outline.style.transform = `translate(${Math.round(r.left - PAD)}px, ${Math.round(r.top - PAD)}px)`;
      const w = tag.offsetWidth;
      const barBox = dock.getBoundingClientRect();
      const mid = r.top + r.height / 2;
      const inside = [Math.max(r.top + PAD, MARGIN), Math.min(r.bottom - PAD - TAG_H, innerHeight - MARGIN - TAG_H)].filter((y) => y + TAG_H < mid - CLICK_CLEAR || y > mid + CLICK_CLEAR);
      const ys = [r.bottom + PAD + GAP, r.top - PAD - GAP - TAG_H, ...inside];
      const xs = [Math.min(r.left - PAD, innerWidth - w - MARGIN), barBox.left - GAP - w, barBox.right + GAP].map((x) => Math.max(MARGIN, x));
      const fits = (/** @type {number} */ x, /** @type {number} */ y) => x + w <= innerWidth - MARGIN + 0.5 && y >= MARGIN && y + TAG_H <= innerHeight - MARGIN;
      const free = (/** @type {number} */ x, /** @type {number} */ y) => fits(x, y) && !overlaps({ left: x, right: x + w, top: y, bottom: y + TAG_H }, barBox);
      if (overlaps(r, barBox)) {
        ys.unshift(barBox.top - GAP - TAG_H);
        xs.unshift(Math.max(MARGIN, barBox.left + (barBox.width - w) / 2));
      }
      let at = [xs[0], ys.find((y) => fits(xs[0], y)) ?? MARGIN];
      search: for (const y of ys) for (const x of xs) if (free(x, y)) {
        at = [x, y];
        break search;
      }
      tag.style.transform = `translate(${Math.round(at[0])}px, ${Math.round(at[1])}px)`;
    };
    const syncStep = () => {
      const s = shownStep();
      stepShown = s !== null;
      if (!s) {
        tagVisible = false;
        stepUnderDock = false;
        syncAside();
        root.classList.remove("stepping");
        return;
      }
      if (!tag.isConnected) root.append(outline, tag);
      const key = `${s.kind} ${s.n} ${s.text}`;
      if (key !== shownKey) {
        shownKey = key;
        tagMark.replaceChildren(s.kind === "doing" ? el("span", "orb", [el("i")]) : el("span", "you", [youGlyph()]));
        tagWhen.hidden = s.kind === "doing";
        tagText.textContent = s.text;
        tagN.textContent = s.n === null ? "" : `#${s.n}`;
      }
      placeTag();
    };
    const syncCard = () => {
      const hide = cardInfo === null || (view?.mode === "user" && tagVisible);
      if (panel.hidden === hide) return false;
      panel.hidden = hide;
      return true;
    };
    const restep = () => {
      syncTone();
      syncStep();
      aimRim();
      if (syncCard()) {
        placeTag();
        checkFocus();
      }
    };
    addEventListener(
      config.stepEvent,
      (e) => {
        const target = e.composedPath()[0];
        if (!(target instanceof Element)) return;
        stepEl = target;
        restep();
      },
      { capture: true, passive: true },
    );
    let following = 0;
    const follow = () => {
      if (!stepEl || following) return;
      following = requestAnimationFrame(() => {
        following = 0;
        // Stuck to its element while the page scrolls: a glide would trail behind it.
        root.classList.add("snap");
        placeTag();
        requestAnimationFrame(() => root.classList.remove("snap"));
        if (syncCard()) {
          placeTag();
          checkFocus();
        }
        aimRim();
      });
    };

    const RIM_VS = `#version 300 es
void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
    const RIM_FS = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uPx;
uniform float uTime;
uniform float uActive;
uniform vec3 uFocus;
uniform float uDark;
out vec4 outColor;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return v;
}
void main() {
  vec2 R = uRes, p = gl_FragCoord.xy;
  float px = uPx;
  vec2 q = abs(p - R * 0.5) - R * 0.5 + 12.0 * px;
  float e = max(12.0 * px - length(max(q, 0.0)) - min(max(q.x, q.y), 0.0), 0.0) / mix(0.25, 1.0, uActive);
  float prox = uFocus.z * exp(-length(p - uFocus.xy) / (230.0 * px));
  if (e > 7.0 * (17.0 + 58.0 * prox) * px) { outColor = vec4(0.0); return; }
  vec2 c = (p - R * 0.5) / (R * 0.5);
  float a = atan(c.y, c.x) - uTime * 0.06;
  float n = fbm(vec2(cos(a), sin(a)) * (R.x + R.y) / (35.0 * px * 6.28318530718) + uTime * 0.05);
  float g = exp(-e / ((5.0 + 12.0 * n + 58.0 * prox) * px));
  float hair = exp(-e / (1.4 * px));
  vec3 base = mix(vec3(0.878, 0.569, 0.165), vec3(0.941, 0.706, 0.361), uDark);
  vec3 core = mix(vec3(0.788, 0.471, 0.102), vec3(1.0, 0.95, 0.84), uDark);
  float alpha = clamp((g * (0.32 + 0.5 * prox) + hair * (0.45 + 0.4 * prox)) * uActive, 0.0, 1.0);
  alpha *= step(0.006, alpha);
  outColor = vec4(mix(base, core, prox * smoothstep(0.5, 1.0, g)) * alpha, alpha);
}`;
    /** @typedef {Record<string, WebGLUniformLocation | null>} RimUniforms */
    /** @typedef {{ canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, u: RimUniforms | null, sizes: ResizeObserver, w: number, h: number }} Rim */
    /** @type {Rim | null} */
    let rim = null;
    let rimState = /** @type {"ready" | "lost" | "unsupported"} */ ("ready");
    let rimFrame = 0;
    let rimWait = 0;
    let rimLast = 0;
    const RIM_FADE_S = 0.5;
    const RIM_SETTLED_FRAME_MS = 40;
    const RIM_MAX_DPR = 1;
    const smoothstep = (/** @type {number} */ t) => t * t * (3 - 2 * t);
    const glow = { active: 0, clock: 0, dark: 0, x: 0, y: 0, vx: 0, vy: 0, swell: 0 };
    const aim = { x: 0, y: 0, swell: 0 };
    /** @param {WebGL2RenderingContext} gl */
    const linkRim = (gl) => {
      const prog = gl.createProgram();
      for (const [type, src] of /** @type {const} */ ([[gl.VERTEX_SHADER, RIM_VS], [gl.FRAGMENT_SHADER, RIM_FS]])) {
        const s = gl.createShader(type);
        if (!s) return null;
        gl.shaderSource(s, src);
        gl.compileShader(s);
        gl.attachShader(prog, s);
      }
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
      gl.useProgram(prog);
      gl.bindVertexArray(gl.createVertexArray());
      return Object.fromEntries(["uRes", "uPx", "uTime", "uActive", "uFocus", "uDark"].map((k) => [k, gl.getUniformLocation(prog, k)]));
    };
    const showCssHalo = (/** @type {boolean} */ on) => halo.classList.toggle("gl", !on);
    const openRim = () => {
      const canvas = /** @type {HTMLCanvasElement} */ (el("canvas"));
      const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power", failIfMajorPerformanceCaveat: true });
      const u = gl && !gl.isContextLost() ? linkRim(gl) : null;
      if (!gl || !u) {
        gl?.getExtension("WEBGL_lose_context")?.loseContext();
        rimState = "unsupported";
        showCssHalo(true);
        return null;
      }
      canvas.addEventListener("webglcontextlost", (e) => {
        if (rim?.canvas !== canvas) return;
        e.preventDefault();
        rimState = "lost";
        showCssHalo(true);
      });
      canvas.addEventListener("webglcontextrestored", () => {
        if (rim?.canvas !== canvas || !(rim.u = linkRim(gl))) return;
        rimState = "ready";
        glow.active = view?.mode === "agent" ? 1 : 0;
        showCssHalo(false);
        kickRim();
      });
      halo.prepend(canvas);
      const box = canvas.getBoundingClientRect();
      /** @type {Rim} */
      const made = { canvas, gl, u, w: box.width, h: box.height, sizes: new ResizeObserver(([entry]) => {
        made.w = entry.contentRect.width;
        made.h = entry.contentRect.height;
        kickRim();
      }) };
      made.sizes.observe(canvas);
      glow.dark = halo.dataset.tone === "dark" ? 1 : 0;
      return made;
    };
    const closeRim = () => {
      cancelAnimationFrame(rimFrame);
      clearTimeout(rimWait);
      rimFrame = rimWait = 0;
      glow.active = view?.mode === "agent" ? glow.active : 0;
      if (!rim) return;
      const { canvas, gl, sizes } = rim;
      rim = null;
      sizes.disconnect();
      canvas.remove();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      if (rimState === "lost") {
        rimState = "ready";
        showCssHalo(false);
      }
    };
    /** @param {Rim} r @param {RimUniforms} u */
    const drawRim = ({ canvas, gl, w: cssW, h: cssH }, u) => {
      const scale = Math.min(devicePixelRatio || 1, RIM_MAX_DPR);
      const w = Math.max(1, Math.round(cssW * scale));
      const h = Math.max(1, Math.round(cssH * scale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const px = w / Math.max(cssW, 1);
      gl.viewport(0, 0, w, h);
      gl.uniform2f(u.uRes, w, h);
      gl.uniform1f(u.uPx, px);
      gl.uniform1f(u.uTime, glow.clock);
      gl.uniform1f(u.uActive, smoothstep(glow.active));
      gl.uniform3f(u.uFocus, glow.x * px, (cssH - glow.y) * px, glow.swell);
      gl.uniform1f(u.uDark, glow.dark);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    /** @param {number} now */
    const tickRim = (now) => {
      rimFrame = 0;
      if (rimState !== "ready" || document.hidden) return;
      const want = view?.mode === "agent" ? 1 : 0;
      const dark = halo.dataset.tone === "dark" ? 1 : 0;
      const still = reduced.matches;
      const dt = rimLast && !still ? Math.min((now - rimLast) / 1000, 0.05) : 0;
      rimLast = now;
      if (still) Object.assign(glow, { active: want, dark, x: aim.x, y: aim.y, vx: 0, vy: 0, swell: aim.swell });
      else {
        const ease = (/** @type {number} */ rate) => 1 - Math.exp(-dt * rate);
        glow.active += Math.max(-dt / RIM_FADE_S, Math.min(dt / RIM_FADE_S, want - glow.active));
        glow.dark += (dark - glow.dark) * ease(6);
        if (glow.swell < 0.01 && aim.swell > 0) Object.assign(glow, { x: aim.x, y: aim.y, vx: 0, vy: 0 });
        else if (aim.swell > 0) {
          glow.vx += (64 * (aim.x - glow.x) - 16 * glow.vx) * dt;
          glow.vy += (64 * (aim.y - glow.y) - 16 * glow.vy) * dt;
          glow.x += glow.vx * dt;
          glow.y += glow.vy * dt;
        }
        glow.swell += (aim.swell - glow.swell) * ease(5);
        glow.clock += dt;
      }
      if (want === 0 && glow.active === 0) return closeRim();
      rim ??= openRim();
      if (!rim?.u) return;
      drawRim(rim, rim.u);
      if (still) return;
      const settled = glow.active === want && Math.abs(aim.swell - glow.swell) < 0.002 && Math.hypot(aim.x - glow.x, aim.y - glow.y) < 0.5 && Math.abs(dark - glow.dark) < 0.002;
      if (settled) rimWait = window.setTimeout(() => ((rimWait = 0), (rimFrame = requestAnimationFrame(tickRim))), RIM_SETTLED_FRAME_MS);
      else rimFrame = requestAnimationFrame(tickRim);
    };
    const kickRim = () => {
      if (!rim && view?.mode !== "agent") glow.active = 0;
      if (rimFrame || rimState !== "ready" || document.hidden || (!rim && view?.mode !== "agent")) return;
      if (rimWait) clearTimeout(rimWait);
      else rimLast = 0;
      rimWait = 0;
      rimFrame = requestAnimationFrame(tickRim);
    };
    const aimRim = () => {
      let at = null;
      if (stepEl && view?.mode === "agent" && shownStep()) {
        const r = stepEl.getBoundingClientRect();
        if (r.width > 0 || r.height > 0) at = [r.left + r.width / 2, r.top + r.height / 2];
      }
      if (!at) {
        const [x, y] = (host.getAttribute(config.attrs.point) ?? "").split(" ").map(Number);
        if (Number.isFinite(x) && Number.isFinite(y)) at = [x, y];
      }
      const moved = at ? aim.swell !== 1 || aim.x !== at[0] || aim.y !== at[1] : aim.swell !== 0;
      aim.swell = at ? 1 : 0;
      if (at) [aim.x, aim.y] = at;
      if (moved || !rimWait) kickRim();
    };
    reduced.addEventListener("change", kickRim);
    document.addEventListener("visibilitychange", () => (document.hidden ? closeRim() : kickRim()));

    /** @param {number} from @param {HTMLElement} ghost */
    const easeBarWidthFrom = (from, ghost) => {
      for (const old of bar.querySelectorAll(".ghost")) old.remove();
      bar.style.width = "";
      const to = bar.getBoundingClientRect().width;
      bar.classList.add("swap");
      bar.append(ghost);
      if (Math.abs(to - from) > 0.5) bar.style.width = `${from}px`;
      bar.offsetWidth;
      if (Math.abs(to - from) > 0.5) bar.style.width = `${to}px`;
      bar.classList.remove("swap");
      ghost.classList.add("gone");
      window.setTimeout(() => ghost.remove(), 200);
    };
    const snapshot = () => {
      const ghost = el("div", "ghost", [status.cloneNode(true), tools.cloneNode(true)]);
      for (const b of ghost.querySelectorAll("button")) b.replaceWith(el("span", `${b.className} b`, [b.textContent ?? ""]));
      return ghost;
    };
    bar.addEventListener("transitionend", (e) => {
      if (e.target === bar && e.propertyName === "width") bar.style.width = "";
    });

    const holdStill = () => root.classList.toggle("running", host.hasAttribute(config.attrs.run) || (view?.mode === "agent" && view.running));

    /** @type {Map<string, number>} */
    const expiry = new Map();
    new MutationObserver((records) => {
      for (const r of records) {
        const name = r.attributeName;
        if (!name) continue;
        const value = host.getAttribute(name);
        clearTimeout(expiry.get(name));
        if (name === config.attrs.run) holdStill();
        if (name === config.attrs.point) aimRim();
        if (name === config.attrs.step && value === null) {
          stepEl = null;
          restep();
        }
        if (value === null || name === config.attrs.run || (name === config.attrs.step && readStep()?.kind === "next")) continue;
        expiry.set(name, window.setTimeout(() => host.getAttribute(name) === value && host.removeAttribute(name), config.attrMaxMs));
        if (name === config.attrs.point) pointAt(value);
      }
    }).observe(host, { attributes: true, attributeFilter: Object.values(config.attrs) });

    /** @param {OverlayView | null} next */
    function render(next) {
      if (next === null) return teardown();
      // A run starting or ending changes only `running`: rebuilding the bar then could swallow a press on it.
      if (view?.mode === "agent" && next.mode === "agent" && view.cursor === next.cursor && host.isConnected) {
        view = next;
        if (!next.running) host.removeAttribute(config.attrs.run);
        return holdStill();
      }
      const from = host.isConnected && view !== null && view.mode !== next.mode && !reduced.matches ? bar.getBoundingClientRect().width : 0;
      const ghost = from ? snapshot() : null;
      const action = primaryAction;
      view = next;
      root.dataset.mode = next.mode;
      if (next.mode === "agent" && !next.running) host.removeAttribute(config.attrs.run);
      if (next.mode !== "user" && readStep()?.kind === "next") host.removeAttribute(config.attrs.step);
      cardInfo = null;
      holdStill();
      if (next.mode === "agent") {
        mark.replaceChildren(el("span", "orb", [el("i")]));
        label.textContent = "Agent driving";
        primary.textContent = "Take over";
        primaryAction = "takeover";
        tools.replaceChildren(el("span", "sep"), primary, stop);
      } else if (next.mode === "user") {
        mark.replaceChildren(el("span", "glyph", [youGlyph()]));
        label.textContent = "You're driving";
        primary.textContent = "Return to agent";
        primaryAction = "release";
        tools.replaceChildren(el("span", "sep"), primary, stop);
        cardInfo = next.reason ? { k: "The agent asked you", text: next.reason, step: null } : next.next ? { k: "Next step when you return the page", text: next.next.text, step: next.next.step } : null;
        if (cardInfo) {
          k.textContent = cardInfo.k;
          n.textContent = cardInfo.step === null ? "" : `#${cardInfo.step}`;
          t.textContent = cardInfo.text;
        }
      } else {
        mark.replaceChildren(el("span", "glyph", [stoppedGlyph()]));
        label.textContent = "Stopped";
        note.textContent = next.closes ? "Closing this window…" : "This tab is yours again";
        tools.replaceChildren(el("span", "sep"), note);
        clearTimeout(hideCursor);
        hidePointer();
        window.setTimeout(() => view?.mode === "stopped" && teardown(), 1600);
      }
      if (primaryAction !== action) primaryChangedAt = Date.now();
      if (!document.documentElement) {
        waitForHtml.observe(document, { childList: true });
        return;
      }
      if (!host.isConnected) attach();
      if (ghost) easeBarWidthFrom(from, ghost);
      place();
      checkFocus();
      if (!watching) {
        changes.observe(document.documentElement, { childList: true, subtree: true });
        watching = true;
      }
      if (dock.classList.contains("entering")) requestAnimationFrame(() => requestAnimationFrame(() => dock.classList.remove("entering")));
    }
    function teardown() {
      view = null;
      closeRim();
      reattachHost.disconnect();
      changes.disconnect();
      watching = false;
      waitForHtml.disconnect();
      host.remove();
      if (g.__batonOverlay === render) delete g.__batonOverlay;
      delete g.__batonOverlayHello;
    }

    g.__batonOverlay = render;
    g.__batonOverlayHello = () => send(JSON.stringify({ type: "ready" }));
    g.__batonOverlayHello();
  }
}

export const OVERLAY_SOURCE = `(${overlayMain})(${JSON.stringify({ binding: OVERLAY_BINDING, tag: OVERLAY_TAG, attrs: OVERLAY_ATTR, attrMaxMs: OVERLAY_ATTR_MAX_MS, stepEvent: OVERLAY_STEP_EVENT })});`;
