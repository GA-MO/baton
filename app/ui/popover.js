import { cli, h, icon, meter, shell } from "./lib/cli.js";
import { actionArgs, statusView, waitingTransitions } from "./lib/status-view.js";
import { popoverView } from "./lib/popover-view.js";
import { popoverUpdate } from "./lib/update-view.js";

const OPEN_POLL_MS = 2000;
const BACKGROUND_POLL_MS = 5000;

const $ = (id) => document.getElementById(id);
let model = null;
/** What the user has open in the popover itself: a … menu (by space id) and a stop confirm. */
const ui = { menu: null, confirm: null };
let lastStates = null;
let lastRunningCount = -1;
let onboardingOffered = false;
let timer = null;
let inFlight = false;
let fittedHeight = 0;
let update = null;

function moreButton(space) {
  const open = ui.menu === space.id;
  return h(
    "button",
    {
      class: "more",
      "data-key": `more-${space.id}`,
      "aria-label": `More for ${space.name}`,
      "aria-haspopup": "menu",
      "aria-expanded": String(open),
      onclick: () => toggleMenu(space.id, `menu-${space.id}-show`),
    },
    icon("i-more", "more-icon"),
  );
}

function spaceMenu(space) {
  if (ui.menu !== space.id) return null;
  return h(
    "div",
    { class: "menu context-menu glass glass-blur", role: "menu", "aria-label": space.name, "data-anchor": `more-${space.id}` },
    space.menu.flatMap((item) => [
      item.confirm && h("hr", { class: "sep" }),
      h(
        "button",
        {
          class: `menu-item${item.confirm ? " menu-item--danger" : ""}`,
          role: "menuitem",
          "data-key": `menu-${space.id}-${item.action}`,
          onclick: () => (item.confirm ? openConfirm(space.id) : act(space.id, item.action)),
        },
        item.label,
      ),
    ]),
  );
}

function stopConfirm(space) {
  if (ui.confirm !== space.id) return null;
  return h(
    "div",
    { class: "confirm", role: "alertdialog", "aria-label": `Stop ${space.name}?` },
    h("p", { class: "confirm-title" }, `Stop “${space.name}”?`),
    h("p", { class: "confirm-text" }, `${space.agent} stops and the task's pages close. This can't be undone.`),
    h(
      "div",
      { class: "confirm-actions" },
      h("button", { class: "btn", "data-key": `cancel-${space.id}`, onclick: () => closeConfirm(space.id) }, "Cancel"),
      h("button", { class: "btn btn--danger", "data-key": `stop-${space.id}`, onclick: () => act(space.id, "stop") }, "Stop task"),
    ),
  );
}

const statusMark = (space) => h("span", { class: `status status--${space.kind}`, role: "img", "aria-label": space.word });

/** A space that needs the user: a view item, like a menu's toggle row, so it has no highlight of its own. */
function renderAttention(space) {
  const push = (spec, cls) => h("button", { class: cls, "data-key": `${spec.action}-${space.id}`, "data-nav": true, onclick: () => act(space.id, spec.action) }, spec.label);
  return [
    h(
      "section",
      { class: `item item--needs${ui.menu === space.id ? " item--open" : ""}`, "data-space": space.id, "aria-label": `${space.name}: ${space.line}` },
      statusMark(space),
      h("h2", { class: "item-name" }, space.name),
      h("span", { class: "item-age num" }, space.age ?? ""),
      h("p", { class: "item-line" }, space.line),
      h("div", { class: "item-buttons" }, push(space.primary, "cta"), push(space.secondary, "btn")),
      moreButton(space),
      spaceMenu(space),
    ),
    stopConfirm(space),
  ];
}

/** Any other space: a two-line menu item that opens it in Baton, with Take over on hover or focus. */
function renderOther(space) {
  const { quick } = space;
  return [
    h(
      "div",
      { class: `item item--row item--${space.kind}${space.kind === "running" ? " alive" : ""}${ui.menu === space.id ? " item--open" : ""}`, "data-space": space.id },
      statusMark(space),
      h(
        "button",
        { class: "item-main", title: "Open in Baton", "data-key": `name-${space.id}`, "data-nav": true, onclick: () => act(space.id, "open") },
        h("span", { class: "item-name" }, space.name),
        h("span", { class: "item-line" }, space.line),
      ),
      h(
        "span",
        { class: "item-trail" },
        space.busy ? h("span", { class: "spinner", role: "img", "aria-label": "Stopping" }) : h("span", { class: "item-age num" }, space.age ?? ""),
        quick &&
          h(
            "button",
            { class: "quick btn", "data-key": `${quick.action}-${space.id}`, onclick: () => act(space.id, quick.action) },
            quick.label,
            quick.kbd && h("kbd", {}, quick.kbd),
          ),
      ),
      space.menu.length > 0 && moreButton(space),
      spaceMenu(space),
    ),
    stopConfirm(space),
  ];
}

