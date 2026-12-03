// The one place the UI reaches the Rust side. Every CLI result is parsed here,
// so the rest of the UI sees either contract-shaped JSON or a CliError.

// Resolved per call so node:test can import this module's pure parts.
const invoke = (command, args) => window.__TAURI__.core.invoke(command, args);

/** @typedef {"needs-full-disk-access" | "generic"} ErrorKind */

const DENIED = /\b(EPERM|EACCES)\b|operation not permitted/i;
const CHROME_DIR = /\/Library\/Application Support\/Google\/Chrome(?=[/'"]|$)/;

/**
 * macOS keeps another app's data from Baton until the user grants it Full
 * Disk Access, and the CLI reports that as a plain EPERM on Chrome's folder.
 * @returns {ErrorKind}
 */
export function errorKind(message) {
  return DENIED.test(message) && CHROME_DIR.test(message) ? "needs-full-disk-access" : "generic";
}

export class CliError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.kind = errorKind(message);
  }
}

function parse(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}

/** Runs the bundled CLI with `args` as an argument array (never a shell string). */
export async function cli(args) {
  const { code, stdout, stderr } = await invoke("run_cli", { args });
  const body = parse(stdout);
  if (code === 0 && !body?.error) return body ?? null;
  const message = body?.error?.message ?? (stderr.trim() || stdout.trim() || `exited with code ${code}`);
  throw new CliError(body?.error?.code ?? code, message);
}

/**
 * The socket URL from `live_space`'s line: `{ "port", "token" }` on success, the CLI's
 * `{ "error" }` otherwise.
 */
export function liveEndpoint(line) {
  const body = parse(line);
  if (body?.error) throw new CliError(body.error.code, body.error.message);
  if (!Number.isInteger(body?.port) || !/^[0-9a-f]{64}$/.test(body?.token ?? "")) throw new CliError("generic", `The live view did not start: ${line}`);
  return `ws://127.0.0.1:${body.port}/?token=${body.token}`;
}

export const shell = {
  setRunningCount: (count) => invoke("set_running_count", { count }),
  notify: (title, body) => invoke("notify", { title, body }),
  openOnboarding: (start) => invoke("open_onboarding", { start }),
  /** `space` selects that space in the window; the shell hides the popover once the window is key. */
  openMain: (space = null) => invoke("open_main_window", { space, section: null }),
  openSettings: () => invoke("open_main_window", { space: null, section: "settings" }),
  closePopover: () => invoke("close_popover"),
  /** Sizes the popover to its content's height; the shell clamps it and keeps the top under the tray icon. */
  fitPopover: (height) => invoke("fit_popover", { height }),
  /** Follows a space with one `baton space <id> watch`; its lines arrive as "space-watch" events. */
  watchSpace: (id) => invoke("watch_space", { id }),
  unwatchSpace: () => invoke("unwatch_space"),
  /** Starts `baton space <id> live`, ending the previous one; resolves to its first line, for liveEndpoint. */
  liveSpace: (id) => invoke("live_space", { id }),
  unliveSpace: () => invoke("unlive_space"),
  /** Focus back to the window after a popup, only if it lost focus just now; the shell decides. */
  reclaimFocus: () => invoke("reclaim_focus"),
  /** Baton's own open panel for the page's file chooser; resolves to a path, paths, or null. */
  pickFiles: (multiple) => invoke("plugin:dialog|open", { options: { multiple, directory: false } }),
  closeWindow: () => window.__TAURI__.window.getCurrentWindow().close(),
  quit: () => invoke("quit"),
  relaunch: () => invoke("relaunch"),
  openFullDiskAccessSettings: () => invoke("open_full_disk_access_settings"),
  /** The updater's snapshot now; `onUpdate` calls back with every later one. */
  updateState: () => invoke("update_state"),
  onUpdate: (handler) => window.__TAURI__.event.listen("update-state", (e) => handler(e.payload)),
  checkForUpdates: () => invoke("check_for_updates"),
  /** Downloads, verifies and installs the available update, then Baton reopens as the new version. */
  installUpdate: () => invoke("install_update"),
  /** Resolves to the new snapshot; rejects with a message when the setting cannot be saved. */
  setAutomaticUpdates: (on) => invoke("set_automatic_updates", { on }),
};

/** A recessed track with a lit fill, for a download's progress. */
export function meter(value) {
  return h("div", { class: "meter", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(value) }, h("div", { class: "meter-fill", style: { "--value": `${value}%` } }));
}

const SVG = "http://www.w3.org/2000/svg";

/** An icon from sprite.svg. `label` makes it an image for screen readers; without it, it is decoration. */
export function icon(id, className, label) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", className);
  if (label) {
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", label);
  } else svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG, "use");
  use.setAttribute("href", `sprite.svg#${id}`);
  svg.append(use);
  return svg;
}

/** Tiny element builder; text always goes through textContent. */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value == null) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = value;
    // CSSOM, not a style attribute: the CSP blocks inline style attributes.
    else if (key === "style") for (const [prop, v] of Object.entries(value)) el.style.setProperty(prop, v);
    else if (value === true) el.setAttribute(key, "");
    else el.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}
