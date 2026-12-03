// Pure mapping from the shell's update snapshot (update.rs Snapshot) to what the popover footer and the
// Settings page show.

/**
 * @typedef {{ current: string, automatic: boolean } & (
 *   { phase: "idle" | "checking" | "up-to-date" } |
 *   { phase: "available" | "installing", version: string } |
 *   { phase: "downloading", version: string, received: number, total: number | null } |
 *   { phase: "failed", retry: "check" | "update", version: string | null, message: string }
 * )} UpdateSnapshot
 * @typedef {{ kind: "check" | "install", label: string, primary?: boolean, disabled?: boolean }} UpdateAction
 */

/** Whole percent of the download, or null while the size is unknown. */
export function percent(received, total) {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(received)) return null;
  return Math.min(100, Math.max(0, Math.floor((received * 100) / total)));
}

const UPDATE = /** @type {UpdateAction} */ ({ kind: "install", label: "Update" });

/**
 * The popover's footer row, or null: it speaks only when there is an update to act on or one under way.
 * @param {UpdateSnapshot | null} s
 */
export function popoverUpdate(s) {
  switch (s?.phase) {
    case "available":
      return { tone: "ready", line: `Baton ${s.version} is available`, action: UPDATE };
    case "downloading":
      return { tone: "busy", line: `Downloading Baton ${s.version}…`, progress: percent(s.received, s.total) };
    case "installing":
      return { tone: "busy", line: `Installing Baton ${s.version}…`, spinner: true };
    case "failed":
      return s.retry === "update" ? { tone: "danger", line: `Baton ${s.version} didn't install`, detail: s.message, action: { kind: "install", label: "Retry" } } : null;
    default:
      return null;
  }
}

/** Settings' Updates panel. @param {UpdateSnapshot} s */
export function settingsUpdate(s) {
  const check = /** @type {UpdateAction} */ ({ kind: "check", label: "Check now" });
  switch (s.phase) {
    case "checking":
      return { text: "Checking for updates…", busy: true, action: { ...check, disabled: true } };
    case "up-to-date":
      return { text: `Baton is up to date (${s.current}).`, action: check };
    case "available":
      return { text: `Baton ${s.version} is available. You have ${s.current}.`, action: { ...UPDATE, primary: true } };
    case "downloading":
      return { text: `Downloading Baton ${s.version}…`, progress: percent(s.received, s.total), action: { ...UPDATE, disabled: true } };
    case "installing":
      return { text: `Installing Baton ${s.version}. Baton reopens when it's done.`, busy: true, action: { ...UPDATE, disabled: true } };
    case "failed":
      return s.retry === "update"
        ? { text: `Baton ${s.version} didn't install. You have ${s.current}.`, error: s.message, action: { kind: "install", label: "Retry" } }
        : { text: `You have Baton ${s.current}.`, error: s.message, action: { kind: "check", label: "Retry" } };
    default:
      return { text: `You have Baton ${s.current}.`, action: check };
  }
}
