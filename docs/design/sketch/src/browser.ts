// Chrome lifecycle for the one shared agent browser. No daemon: the Chrome process *is* the shared server,
// and its CDP endpoint is the only shared mutable thing every `ownb run` touches.
//
// Focus discipline (measured on this machine, see measurements.md):
//  - `open -g -n -a "Google Chrome" --args ... about:blank` STILL raised Chrome (frontmost: ghostty -> Google Chrome).
//  - Adding --no-startup-window: Chrome starts with zero windows, frontmost stays ghostty.
//  - Target.createTarget({ newWindow: true, background: true }) on that browser: frontmost stays ghostty,
//    and Playwright fill/click/screenshot in that window work (document.hasFocus() true via focus emulation).
//  - Target.createTarget({ background: true }) without newWindow lands in Chrome's last-active window (not ours to pick).
//  - window.open() with a user gesture opened a tab in the right window but RAISED Chrome. Never used.
// So: launch windowless, and every page ownb creates is its own background window.

export const CHROME_BINARY = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/** Flags are policy, not options. Each one is here for a measured or documented reason. */
export const LAUNCH_ARGS = (userDataDir: string, port: number): readonly string[] => [
  `--user-data-dir=${userDataDir}`, // Chrome 136+ refuses remote debugging on the default dir
  `--remote-debugging-port=${port}`, // binds 127.0.0.1 only
  "--no-first-run",
  "--no-default-browser-check",
  "--no-startup-window", // measured: the only launch that did not steal focus
  "--disable-backgrounding-occluded-windows", // agent windows sit behind the user's apps; keep rAF/timers alive
  "--disable-renderer-backgrounding",
  "--disable-background-timer-throttling",
  // Privacy: Google Chrome's own telemetry follows the profile's settings. The agent profile is fresh, so
  // ensureRunning() seeds Local State with metrics reporting off before first launch (see open question).
];

export interface Endpoint {
  readonly port: number;
  readonly browserWsUrl: string; // ws://127.0.0.1:<port>/devtools/browser/<guid>
  readonly pid: number; // main Chrome process whose argv contains our --user-data-dir
}

export type BrowserStatus =
  | { readonly state: "stopped" }
  | {
      readonly state: "running";
      readonly endpoint: Endpoint;
      readonly windows: number;
      readonly pages: number;
      readonly chromeRssMB: number; // sum over processes with our user-data-dir (overcounts shared pages)
    }
  /** Port answers but no process with our user-data-dir owns it: never attach, never kill. */
  | { readonly state: "port-conflict"; readonly port: number };

/**
 * Idempotent. Truth is the process table (pgrep -f -- --user-data-dir=<ours>) plus a live /json/version;
 * there is no pid file to go stale. If running, returns the endpoint. If stopped, launches with
 * `open -g -n -a "Google Chrome" --args ...LAUNCH_ARGS` and polls /json/version (measured 253 ms to ready).
 * Two concurrent callers may both launch: Chrome's ProcessSingleton on the user-data-dir makes the
 * second launch hand off and exit, so both converge on the one instance.
 */
export async function ensureRunning(): Promise<Endpoint> {
  throw new Error("not implemented");
}

/** Browser.close over CDP, then wait for the pid to exit; SIGTERM only our pid as a fallback. Idempotent. */
export async function stop(): Promise<"stopped" | "was-not-running"> {
  throw new Error("not implemented");
}

export async function status(): Promise<BrowserStatus> {
  throw new Error("not implemented");
}

export async function isRunning(): Promise<boolean> {
  throw new Error("not implemented");
}
