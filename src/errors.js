// @ts-check
// Every failure baton reports on purpose is a BatonError: a stable code for `--json` callers (the app)
// and the exit code agents already know.

export const EXIT = { ok: 0, scriptError: 1, usage: 2, browserUnavailable: 3, spaceBusy: 4, userControl: 5 };

const EXIT_OF = /** @type {const} */ ({
  error: EXIT.scriptError,
  "not-found": EXIT.scriptError,
  "navigation-refused": EXIT.scriptError,
  "effect-unknown": EXIT.scriptError,
  // Nothing was sent: fix the selector and try again.
  "not-actionable": EXIT.scriptError,
  "page-busy": EXIT.scriptError,
  usage: EXIT.usage,
  "import-refused": EXIT.usage,
  "browser-unavailable": EXIT.browserUnavailable,
  "browser-closed": EXIT.browserUnavailable,
  "space-busy": EXIT.spaceBusy,
  "user-control": EXIT.userControl,
  stopped: EXIT.userControl,
  // The space stays the user's after a timed-out help request, so the agent stops as for a take-over.
  "help-timeout": EXIT.userControl,
});
/** @typedef {keyof typeof EXIT_OF} ErrorCode */

export class BatonError extends Error {
  /** @param {ErrorCode} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
    this.exit = EXIT_OF[code];
  }
}

/** @param {unknown} e @returns {BatonError} */
export function asBatonError(e) {
  if (e instanceof BatonError) return e;
  if (String(/** @type {any} */ (e)?.code).startsWith("ERR_PARSE_ARGS")) return new BatonError("usage", /** @type {Error} */ (e).message);
  return new BatonError("error", e instanceof Error ? e.message : String(e));
}

/** @param {unknown} e */
export function errorJson(e) {
  const { code, message } = asBatonError(e);
  return { error: { code, message } };
}
