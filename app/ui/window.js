import { cli, h, icon, liveEndpoint, meter, shell } from "./lib/cli.js";
import { composeMessage, mouseMessage, routeKey, shortcutCombo, SHORTCUTS, textMessage, usesPage } from "./lib/live-input.js";
import { agentCursor, FADE_MS, focusesInput, forwardsInput, IDLE, liveReducer, notesBlocked, parseFrame, showsStream, streamOn, toolsFaded } from "./lib/live-view.js";
import { actionArgs, statusView } from "./lib/status-view.js";
import { settingsUpdate } from "./lib/update-view.js";
import {
  POLL_MS,
  actionsKey,
  agentRows,
  cursorIsCurrent,
  cursorPlacement,
  cursorTag,
  mergeActions,
  pickSelection,
  pollPlan,
  sidebarSpaces,
  sitesView,
  spaceDetail,
  timelineRows,
  timelineSummary,
} from "./lib/window-view.js";

const $ = (id) => document.getElementById(id);

const SECTIONS = [
  { id: "spaces", label: "Spaces", icon: "n-spaces", key: "1" },
  { id: "sites", label: "Sites", icon: "n-sites", key: "2" },
  { id: "agents", label: "Agents", icon: "n-agents", key: "3" },
  { id: "settings", label: "Settings", icon: "n-settings", key: "4" },
];

/** Per-viewer conveniences; storage can be missing or throw, and the window works without it. */
const prefs = {
  get(key, fallback) {
    try {
      const value = localStorage.getItem(`baton.${key}`);
      return value == null ? fallback : JSON.parse(value);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`baton.${key}`, JSON.stringify(value));
    } catch {}
  },
};

const ui = {
  section: "spaces",
  selectedId: null,
  /** The shell says whether the window is on screen; minimizing shows up as document visibility. */
  shown: true,
  view: null,
  actions: { id: null, list: [], key: "", error: null },
  preview: { id: null, data: null, error: null },
  agents: { list: null, error: null },
  sideCollapsed: prefs.get("sidebarCollapsed", false) === true,
  timelineOpen: prefs.get("timelineOpen", false) === true,
  switcherOpen: false,
  /** The updater's snapshot. */
  update: null,
  updateSaveError: null,
};

const visible = () => ui.shown && document.visibilityState === "visible";
const selected = () => ui.view?.spaces.find((s) => s.id === ui.selectedId) ?? null;

// ---------- polling ----------

/** Runs `fn` now and again `ms` after each run settles, until stopped. */
function loop(ms, fn) {
  let timer = null;
  let stopped = false;
  const run = async () => {
    try {
      await fn();
    } finally {
      if (!stopped) timer = setTimeout(run, ms);
    }
  };
  run();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

const loops = new Map();

/** Starts the loops the current state calls for and stops every other one. Hidden, nothing runs. */
function schedule() {
  const want = new Map();
  let follow = null;
  if (visible()) {
    want.set("status", [POLL_MS.status, refreshStatus]);
    want.set("clock", [1000, renderClocks]);
    const space = selected();
    const plan = space && ui.section === "spaces" ? pollPlan(true, space.state) : null;
    if (plan && !watch.failed.has(space.id)) follow = space.id;
    else if (plan) {
      want.set(`actions:${space.id}`, [plan.actions, () => loadActions(space.id)]);
      want.set(`preview:${space.id}`, [plan.preview, () => loadPreview(space.id)]);
    }
  }
  followSpace(follow);
  syncLive();
  for (const [key, stop] of loops) {
    if (!want.has(key)) {
      stop();
      loops.delete(key);
    }
  }
  for (const [key, [ms, fn]] of want) if (!loops.has(key)) loops.set(key, loop(ms, fn));
}

// ---------- watch ----------

/**
 * One long-lived `baton space <id> watch` for the selected live space, started through the shell.
 * A space whose watch fails to start or ends early falls back to the actions and preview polls.
 */
const watch = { id: null, number: null, early: [], failed: new Set() };

function followSpace(id) {
  if (id === watch.id) return;
  if (watch.id != null) shell.unwatchSpace().catch(() => {});
  Object.assign(watch, { id, number: null, early: [] });
  if (id == null) return;
  shell.watchSpace(id).then(
    (number) => {
      if (watch.id !== id) return;
      watch.number = number;
      for (const payload of watch.early.splice(0)) onWatch(payload);
    },
    () => watchFailed(id),
  );
}

function watchFailed(id) {
  if (watch.id !== id) return;
  watch.failed.add(id);
  Object.assign(watch, { id: null, number: null });
  schedule();
}

/**
 * Lines from a watch this window replaced or stopped carry another number and are dropped. Lines that
 * arrive before watch_space has returned the number wait for it.
 */
function onWatch(payload) {
  const { watch: number, line } = payload;
  const id = watch.id;
  if (id != null && watch.number == null) return void watch.early.push(payload);
  if (number !== watch.number || id == null || ui.selectedId !== id) return;
  if (line == null) return watchFailed(id);
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    return;
  }
  switch (event.type) {
    case "state": {
      const space = selected();
      if (space && (space.state !== event.space.state || space.helpReason !== event.space.helpReason || space.pages.length !== event.space.pages.length)) refreshStatus();
      return;
    }
    case "actions": {
      const list = mergeActions(ui.actions.id === id ? ui.actions.list : [], event);
      ui.actions = { id, list, key: actionsKey(list), error: null };
      return renderTimeline();
    }
    case "preview":
      ui.preview = { id, data: event.preview, error: null };
      return renderPreview();
    case "preview-error":
      if (event.error.code === "not-found") return;
      ui.preview = { id, data: ui.preview.id === id ? ui.preview.data : null, error: PREVIEW_ERRORS[event.error.code] ?? `The live view is not available. ${event.error.message}` };
      return renderPreview();
    case "finished":
      // The space finished or was stopped: the watch ends on its own, and the refresh drops the space.
      Object.assign(watch, { id: null, number: null });
      return refreshStatus();
  }
}

// ---------- data ----------

async function refreshStatus() {
  try {
    ui.view = statusView(await cli(["status", "--json"]));
    $("error").hidden = true;
  } catch (error) {
    showError(error);
    return;
  }
  const order = sidebarSpaces(ui.view, Date.now());
  const id = pickSelection(order, ui.selectedId);
  if (id !== ui.selectedId) select(id);
  else {
    render();
    schedule();
  }
}

async function loadActions(id) {
  try {
    const list = await cli(["space", String(id), "actions", "--json"]);
    if (ui.selectedId !== id) return;
    const key = actionsKey(list);
    if (ui.actions.id === id && ui.actions.key === key && !ui.actions.error) return;
    ui.actions = { id, list, key, error: null };
  } catch (error) {
    if (ui.selectedId !== id) return;
    // The space finished or was stopped: refresh now instead of at the next status poll.
    if (error.code === "not-found") return refreshStatus();
    ui.actions = { ...ui.actions, id, error: error.message };
  }
  renderTimeline();
}