/** Moves the percent and the meter of a row already on screen, so the fill glides instead of the row being rebuilt. */
function setProgress(row, progress) {
  row.querySelector(".update-pct").textContent = `${progress}%`;
  row.querySelector(".meter").setAttribute("aria-valuenow", String(progress));
  row.querySelector(".meter-fill").style.setProperty("--value", `${progress}%`);
}

/** The footer's update row: an available update with Update, a download's progress, or a failed install with Retry. */
function renderUpdate() {
  const view = popoverUpdate(update);
  const rowWithoutProgress = view && JSON.stringify([view.tone, view.line, view.action?.label, view.detail, view.spinner, view.progress != null]);
  const shown = $("update").firstElementChild;
  if (rowWithoutProgress && shown?.dataset.row === rowWithoutProgress) {
    if (view.progress != null) setProgress(shown, view.progress);
    return;
  }
  const row =
    view &&
    h(
      "section",
      { class: `update update--${view.tone}${shown ? "" : " update--enter"}`, "data-row": rowWithoutProgress, "aria-live": "polite" },
      h(
        "div",
        { class: "update-head" },
        view.spinner && h("span", { class: "spinner update-spinner", role: "img", "aria-label": "Installing" }),
        h("p", { class: "update-line" }, view.line),
        view.progress != null && h("span", { class: "update-pct num" }, `${view.progress}%`),
        view.action && h("button", { class: "btn update-btn", "data-key": "update", "data-nav": true, onclick: () => shell.installUpdate().catch(renderError) }, view.action.label),
      ),
      view.progress != null && meter(view.progress),
      view.detail && h("p", { class: "update-detail" }, view.detail),
    );
  $("update").replaceChildren(...(row ? [row, h("hr", { class: "sep" })] : []));
  fit();
}

function render() {
  const m = model;
  const focused = document.activeElement?.dataset?.key;
  $("error").hidden = true;
  $("count").textContent = m.count ?? "";
  $("count").classList.toggle("popover-count--needs", m.attention.length > 0);
  $("attention").replaceChildren(...m.attention.flatMap(renderAttention).filter(Boolean));
  $("list-sep").hidden = m.attention.length === 0 || m.others.length === 0;
  $("others").replaceChildren(...m.others.flatMap(renderOther).filter(Boolean));
  $("empty").hidden = !m.empty;
  placeMenus();
  fit();
  if (focused) document.querySelector(`[data-key="${focused}"]`)?.focus();
}

/** A … menu opens below its button, over the footer if need be, or above it when the window would cut it. */
function placeMenus() {
  for (const menu of document.querySelectorAll(".context-menu")) {
    const anchor = document.querySelector(`[data-key="${menu.dataset.anchor}"]`).getBoundingClientRect();
    const floor = window.innerHeight - 4;
    const below = anchor.bottom + 2;
    const top = below + menu.offsetHeight > floor ? anchor.top - 2 - menu.offsetHeight : below;
    menu.style.setProperty("top", `${Math.max(4, top)}px`);
    menu.style.setProperty("right", `${document.documentElement.clientWidth - anchor.right}px`);
  }
}

/** Asks the shell for the height the content wants, as a menu fits its items; the list scrolls past the cap. */
function fit() {
  const height = Math.ceil($("popover").offsetHeight - $("list").clientHeight + $("list-inner").offsetHeight);
  if (height === fittedHeight) return;
  fittedHeight = height;
  shell.fitPopover(height).catch(renderError);
}

function repaint(focusKey) {
  if (model) render();
  if (focusKey) document.querySelector(`[data-key="${focusKey}"]`)?.focus();
}

function toggleMenu(menu, firstKey) {
  ui.menu = ui.menu === menu ? null : menu;
  ui.confirm = null;
  repaint(ui.menu === null ? null : firstKey);
}

function openConfirm(id) {
  ui.menu = null;
  ui.confirm = id;
  repaint(`cancel-${id}`);
}

function closeConfirm(id) {
  ui.confirm = null;
  repaint(`more-${id}`);
}

function renderError(error) {
  $("error").textContent = error.message;
  $("error").hidden = false;
}

