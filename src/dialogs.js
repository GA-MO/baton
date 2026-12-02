// @ts-check
// Baton's replacement for Chrome's JS dialogs on agent pages, shared by the run (src/runtime.js) and the
// live view (src/live.js). Each client that binds a page registers DIALOG_SHIM and intercepts
// DIALOG_URL with Fetch. Chrome offers a paused request to the most recently attached session first,
// and Fetch.continueRequest hands it to the next one (measured, Chrome 155), so the two clients split
// the work by the control file: while the user holds the space, the live view answers and the run
// passes; otherwise the run answers and the live view passes.

/**
 * Where agent pages send alert(), confirm() and prompt(). Chrome's own dialog asks macOS to activate
 * Chrome (measured: once the agent Chrome had been in front, an alert in an agent window brought it
 * to the front, with or without a run connected), so on agent pages the three functions are replaced
 * by a synchronous request to this address, which blocks the page as a dialog does. The run answers
 * it through Fetch interception when the agent accepts or dismisses, and the live view when the user does.
 *
 * `attached` says whether a run is bound to the page: binding sets it, and the run's end clears it.
 * While attached, a request the page refuses to send (a Content-Security-Policy connect-src, a
 * Permissions-Policy that forbids synchronous XHR) falls back to Chrome's own function, captured
 * before the first replacement, so Playwright still reports the dialog; that one may bring Chrome
 * forward, but the agent never gets an answer it did not give. With no run attached, the page carries
 * on as Chrome does for a dialog in a background tab: alert returns, confirm returns false, prompt
 * returns null. A run that crashed leaves `attached` set, and its pages use Chrome's dialogs until the
 * next run binds them.
 */
export const DIALOG_URL = "https://baton-dialog.invalid/";
const DIALOG_STATE = 'Symbol.for("baton.dialogs")';
export const DIALOG_SHIM = `(() => {
  const key = ${DIALOG_STATE};
  const state = (window[key] ??= { native: { alert: window.alert, confirm: window.confirm, prompt: window.prompt } });
  state.attached = true;
  // A child frame follows the top document, which is the one the run clears when it ends.
  const attached = () => {
    try {
      if (top[key]) return top[key].attached;
    } catch {}
    return state.attached;
  };
  const ask = (type, message, defaultValue, native) => {
    if (!attached()) return { accept: false };
    try {
      const x = new XMLHttpRequest();
      x.open("POST", ${JSON.stringify(DIALOG_URL)}, false);
      x.send(JSON.stringify({ type, message: String(message ?? ""), defaultValue: defaultValue === undefined ? "" : String(defaultValue) }));
      return JSON.parse(x.responseText);
    } catch {
      return { native: native() };
    }
  };
  const own = (name, fn) => Object.defineProperty(window, name, { value: fn, writable: true, configurable: true });
  own("alert", function alert(message) { ask("alert", message, undefined, () => state.native.alert.call(window, message)); });
  own("confirm", function confirm(message) {
    const r = ask("confirm", message, undefined, () => state.native.confirm.call(window, message));
    return "native" in r ? r.native : r.accept === true;
  });
  own("prompt", function prompt(message, defaultValue) {
    const r = ask("prompt", message, defaultValue, () => state.native.prompt.call(window, message, defaultValue));
    return "native" in r ? r.native : r.accept ? String(r.text ?? defaultValue ?? "") : null;
  });
})();`;
/** Run by the live view when a run's end cleared `attached` while the live view still answers. */
export const DIALOG_ATTACH = `void (window[${DIALOG_STATE}] && (window[${DIALOG_STATE}].attached = true))`;
/** Run in each bound page as the run ends, so the page knows no run will answer its dialogs. */
export const DIALOG_DETACH = `void (window[${DIALOG_STATE}] && (window[${DIALOG_STATE}].attached = false))`;

const UNLOAD_STATE = 'Symbol.for("baton.unload")';
/**
 * Pages the agent opened leave without asking "Leave site?". That dialog cannot go through
 * DIALOG_URL, since Chrome refuses a synchronous request while a page unloads, and once no run is
 * attached it blocks the page and every later run's connect with it (measured, Chrome 158: a dirty
 * form that reloaded itself after the run held each new run at connectOverCDP until its tab was
 * closed). So while `quiet`, what a page does in beforeunload to ask is dropped: preventDefault(),
 * returnValue, and a value returned from onbeforeunload.
 */
export const UNLOAD_SHIM = `(() => {
  const key = ${UNLOAD_STATE};
  if (window[key]) return void (window[key].quiet = true);
  const state = (window[key] = { quiet: true });
  const quiet = () => {
    try {
      if (top[key]) return top[key].quiet;
    } catch {}
    return state.quiet;
  };
  const proto = BeforeUnloadEvent.prototype;
  const cancel = Event.prototype.preventDefault;
  Object.defineProperty(proto, "preventDefault", {
    value: function preventDefault() { if (!quiet()) cancel.call(this); },
    writable: true,
    configurable: true,
  });
  const returnValue = Object.getOwnPropertyDescriptor(proto, "returnValue");
  Object.defineProperty(proto, "returnValue", { ...returnValue, set(v) { if (!quiet()) returnValue.set.call(this, v); } });
  const handler = Object.getOwnPropertyDescriptor(window, "onbeforeunload");
  const wrapped = new WeakSet();
  // At the target, capture listeners run before the onbeforeunload handler, whenever it was set.
  addEventListener("beforeunload", () => {
    const fn = handler.get.call(window);
    if (typeof fn !== "function" || wrapped.has(fn)) return;
    const silent = function (e) { const r = fn.call(this, e); return quiet() ? undefined : r; };
    wrapped.add(silent);
    handler.set.call(window, silent);
  }, true);
})();`;
/** Run in a page that goes back to the user, so it asks before it is left again. */
export const UNLOAD_RESTORE = `void (window[${UNLOAD_STATE}] && (window[${UNLOAD_STATE}].quiet = false))`;

/** @typedef {{ type: "alert" | "confirm" | "prompt", message: string, defaultValue: string }} DialogRequest */

/** What the page asked, from the body DIALOG_SHIM posts. Page data, so nothing in it is trusted. @param {string | undefined} postData @returns {DialogRequest} */
export function parseDialogRequest(postData) {
  /** @type {{ type?: unknown, message?: unknown, defaultValue?: unknown }} */
  let ask = {};
  try {
    ask = JSON.parse(postData ?? "{}") ?? {};
  } catch {}
  const type = ask.type === "confirm" || ask.type === "prompt" ? ask.type : "alert";
  return { type, message: String(ask.message ?? ""), defaultValue: String(ask.defaultValue ?? "") };
}

/** Fetch.fulfillRequest parameters that answer a dialog request. @param {string} requestId @param {{ accept: boolean, text?: string }} answer */
export function dialogFulfill(requestId, answer) {
  return {
    requestId,
    responseCode: 200,
    responseHeaders: [
      { name: "Content-Type", value: "application/json" },
      { name: "Access-Control-Allow-Origin", value: "*" },
    ],
    body: Buffer.from(JSON.stringify(answer)).toString("base64"),
  };
}