const PREVIEW_ERRORS = {
  "page-busy": "Page is busy (dialog open)",
  "browser-unavailable": "The agent browser is not running",
};

async function loadPreview(id) {
  try {
    const data = await cli(["space", String(id), "preview", "--json"]);
    if (ui.selectedId !== id) return;
    ui.preview = { id, data, error: null };
  } catch (error) {
    if (ui.selectedId !== id || error.code === "not-found") return;
    // The last good view stays up; a dialog or a stopped browser only adds a note over it.
    const kept = ui.preview.id === id ? ui.preview.data : null;
    ui.preview = { id, data: kept, error: PREVIEW_ERRORS[error.code] ?? `The live view is not available. ${error.message}` };
  }
  renderPreview();
}

async function loadAgents() {
  try {
    ui.agents = { list: await cli(["agents", "--json"]), error: null };
  } catch (error) {
    ui.agents = { list: null, error: error.message };
  }
  if (ui.section === "agents") render();
}

function select(id) {
  const changed = id !== ui.selectedId;
  ui.selectedId = id;
  if (changed) {
    ui.actions = { id, list: [], key: "", error: null };
    ui.preview = { id, data: null, error: null };
    detailKey = null;
  }
  render();
  schedule();
  // A space that is not live is read once instead of polled.
  const space = selected();
  if (changed && space && ui.section === "spaces" && !pollPlan(true, space.state)) {
    loadActions(id);
    loadPreview(id);
  }
}

function go(section) {
  ui.section = section;
  detailKey = null;
  if (section === "agents") loadAgents();
  render();
  schedule();
  if (section === "spaces" && ui.selectedId != null) {
    const id = ui.selectedId;
    ui.selectedId = null;
    select(id);
  }
}

async function act(id, action) {
  try {
    await cli(actionArgs(id, action));
  } catch (error) {
    // The space finished between the last poll and the click; the refresh drops it.
    if (error.code !== "not-found") showError(error);
  }
  refreshStatus();
}

async function stopBrowser() {
  try {
    await cli(["stop"]);
  } catch (error) {
    showError(error);
  }
  refreshStatus();
}

function showError(error) {
  $("error").textContent = error.message;
  $("error").hidden = false;
}

// ---------- sidebar ----------

function renderNav() {
  const counts = {
    spaces: ui.view?.spaces.length || null,
    agents: ui.agents.list?.filter((a) => a.detected).length || null,
  };
  $("nav").replaceChildren(
    ...SECTIONS.map((s) =>
      h(
        "button",
        { class: `nav-item${ui.section === s.id ? " on" : ""}`, "aria-current": ui.section === s.id ? "page" : false, onclick: () => go(s.id) },
        icon(s.icon, "nav-icon"),
        s.label,
        counts[s.id] && h("span", { class: "nav-n num" }, String(counts[s.id])),
      ),
    ),
  );
}

function renderSideSpaces() {
  const rows = ui.view ? sidebarSpaces(ui.view, Date.now()) : [];
  $("side-spaces").replaceChildren(
    ...rows.map((s) =>
      h(
        "li",
        {},
        h(
          "button",
          {
            class: `side-space side-space--${s.tone}${s.tone === "agent" ? " alive" : ""}${ui.section === "spaces" && s.id === ui.selectedId ? " on" : ""}`,
            "aria-current": s.id === ui.selectedId ? "true" : false,
            onclick: () => {
              if (ui.section !== "spaces") go("spaces");
              select(s.id);
            },
          },
          icon(`g-${s.tone}`, `glyph glyph--${s.tone}`, s.pill),
          h("span", { class: "side-space-name" }, s.name),
          s.time && h("span", { class: "side-space-time num", "data-space-time": s.id }, s.time),
        ),
      ),
    ),
  );
  if (rows.length === 0) $("side-spaces").append(h("li", { class: "side-empty" }, "None yet"));
}

function renderBrowserCard() {
  const b = ui.view?.browser;
  if (!b) return $("browser-card").replaceChildren();
  const running = b.state === "running";
  $("browser-card").replaceChildren(
    h(
      "div",
      { class: "browser-l1" },
      h("span", { class: `browser-dot${running ? " browser-dot--running" : ""}` }),
      "Agent browser",
      h("button", { class: "btn btn--quiet", disabled: !running, onclick: stopBrowser }, "Stop"),
    ),
    h("div", { class: "browser-l2" }, h("span", {}, running && b.port ? `Chrome, port ${b.port}` : b.label), h("span", { class: "num" }, b.ram ?? "")),
  );
}

// ---------- live view ----------

/**
 * One `baton space <id> live` for the selected space, through the shell, and its socket. `live` is
 * the reducer's state; this holds what only the connection needs. A space's live view is started
 * again when the user selects it or shows the window, or when its pages change after a failure.
 */
let live = IDLE;
const sock = { ws: null, streamSent: null, seq: 0, drawn: 0, pagesKey: "" };

const pagesKey = (space) => space.pages.map((p) => p.targetId).join(" ");

function dispatch(event) {
  const prev = live;
  live = liveReducer(live, event);
  if (live !== prev) renderLive(prev);
}

function send(msg) {
  if (sock.ws?.readyState === WebSocket.OPEN) sock.ws.send(JSON.stringify(msg));
}

/** Starts, keeps or ends the live view so it follows the selected space while the window is on screen. */
function syncLive() {
  const space = selected();
  const target = ui.shown && space && space.state !== "stopped" && space.pages.length > 0 ? space : null;
  if (!target) {
    if (live.spaceId != null) disconnectLive();
  } else if (live.spaceId !== target.id || (live.connection === "failed" && sock.pagesKey !== pagesKey(target))) {
    connectLive(target);
  }
  syncStream();
}

function closeSocket() {
  const ws = sock.ws;
  Object.assign(sock, { ws: null, streamSent: null });
  ws?.close();
}

function disconnectLive() {
  closeSocket();
  shell.unliveSpace().catch(() => {});
  dispatch({ type: "disconnect" });
  clearFrame();
}

async function connectLive(space) {
  const id = space.id;
  closeSocket();
  clearFrame();
  sock.pagesKey = pagesKey(space);
  dispatch({ type: "connect", spaceId: id });
  const current = () => live.spaceId === id && live.connection === "connecting";
  let url;
  try {
    url = liveEndpoint(await shell.liveSpace(id));
  } catch {
    if (current()) dispatch({ type: "lost" });
    return;
  }
  if (!current()) return;
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  sock.ws = ws;
  ws.onopen = () => {
    if (sock.ws !== ws) return;
    dispatch({ type: "open" });
    sendView();
    syncStream();
  };
  ws.onmessage = (e) => {
    if (sock.ws !== ws) return;
    if (typeof e.data === "string") onLiveMessage(e.data);
    else onFrame(e.data);
  };
  ws.onclose = () => {
    if (sock.ws !== ws) return;
    sock.ws = null;
    dispatch({ type: "lost" });
  };
}