async function refresh() {
  const status = await cli(["status", "--json"]);
  const view = statusView(status);
  model = popoverView(view, Date.now());
  const ids = new Set(view.spaces.map((s) => s.id));
  if (!ids.has(ui.menu)) ui.menu = null;
  if (!ids.has(ui.confirm)) ui.confirm = null;
  render();
  if (view.runningCount !== lastRunningCount) {
    lastRunningCount = view.runningCount;
    await shell.setRunningCount(view.runningCount);
  }
  const { entered, states } = waitingTransitions(lastStates, view.spaces);
  lastStates = states;
  for (const space of entered) {
    await shell.notify(`${space.name} needs you`, "The agent handed this task to you. Open Baton to return it to the agent or stop it.");
  }
  if (!onboardingOffered && status.imported === null) {
    onboardingOffered = true;
    await shell.openOnboarding("import");
  }
}

async function tick() {
  clearTimeout(timer);
  if (inFlight) return;
  inFlight = true;
  try {
    await refresh();
  } catch (error) {
    renderError(error);
  } finally {
    inFlight = false;
    timer = setTimeout(tick, document.hasFocus() ? OPEN_POLL_MS : BACKGROUND_POLL_MS);
  }
}

/** `open` selects the space in Baton's window; every other action is `baton space <id> <action>`. */
async function act(id, action) {
  ui.menu = null;
  ui.confirm = null;
  try {
    if (action === "open") await shell.openMain(id);
    else {
      if (action === "show") await shell.closePopover();
      await cli(actionArgs(id, action));
    }
  } catch (error) {
    // The space finished between the last poll and the click; the refresh drops it.
    if (error.code !== "not-found") renderError(error);
  }
  tick();
}

/** ⌘T takes over the running task the user is on, or the first running one. */
function takeOverTarget() {
  const running = model?.others.filter((r) => r.kind === "running") ?? [];
  const on = Number(document.activeElement?.closest("[data-space]")?.dataset.space);
  return running.find((r) => r.id === on) ?? running[0];
}

/** Escape closes the innermost thing open: the stop confirm, then a … menu, then the popover. */
function escape() {
  if (ui.confirm !== null) return closeConfirm(ui.confirm);
  if (ui.menu !== null) {
    const back = `more-${ui.menu}`;
    ui.menu = null;
    return repaint(back);
  }
  shell.closePopover();
}

/** Arrows walk a … menu while one is open, else every item in the popover, top to bottom, as in a menu. */
function moveFocus(step) {
  const scope = document.querySelector(".context-menu");
  const items = [...(scope ?? document).querySelectorAll(scope ? ".menu-item" : "[data-nav]")].filter((el) => !el.disabled && el.offsetParent !== null);
  if (items.length === 0) return false;
  const at = items.indexOf(document.activeElement);
  const next = at === -1 ? (step > 0 ? 0 : items.length - 1) : (at + step + items.length) % items.length;
  items[next].focus();
  return true;
}

const KEYS = {
  Escape: escape,
  ArrowDown: () => moveFocus(1),
  ArrowUp: () => moveFocus(-1),
  "meta+q": () => shell.quit(),
  "meta+o": () => shell.openMain(),
  "meta+,": () => shell.openSettings(),
  "meta+t": () => {
    const space = takeOverTarget();
    if (space) act(space.id, "takeover");
  },
};

$("open-main").addEventListener("click", () => shell.openMain());
$("settings").addEventListener("click", () => shell.openSettings());
$("quit").addEventListener("click", () => shell.quit());
$("list").addEventListener("scroll", () => {
  if (ui.menu !== null) toggleMenu(ui.menu);
});
$("list").addEventListener("contextmenu", (e) => {
  const id = Number(e.target.closest("[data-space]")?.dataset.space);
  if (!model || ![...model.attention, ...model.others].some((s) => s.id === id && s.menu.length > 0)) return;
  e.preventDefault();
  if (ui.menu !== id) toggleMenu(id, `menu-${id}-show`);
});
document.addEventListener("pointerdown", (e) => {
  if (ui.menu === null || e.button === 2 || e.target.closest(".menu, [aria-haspopup]")) return;
  ui.menu = null;
  repaint();
});
window.addEventListener("focus", tick);
window.addEventListener("keydown", (e) => {
  const run = KEYS[e.metaKey ? `meta+${e.key.toLowerCase()}` : e.key];
  if (run && run() !== false) e.preventDefault();
});

tick();
shell.onUpdate((snapshot) => {
  update = snapshot;
  renderUpdate();
});
shell.updateState().then((snapshot) => {
  update ??= snapshot;
  renderUpdate();
}, renderError);