/** `stream` goes out only when its value changes; the live process starts with it off. */
function syncStream() {
  const on = streamOn(live, { visible: visible(), section: ui.section, selectedId: ui.selectedId });
  if (sock.ws?.readyState !== WebSocket.OPEN || sock.streamSent === on) return;
  send({ type: "stream", on });
  sock.streamSent = on;
}

let viewTimer = null;

function sendView() {
  const { clientWidth: width, clientHeight: height } = stage.root;
  if (width > 0 && height > 0) send({ type: "view", width, height, dpr: devicePixelRatio });
}

function onLiveMessage(text) {
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  switch (msg.type) {
    case "state": {
      const changed = msg.control !== live.control || msg.helpReason !== live.helpReason;
      dispatch(msg);
      // The status poll is up to 5 s behind; the tools should flip when the control file does.
      if (changed) refreshStatus();
      return;
    }
    case "page": {
      const list = ui.actions.id === live.spaceId ? ui.actions.list : [];
      return dispatch({ ...msg, newestAction: list.at(-1)?.t });
    }
    case "pointer":
      if (forwardsInput(live)) stage.canvas.style.setProperty("cursor", msg.cursor);
      return;
    case "caret":
      return placeIme(msg.rect);
    case "file-chooser":
      return pickFiles(msg);
    case "popup":
      if (forwardsInput(live)) shell.reclaimFocus().catch(() => {});
      return;
    case "refused":
      return toast(...blockedNote(msg.reason));
    case "finished":
      dispatch(msg);
      return refreshStatus();
    default:
      return dispatch(msg);
  }
}

function onFrame(buffer) {
  const frame = parseFrame(buffer);
  if (!frame) return;
  const seq = ++sock.seq;
  const ws = sock.ws;
  const blob = new Blob([frame.image], { type: frame.meta.format === "png" ? "image/png" : "image/jpeg" });
  createImageBitmap(blob).then(
    (bitmap) => {
      // Decodes can finish out of order; an older frame never replaces a newer one.
      if (seq < sock.drawn || sock.ws !== ws) return bitmap.close();
      sock.drawn = seq;
      stage.frame?.bitmap.close();
      stage.frame = { bitmap, meta: frame.meta };
      drawFrame();
      dispatch({ type: "frame" });
    },
    () => {},
  );
}

/** The canvas's backing store follows the live area at the display's pixel ratio, so frames draw 1:1. */
function sizeCanvas() {
  const { canvas, root } = stage;
  const width = Math.round(root.clientWidth * devicePixelRatio);
  const height = Math.round(root.clientHeight * devicePixelRatio);
  if (canvas.width === width && canvas.height === height) return;
  canvas.width = width;
  canvas.height = height;
  drawFrame();
}

function drawFrame() {
  const { canvas, ctx, frame } = stage;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!frame) return;
  const scale = canvas.width / Math.max(1, stage.root.clientWidth);
  ctx.drawImage(frame.bitmap, 0, 0, frame.meta.cssWidth * scale, frame.meta.cssHeight * scale);
}

function clearFrame() {
  stage.frame?.bitmap.close();
  stage.frame = null;
  sock.drawn = sock.seq;
  drawFrame();
}

/** The hidden input sits on the page's focused field, so an IME's candidate window opens next to it. */
function placeIme(rect) {
  if (!rect) return;
  stage.ime.style.setProperty("transform", `translate(${rect.x}px, ${rect.y + 2}px)`);
  stage.ime.style.setProperty("height", `${Math.max(14, rect.height - 4)}px`);
}

async function pickFiles(msg) {
  let picked = null;
  try {
    picked = await shell.pickFiles(Boolean(msg.multiple));
  } catch (error) {
    toast(`Could not open the file panel. ${error}`);
  }
  send({ type: "files", id: msg.id, paths: picked == null ? [] : [picked].flat() });
}

/** The toast for input that did not reach the page, as parts for `toast`. */
function blockedNote(reason) {
  const space = selected();
  if (reason === "stopped" || space?.state === "stopped") return ["This space is stopping."];
  const press = ["Press ", h("b", {}, "Take over"), " ", h("kbd", {}, "⌘T"), " to use the page."];
  return space?.state === "running" ? [`${space.agent} is driving. `, ...press] : press;
}

let toastTimer = null;

/** @param {...(string | Node)} parts */
function toast(...parts) {
  stage.toast.replaceChildren(...parts);
  stage.toast.classList.add("toast--on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => stage.toast.classList.remove("toast--on"), 2600);
}

function renderLive(prev) {
  const { root, canvas } = stage;
  root.classList.toggle("live--streaming", showsStream(live));
  root.classList.toggle("live--input", forwardsInput(live));
  if (!forwardsInput(live)) canvas.style.removeProperty("cursor");
  if (showsStream(prev) !== showsStream(live) || prev.page?.label !== live.page?.label) detailKey = null;
  if (ui.section === "spaces") renderSpaces($("page"));
  renderChrome();
  renderPopup();
  placeCursor();
  applyFade();
  syncStream();
  if (focusesInput(prev, live)) stage.ime.focus({ preventScroll: true });
}

// ---------- live input ----------

/**
 * The one way the user's input reaches the live process. It goes out only while the user drives; using
 * a page the agent holds reaches nothing and points at Take over, the only way to take the page.
 * @param {{ activating: boolean }} how
 */
function deliver(msg, how = { activating: false }) {
  if (forwardsInput(live)) return send(msg);
  if (notesBlocked(live, msg, how)) toast(...blockedNote(live.control === "stopped" ? "stopped" : "agent"));
}

/**
 * When Baton's window last became the key window. Baton accepts the first mouse (main.rs), so the
 * click that only brings the window forward reaches the page like any other; it gets no note.
 */
let activatedAt = -Infinity;
window.addEventListener("focus", () => (activatedAt = performance.now()));
const ACTIVATION_MS = 100;
const activatingClick = () => !document.hasFocus() || performance.now() - activatedAt < ACTIVATION_MS;

const pointer = { lastMove: performance.now(), dragging: false };
let fadeTimer = null;

function wake() {
  pointer.lastMove = performance.now();
  applyFade();
  clearTimeout(fadeTimer);
  fadeTimer = setTimeout(applyFade, FADE_MS + 50);
}

function applyFade() {
  const onTools = stage.tools.matches(":hover") || stage.tools.contains(document.activeElement);
  stage.root.classList.toggle("live--faded", toolsFaded(live, { idleMs: performance.now() - pointer.lastMove, onTools }));
}

const area = () => {
  const r = stage.canvas.getBoundingClientRect();
  return { left: r.left, top: r.top, height: r.height };
};

function onCanvasDown(e) {
  e.preventDefault();
  if (live.popup && live.popup.kind !== "dialog") dismissPopup();
  const msg = mouseMessage(e, area());
  const how = { activating: activatingClick() };
  if (forwardsInput(live)) {
    stage.ime.focus({ preventScroll: true });
    pointer.dragging = true;
  }
  deliver(msg, how);
}

function onWindowMove(e) {
  wake();
  if (forwardsInput(live) && (e.target === stage.canvas || pointer.dragging)) deliver(mouseMessage(e, area()));
}

function onWindowUp(e) {
  if (!pointer.dragging) return;
  pointer.dragging = false;
  if (forwardsInput(live)) deliver(mouseMessage(e, area()));
}

/** Scrolling while the agent drives would move its page under its next click, so it goes nowhere. */
function onWheel(e) {
  if (!forwardsInput(live)) return;
  e.preventDefault();
  deliver(mouseMessage(e, area()));
}

let composing = false;

function onImeKey(e) {
  if (composing) return;
  const route = routeKey(e);
  if (route.kind !== "page") return;
  // Tab, Escape and lone modifiers keep working on Baton itself while the agent drives.
  if (!forwardsInput(live) && !usesPage(route.msg)) return;
  e.preventDefault();
  e.stopPropagation();
  deliver(route.msg);
}

function imeEvents(ime) {
  ime.addEventListener("keydown", onImeKey);
  ime.addEventListener("keyup", onImeKey);
  ime.addEventListener("paste", (e) => {
    e.preventDefault();
    const text = e.clipboardData?.getData("text/plain");
    if (text) deliver(textMessage(text));
  });
  ime.addEventListener("compositionstart", () => {
    composing = true;
  });
  ime.addEventListener("compositionupdate", (e) => {
    deliver(composeMessage(e.data ?? ""));
  });
  ime.addEventListener("compositionend", (e) => {
    composing = false;
    if (e.data) deliver(textMessage(e.data));
    ime.value = "";
  });
  // A key WebKit handled itself (a dead key's accent without composition) still types its text.
  ime.addEventListener("input", (e) => {
    if (composing || e.isComposing) return;
    if (e.inputType === "insertText" && e.data) deliver(textMessage(e.data));
    ime.value = "";
  });
}

// ---------- live popups ----------

function dismissPopup() {
  if (live.popup?.kind === "select") send({ type: "select", id: live.popup.id, index: -1 });
  dispatch({ type: "dismiss" });
  stage.ime.focus({ preventScroll: true });
}

function answerDialog(accept, text) {
  const p = live.popup;
  if (p?.kind !== "dialog") return;
  send({ type: "dialog", id: p.id, accept, ...(p.dialog === "prompt" && accept ? { text } : {}) });
  dispatch({ type: "dismiss" });
  stage.ime.focus({ preventScroll: true });
}

/** Keeps a Baton-drawn menu inside the live area. */
function placeMenu(menu, x, y) {
  const maxX = stage.root.clientWidth - menu.offsetWidth - 8;
  const maxY = stage.root.clientHeight - menu.offsetHeight - 8;
  menu.style.setProperty("transform", `translate(${Math.max(8, Math.min(x, maxX))}px, ${Math.max(8, Math.min(y, maxY))}px)`);
}

const menuItem = (label, onpick, extra = {}) =>
  h("button", { class: `menu-item${extra.on ? " on" : ""}`, role: "menuitem", disabled: extra.disabled, onclick: onpick }, h("span", { class: "menu-label" }, label), extra.kbd && h("kbd", {}, extra.kbd));

const writeClipboard = (text) => navigator.clipboard.writeText(text).catch(() => toast("Could not copy."));

let popupShown = null;

function renderPopup() {
  const p = live.popup;
  if (p === popupShown) return;
  popupShown = p;
  const { pop, modal } = stage;
  pop.hidden = !p || p.kind === "dialog";
  modal.hidden = p?.kind !== "dialog";
  if (!p) return;
  if (p.kind === "select") {
    const pick = (index) => () => {
      send({ type: "select", id: p.id, index });
      dispatch({ type: "dismiss" });
      stage.ime.focus({ preventScroll: true });
    };
    pop.replaceChildren(...p.options.map((o, i) => menuItem(o.label, pick(i), { on: i === p.selected, disabled: o.disabled })));
    pop.style.setProperty("min-width", `${p.rect.width}px`);
    placeMenu(pop, p.rect.x, p.rect.y + p.rect.height + 4);
  } else if (p.kind === "contextmenu") {
    const close = (fn) => () => {
      fn();
      dispatch({ type: "dismiss" });
      stage.ime.focus({ preventScroll: true });
    };
    const paste = () => navigator.clipboard.readText().then((text) => text && send(textMessage(text)), () => toast("Could not read the clipboard."));
    pop.replaceChildren(
      ...[
        p.selection && menuItem("Copy", close(() => writeClipboard(p.selection)), { kbd: "⌘C" }),
        menuItem("Paste", close(paste), { kbd: "⌘V" }),
        p.link && menuItem("Copy link address", close(() => writeClipboard(p.link))),
      ].filter(Boolean),
    );
    pop.style.removeProperty("min-width");
    placeMenu(pop, p.x, p.y);
  }
  if (p.kind !== "dialog") return void pop.querySelector(".menu-item.on, .menu-item:not(:disabled)")?.focus({ preventScroll: true });
  const input = p.dialog === "prompt" ? h("input", { class: "input modal-input", value: p.defaultValue, "aria-label": "Answer" }) : null;
  const ok = h("button", { class: "cta", onclick: () => answerDialog(true, input?.value ?? "") }, "OK");
  modal.replaceChildren(
    h(
      "div",
      { class: "modal", role: "alertdialog", "aria-modal": "true", "aria-label": "The page asks" },
      h("p", { class: "modal-from" }, urlParts(live.page?.url)[0] || "The page"),
      h("p", { class: "modal-msg" }, p.message),
      input,
      h(
        "div",
        { class: "modal-row" },
        p.dialog !== "alert" && h("button", { class: "btn", onclick: () => answerDialog(false) }, "Cancel"),
        ok,
      ),
    ),
  );
  (input ?? ok).focus({ preventScroll: true });
}

// ---------- space detail ----------

let detailKey = null;

/** The live area: built once, so the canvas keeps its frame while the tools around it re-render. */
const stage = (() => {
  const canvas = h("canvas", { class: "live-canvas", "aria-label": "The agent's page" });
  const ime = h("textarea", { class: "live-ime", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false", "aria-label": "Type into the page" });
  const s = {
    canvas,
    ctx: canvas.getContext("2d"),
    ime,
    frame: null,
    still: h("div", { class: "still" }),
    cursor: h("div", { class: "cur", "aria-hidden": "true", hidden: true }, icon("cursor", "cur-arrow"), h("div", { class: "cur-tag" }, h("span", { class: "cur-tag-text" }))),
    help: h("div", { class: "help glass", role: "status", hidden: true }),
    tools: h("div", { class: "tools glass", role: "toolbar", "aria-label": "Space" }),
    timeline: h("aside", { class: "tl glass", "aria-label": "Actions", hidden: true }),
    toast: h("p", { class: "toast glass", role: "status" }),
    pop: h("div", { class: "menu glass live-pop", role: "menu", hidden: true }),
    modal: h("div", { class: "modal-back", hidden: true }),
  };
  s.root = h("div", { class: "live" }, s.still, canvas, ime, s.cursor, h("div", { class: "live-glow" }), s.help, s.timeline, s.tools, s.toast, s.pop, s.modal);
  canvas.addEventListener("mousedown", onCanvasDown);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  imeEvents(ime);
  s.modal.addEventListener("keydown", (e) => {
    const p = live.popup;
    if (p?.kind !== "dialog") return;
    if (e.key === "Enter" && e.target.tagName === "BUTTON") return;
    if (e.key === "Enter") answerDialog(true, s.modal.querySelector(".modal-input")?.value ?? "");
    else if (e.key === "Escape") answerDialog(p.dialog === "alert");
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  new ResizeObserver(() => {
    sizeCanvas();
    placeCursor();
    clearTimeout(viewTimer);
    viewTimer = setTimeout(sendView, 120);
  }).observe(s.root);
  return s;
})();

function handoffSwitch(d) {
  const { lit, action, label, kbd } = d.handoff;
  const litHalf = h("span", { class: "handoff-lit" }, h("span", { class: "dot" }), lit);
  const actionHalf = h(
    "button",
    { onclick: () => act(d.id, action) },
    action === "release" && icon("i-left", "icon"),
    label,
    h("kbd", {}, kbd ?? "⌘T"),
  );
  const halves = d.tone === "you" ? [actionHalf, litHalf] : [litHalf, actionHalf];
  return h("div", { class: `handoff handoff--${d.tone} tools-handoff`, role: "group", "aria-label": `${d.name}: ${lit}` }, halves);
}

function statePill(d) {
  const mark = d.tone === "agent" ? h("span", { class: "spin" }) : icon(`g-${d.tone}`, `glyph glyph--${d.tone}`);
  return h("span", { class: `state-pill state-pill--${d.tone}`, id: "pill" }, mark, h("span", { class: "num", id: "pill-text" }, d.pill));
}

function toolsBar(d, space) {
  const followed = live.page?.label ?? space.pages[0]?.label;
  return [
    statePill(d),
    d.handoff && handoffSwitch(d),
    d.canStop && h("button", { class: "tool tool--stop", onclick: () => act(d.id, "stop") }, "Stop", h("kbd", {}, "⌘.")),
    h("span", { class: "tools-sep" }),
    space.pages.length > 1 &&
      h(
        "div",
        { class: "tool-pages", role: "group", "aria-label": "Pages" },
        space.pages.map((p) =>
          h(
            "button",
            { class: `tool-page${p.label === followed ? " on" : ""}`, "aria-pressed": String(p.label === followed), title: p.title || p.url, disabled: !showsStream(live), onclick: () => send({ type: "follow", targetId: p.targetId }) },
            p.label,
          ),
        ),
      ),
    d.canShow && h("button", { class: "tool", title: "Show the agent's window (⌘⇧S)", onclick: () => act(d.id, "show") }, "Show window"),
    h(
      "button",
      { class: `tool tool--icon${ui.timelineOpen ? " on" : ""}`, "aria-pressed": String(ui.timelineOpen), title: "Actions (⌘⇧A)", onclick: toggleTimeline },
      icon("i-list", "tool-icon"),
      h("span", { class: "num", id: "tool-steps" }, String((ui.actions.id === space.id ? ui.actions.list : []).length || "")),
    ),
  ];
}

function helpBanner(d) {
  const here = showsStream(live);
  return [
    icon("g-you", "glyph glyph--you help-glyph"),
    h(
      "div",
      { class: "help-text" },
      h("p", { class: "help-h" }, `${d.agent} needs you`),
      h("p", { class: "help-reason" }, d.helpReason),
      !here && h("p", { class: "help-hint" }, "Do it in the agent's window, then return the page."),
    ),
    !here && d.canShow && h("button", { class: "btn", onclick: () => act(d.id, "show") }, "Show window"),
    h("button", { class: "cta", onclick: () => act(d.id, "release") }, "Done, return to agent", h("kbd", {}, "⌘T")),
  ];
}

function renderSpaces(page) {
  const space = selected();
  if (!space) {
    detailKey = null;
    page.replaceChildren(
      h(
        "div",
        { class: "empty" },
        icon("n-spaces", "empty-icon"),
        h("p", { class: "empty-h" }, "No spaces yet. Agents create one when they open a page."),
        h("p", { class: "empty-sub" }, "Ask your coding agent to use the browser; its space shows up here with a live view."),
      ),
    );
    return;
  }
  if (stage.root.parentNode !== page) {
    detailKey = null;
    page.replaceChildren(stage.root);
  }
  const d = spaceDetail(space, Date.now());
  const key = JSON.stringify({ ...d, pill: null, pages: space.pages, timeline: ui.timelineOpen, stream: showsStream(live), followed: live.page?.label });
  if (key === detailKey) return;
  detailKey = key;
  stage.root.dataset.tone = d.tone;
  stage.tools.replaceChildren(...toolsBar(d, space).filter(Boolean));
  // Only a help request asks for something. After a plain Take over the user knows why the page is theirs,
  // and a banner saying the agent handed it over would be wrong.
  const asking = d.state === "waiting" && d.helpReason != null;
  stage.help.hidden = !asking;
  stage.help.replaceChildren(...(asking ? helpBanner(d).filter(Boolean) : []));
  stage.timeline.hidden = !ui.timelineOpen;
  stage.root.classList.toggle("live--timeline", ui.timelineOpen);
  renderPreview();
  renderTimeline();
}

function toggleTimeline() {
  ui.timelineOpen = !ui.timelineOpen;
  prefs.set("timelineOpen", ui.timelineOpen);
  detailKey = null;
  render();
}

function urlParts(url) {
  try {
    const u = new URL(url);
    return [u.host, `${u.pathname === "/" ? "" : u.pathname}${u.search}`];
  } catch {
    return [url ?? "", ""];
  }
}

/** The still preview from `watch` or the polls, under the canvas; it shows whenever no frames flow. */
function renderPreview() {
  const space = selected();
  if (!space || !stage.root.isConnected) return;
  const { data, error } = ui.preview.id === space.id ? ui.preview : { data: null, error: null };
  const still = stage.still;
  if (!data) {
    const note = space.pages.length === 0 ? "No page open." : (error ?? "Loading the live view…");
    still.replaceChildren(h("p", { class: "still-note" }, note));
    return placeCursor();
  }
  let img = still.querySelector("img");
  if (!img) {
    img = h("img", { class: "still-img", alt: "" });
    still.replaceChildren(img);
  }
  img.alt = `Preview of ${data.title || urlParts(data.url)[0]}`;
  if (img.getAttribute("src") !== data.image) img.src = data.image;
  still.querySelector(".still-flag")?.remove();
  if (error) still.append(h("p", { class: "still-flag", role: "status" }, error));
  placeCursor();
}

/**
 * The agent cursor and its name tag. Over the stream it sits at the timeline's CSS px, 1:1; over the
 * still preview it is scaled into the image as `object-fit: contain` draws it.
 */
function placeCursor() {
  const space = selected();
  const cur = stage.cursor;
  const box = { width: stage.root.clientWidth, height: stage.root.clientHeight };
  let target = null;
  if (space && showsStream(live)) {
    const c = agentCursor(live, ui.actions.id === live.spaceId ? ui.actions.list : []);
    if (c) target = { preview: { ...box, cursor: c }, label: c.label };
  } else if (space && ui.preview.id === space.id && ui.preview.data) {
    const data = ui.preview.data;
    if (ui.actions.id === ui.preview.id && cursorIsCurrent(ui.actions.list, data)) target = { preview: data, label: data.cursor?.label ?? null };
  }
  if (!target) return void (cur.hidden = true);
  cur.querySelector(".cur-tag-text").textContent = cursorTag(space.agent, target.label);
  cur.hidden = false;
  const tag = cur.querySelector(".cur-tag").getBoundingClientRect();
  const spot = cursorPlacement(target.preview, box, { width: tag.width, height: tag.height });
  cur.hidden = !spot;
  if (!spot) return;
  cur.style.setProperty("transform", `translate(${spot.x}px, ${spot.y}px)`);
  cur.classList.toggle("cur--flip-x", spot.flipX);
  cur.classList.toggle("cur--flip-y", spot.flipY);
}

const FOOTERS = {
  running: [h("b", {}, "Take over"), " stops the agent before its next action. It waits until you tell it to continue."],
  idle: [h("b", {}, "Take over"), " keeps the agent out of this space until you return it."],
  waiting: [h("b", {}, "Return to agent"), " hands the page back. The agent picks up where you leave it."],
  stopped: ["This space is stopping. Its pages close and the timeline is deleted."],
};

function renderTimeline() {
  const space = selected();
  if (!space) return;
  const list = ui.actions.id === space.id ? ui.actions.list : [];
  const steps = $("tool-steps");
  if (steps) steps.textContent = String(list.length || "");
  placeCursor();
  const timelineEl = stage.timeline;
  if (timelineEl.hidden) return;
  const running = space.state === "running";
  const stepsEl = timelineEl.querySelector(".steps");
  const atBottom = !stepsEl || stepsEl.scrollTop + stepsEl.clientHeight >= stepsEl.scrollHeight - 8;
  const rows = timelineRows(list, { live: running });
  const body =
    rows.length === 0
      ? h("p", { class: "tl-empty" }, ui.actions.error ? `Could not read the actions. ${ui.actions.error}` : "No actions yet. Steps appear here as the agent works.")
      : h(
          "ol",
          { class: "steps" },
          rows.map((r) =>
            h(
              "li",
              { class: `step${r.fresh ? " step--fresh" : ""}${r.ok ? "" : " step--failed"}${r.quiet ? " step--quiet" : ""}` },
              h("span", { class: "step-ic" }, icon(r.ok ? "i-check" : "i-x", "icon")),
              h(
                "div",
                { class: "step-l1" },
                h("span", { class: "step-verb" }, r.verb),
                h("span", { class: "step-tgt", title: r.detail ?? r.text }, r.text),
                r.count > 1 && h("span", { class: "step-count num" }, `×${r.count}`),
                h("time", { class: "num" }, r.time),
              ),
              r.chips.length > 0 &&
                h(
                  "div",
                  { class: "step-rc" },
                  r.chips.map((c) =>
                    h("span", { class: `rcpt rcpt--${c.kind}${r.fresh && c.kind === "event" ? " rcpt--fresh" : ""}` }, c.kind === "event" && icon("i-check", "icon"), c.text),
                  ),
                ),
            ),
          ),
        );
  timelineEl.replaceChildren(
    h("div", { class: "tl-h" }, "Actions", h("span", { class: "num" }, timelineSummary(list))),
    body,
    h("p", { class: "tl-f" }, ...(FOOTERS[space.state] ?? FOOTERS.idle).map((n) => (n instanceof Node ? n.cloneNode(true) : n))),
  );
  const next = timelineEl.querySelector(".steps");
  if (next && atBottom) next.scrollTop = next.scrollHeight;
}

// ---------- other pages ----------

function pageHead(title, lede, ...actions) {
  return h("div", { class: "page-head" }, h("div", {}, h("h1", { class: "ttl-name" }, title), lede && h("p", { class: "lede" }, lede)), h("div", { class: "page-actions" }, actions));
}

const dateText = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

function renderSites(page) {
  const s = sitesView(ui.view?.imported);
  const importAgain = h("button", { class: "btn", onclick: () => shell.openOnboarding("import") }, "Import again…");
  if (!s) {
    page.replaceChildren(
      h(
        "div",
        { class: "empty" },
        icon("n-sites", "empty-icon"),
        h("p", { class: "empty-h" }, "Nothing imported yet. Import your Chrome sign-ins so agents can use the sites you already use."),
        h("button", { class: "cta", onclick: () => shell.openOnboarding("import") }, "Import from Chrome…"),
      ),
    );
    return;
  }
  const when = dateText(s.at);
  page.replaceChildren(
    pageHead("Sites", `Agents sign in with what Baton copied from the Chrome profile “${s.from}”${when ? ` on ${when}` : ""}.`, importAgain),
    h(
      "div",
      { class: "panel" },
      h("div", { class: "panel-row" }, h("span", { class: "panel-k" }, "Filter"), h("span", { class: "panel-v" }, s.summary)),
      h(
        "div",
        { class: "panel-list-h" },
        s.listLabel,
        h("span", { class: "num" }, String(s.rows.length)),
      ),
      s.rows.length === 0
        ? h("p", { class: "panel-empty" }, "No sites kept out. Agents can use every site you imported.")
        : h(
            "ul",
            { class: "domains" },
            s.rows.map((r) =>
              h(
                "li",
                { class: `domain${s.mode === "except" ? " domain--out" : ""}` },
                s.mode === "except" && icon("i-ban", "domain-icon"),
                h("span", { class: "domain-name" }, r.domain),
                r.reason && h("span", { class: "domain-reason" }, r.reason),
              ),
            ),
          ),
    ),
    h("p", { class: "page-note" }, "To change which sites agents can use, import again. Baton never copies saved passwords, payment cards or autofill."),
  );
}

function renderAgents(page) {
  const setup = h("button", { class: "btn", onclick: () => shell.openOnboarding("agents") }, "Set up agents…");
  const head = pageHead("Agents", "Agents on this Mac and whether they can use Baton.", setup);
  if (ui.agents.error) return page.replaceChildren(head, h("p", { class: "notice notice--danger" }, ui.agents.error));
  if (!ui.agents.list) return page.replaceChildren(head, h("p", { class: "panel-empty" }, "Looking for coding agents…"));
  const rows = agentRows(ui.agents.list);
  page.replaceChildren(
    head,
    h(
      "ul",
      { class: "panel agents" },
      rows.map((a) =>
        h(
          "li",
          { class: `agent agent--${a.tone}` },
          h("span", { class: "agent-mark" }, a.tone === "ok" ? icon("i-check", "icon") : null),
          h("div", { class: "agent-text" }, h("span", { class: "agent-name" }, a.name), h("span", { class: "agent-path" }, a.path)),
          h("span", { class: "agent-status" }, a.status),
        ),
      ),
    ),
    h("p", { class: "page-note" }, "Set up agents links coding agents to Baton's copy of the skill and points Claude Desktop at Baton's own server, so both update with Baton. Claude Desktop loads Baton after you quit and reopen it."),
  );
}

function renderSettings(page) {
  const b = ui.view?.browser;
  const running = b?.state === "running";
  page.replaceChildren(
    pageHead("Settings", null),
    h(
      "section",
      { class: "panel setting" },
      h(
        "div",
        { class: "setting-text" },
        h("h2", { class: "setting-h" }, h("span", { class: `browser-dot${running ? " browser-dot--running" : ""}` }), b?.label ?? "Agent browser"),
        h("p", { class: "setting-p" }, running ? "A separate Chrome profile that only agents use. It starts again the next time an agent opens a page." : "It starts when an agent opens a page."),
        b?.ram && h("p", { class: "setting-stat num" }, `Memory ${b.ram}`),
      ),
      h("button", { class: "btn", disabled: !running, onclick: stopBrowser }, "Stop agent browser"),
    ),
    h(
      "section",
      { class: "panel setting" },
      h(
        "div",
        { class: "setting-text" },
        h("h2", { class: "setting-h" }, "Full Disk Access"),
        h("p", { class: "setting-p" }, "Baton reads your Chrome profile only when you import. If an import says it cannot read Chrome, turn Baton on under Full Disk Access, then import again."),
      ),
      h("button", { class: "btn", onclick: () => shell.openFullDiskAccessSettings() }, "Open Privacy settings"),
    ),
    ui.update && updatesPanel(ui.update),
  );
}

/** Baton's version and its one update action, then whether it checks by itself. */
function updatesPanel(snapshot) {
  const u = settingsUpdate(snapshot);
  const run = u.action.kind === "install" ? shell.installUpdate : shell.checkForUpdates;
  const choice = (label, on) =>
    snapshot.automatic === on
      ? h("span", { class: "handoff-lit" }, label)
      : h("button", { onclick: () => setAutomaticUpdates(on) }, label);
  return h(
    "section",
    { class: "panel setting-group", "aria-label": "Updates" },
    h(
      "div",
      { class: "setting" },
      h(
        "div",
        { class: "setting-text" },
        h("h2", { class: "setting-h" }, "Updates", u.busy && h("span", { class: "spinner", role: "img", "aria-label": "Working" })),
        h("p", { class: "setting-p", "aria-live": "polite" }, u.text),
        u.progress != null && h("div", { class: "setting-progress" }, meter(u.progress), h("span", { class: "num" }, `${u.progress}%`)),
        u.error && h("p", { class: "notice notice--danger setting-notice" }, u.error),
      ),
      h("button", { class: u.action.primary ? "cta" : "btn", disabled: u.action.disabled === true, onclick: () => run() }, u.action.label),
    ),
    h(
      "div",
      { class: "setting" },
      h(
        "div",
        { class: "setting-text" },
        h("h2", { class: "setting-h" }, "Check for updates automatically"),
        h("p", { class: "setting-p" }, "When Baton opens and once a day, it asks GitHub for latest.json, a small file that names the newest version. The request carries no account, ID or task data. When this is off, Baton contacts GitHub only when you choose Check now."),
        ui.updateSaveError && h("p", { class: "notice notice--danger setting-notice" }, ui.updateSaveError),
      ),
      h("div", { class: "handoff setting-switch", role: "group", "aria-label": "Check for updates automatically" }, choice("On", true), choice("Off", false)),
    ),
  );
}

async function setAutomaticUpdates(on) {
  try {
    ui.update = await shell.setAutomaticUpdates(on);
    ui.updateSaveError = null;
  } catch (error) {
    ui.updateSaveError = String(error?.message ?? error);
  }
  if (ui.section === "settings") renderSettings($("page"));
}

// ---------- frame ----------

function setSidebar(collapsed) {
  ui.sideCollapsed = collapsed;
  prefs.set("sidebarCollapsed", collapsed);
  renderSidebarState();
}

function renderSidebarState() {
  $("win").classList.toggle("win--side-collapsed", ui.sideCollapsed);
  const toggle = $("side-toggle");
  toggle.setAttribute("aria-expanded", String(!ui.sideCollapsed));
  toggle.setAttribute("aria-label", ui.sideCollapsed ? "Show sidebar" : "Hide sidebar");
  toggle.replaceChildren(icon("i-sidebar", "mh-icon"));
}

/** The space switcher lives in the title bar, so nothing of it covers the page. */
function switcher(space) {
  const rows = ui.view ? sidebarSpaces(ui.view, Date.now()) : [];
  const tone = space.tone;
  return h(
    "div",
    { class: "switcher" },
    h(
      "button",
      { class: "switcher-btn", "aria-haspopup": "menu", "aria-expanded": String(ui.switcherOpen), onclick: () => setSwitcher(!ui.switcherOpen) },
      icon(`g-${tone}`, `glyph glyph--${tone}`, space.pill),
      h("span", { class: "switcher-name" }, space.name),
      icon("i-down", "switcher-chev"),
    ),
    ui.switcherOpen &&
      h(
        "div",
        { class: "menu glass switcher-menu", role: "menu" },
        rows.map((r) =>
          h(
            "button",
            {
              class: `menu-item switcher-row${r.id === space.id ? " on" : ""}`,
              role: "menuitem",
              onclick: () => {
                setSwitcher(false);
                select(r.id);
              },
            },
            icon(`g-${r.tone}`, `glyph glyph--${r.tone}`, r.pill),
            h("span", { class: "menu-label" }, r.name),
            h("span", { class: "switcher-sub num", "data-space-time": r.id }, r.time ?? r.pill),
          ),
        ),
      ),
  );
}

function setSwitcher(open) {
  ui.switcherOpen = open;
  renderChrome(true);
  if (open) document.querySelector(".switcher-menu .menu-item.on")?.focus();
}

/** `force` rebuilds an open switcher menu, which a status refresh leaves alone so it keeps keyboard focus. */
function renderChrome(force = false) {
  const space = selected();
  const section = SECTIONS.find((s) => s.id === ui.section);
  const inSpace = ui.section === "spaces" && space;
  if (!inSpace) ui.switcherOpen = false;
  else if (ui.switcherOpen && !force) return;
  $("crumbs").replaceChildren(...(inSpace ? [switcher(space)] : [h("span", {}, section.label)]));
  const page = inSpace && showsStream(live) && live.spaceId === space.id ? live.page : null;
  const [hostPart, pathPart] = urlParts(page?.url);
  $("mh-right").replaceChildren(page ? h("span", { class: "mh-url", title: page.url }, hostPart, h("b", {}, pathPart)) : "");
}

const PAGES = { spaces: renderSpaces, sites: renderSites, agents: renderAgents, settings: renderSettings };

function render() {
  renderNav();
  renderSideSpaces();
  renderBrowserCard();
  renderChrome();
  const page = $("page");
  page.dataset.section = ui.section;
  PAGES[ui.section](page);
}

/** Ticks the clocks in place so buttons under the pointer are not rebuilt every second. */
function renderClocks() {
  if (!ui.view) return;
  const now = Date.now();
  for (const s of sidebarSpaces(ui.view, now)) {
    for (const el of document.querySelectorAll(`[data-space-time="${s.id}"]`)) if (s.time) el.textContent = s.time;
  }
  const space = selected();
  const pill = $("pill-text");
  if (space && pill) pill.textContent = spaceDetail(space, now).pill;
}

// ---------- input ----------

/** Arrow keys walk the spaces list, unless focus is somewhere that scrolls or types. */
function moveSelection(step) {
  const focus = document.activeElement;
  if (focus?.closest(".menu")) return moveInMenu(focus.closest(".menu"), step);
  if (ui.section !== "spaces" || !(focus === document.body || focus?.classList.contains("side-space"))) return;
  const order = ui.view ? sidebarSpaces(ui.view, Date.now()) : [];
  const i = order.findIndex((s) => s.id === ui.selectedId);
  const next = order[Math.min(order.length - 1, Math.max(0, i + step))];
  if (next) select(next.id);
}

function moveInMenu(menu, step) {
  const items = [...menu.querySelectorAll(".menu-item:not(:disabled)")];
  const i = items.indexOf(document.activeElement);
  items[Math.min(items.length - 1, Math.max(0, i + step))]?.focus();
}

function escape() {
  if (ui.switcherOpen) return setSwitcher(false);
  if (live.popup && live.popup.kind !== "dialog") dismissPopup();
}

function onSelected(fn) {
  return () => {
    const space = selected();
    if (ui.section === "spaces" && space) fn(spaceDetail(space, Date.now()));
  };
}

/** What each of Baton's shortcuts (live-input.js SHORTCUTS) does. */
const SHORTCUT_ACTIONS = {
  handoff: onSelected((d) => d.handoff && act(d.id, d.handoff.action)),
  stop: onSelected((d) => d.canStop && act(d.id, "stop")),
  show: onSelected((d) => d.canShow && act(d.id, "show")),
  timeline: onSelected(() => toggleTimeline()),
  sidebar: () => setSidebar(!ui.sideCollapsed),
  close: () => shell.closeWindow(),
  quit: () => shell.quit(),
  settings: () => go("settings"),
  ...Object.fromEntries(SECTIONS.map((s) => [`section-${s.key}`, () => go(s.id)])),
};

const KEYS = {
  ArrowUp: () => moveSelection(-1),
  ArrowDown: () => moveSelection(1),
  Escape: escape,
};

window.addEventListener("keydown", (e) => {
  const combo = shortcutCombo(e);
  const run = SHORTCUT_ACTIONS[SHORTCUTS[combo]] ?? KEYS[combo];
  if (run) {
    e.preventDefault();
    run();
  }
});

document.addEventListener("mousedown", (e) => {
  if (ui.switcherOpen && !e.target.closest(".switcher")) setSwitcher(false);
  if (live.popup && live.popup.kind !== "dialog" && !e.target.closest(".live-pop") && e.target !== stage.canvas) dismissPopup();
});
window.addEventListener("mousemove", onWindowMove, true);
window.addEventListener("mouseup", onWindowUp, true);
stage.tools.addEventListener("mouseleave", wake);
$("side-toggle").addEventListener("click", () => setSidebar(!ui.sideCollapsed));
/** A move to a display with another pixel ratio resizes the backing store and tells the live process. */
function watchPixelRatio() {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
    "change",
    () => {
      sizeCanvas();
      sendView();
      watchPixelRatio();
    },
    { once: true },
  );
}
watchPixelRatio();

document.addEventListener("visibilitychange", schedule);
window.__TAURI__.event.listen("main-visible", (e) => {
  ui.shown = e.payload === true;
  schedule();
});
window.__TAURI__.event.listen("space-watch", (e) => onWatch(e.payload));
/** A download's next percent moves the meter in place, so it glides and focus stays where it was. */
function setSettingsProgress(progress) {
  const row = document.querySelector(".setting-progress");
  if (!row || progress == null) return false;
  row.querySelector(".num").textContent = `${progress}%`;
  row.querySelector(".meter").setAttribute("aria-valuenow", String(progress));
  row.querySelector(".meter-fill").style.setProperty("--value", `${progress}%`);
  return true;
}

const onUpdate = (snapshot) => {
  const before = ui.update;
  ui.update = snapshot;
  if (ui.section !== "settings") return;
  if (before?.phase === "downloading" && snapshot.phase === "downloading" && setSettingsProgress(settingsUpdate(snapshot).progress)) return;
  renderSettings($("page"));
};
shell.onUpdate(onUpdate);
shell.updateState().then((snapshot) => ui.update ?? onUpdate(snapshot));
window.__TAURI__.event.listen("main-select", ({ payload: { space, section } }) => {
  if (space == null) return go(section);
  if (ui.section !== "spaces") go("spaces");
  select(space);
});

const params = new URLSearchParams(location.search);
if (Number(params.get("space"))) ui.selectedId = Number(params.get("space"));
if (SECTIONS.some((s) => s.id === params.get("section"))) ui.section = params.get("section");
if (ui.section === "agents") loadAgents();
renderSidebarState();
render();
schedule();
