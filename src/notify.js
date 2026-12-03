// @ts-check
// osascript is the one sender every Mac has without an app bundle; macOS lists its notifications under
// Script Editor.

import { spawn } from "node:child_process";

/** @typedef {{ title: string, subtitle: string, message: string }} Notification */

const MESSAGE_MAX = 300;
const SCRIPT = ["on run argv", "display notification (item 3 of argv) with title (item 1 of argv) subtitle (item 2 of argv)", "end run"];

/**
 * @param {{ reason: string, url: string | undefined, agent: string, spaceId: number }} help @returns {Notification}
 */
export function helpNotification({ reason, url, agent, spaceId }) {
  const site = siteOf(url);
  return {
    title: site ? `${site} needs you` : "Baton needs you",
    subtitle: `${agent} is waiting in task space ${spaceId}`,
    message: reason.length > MESSAGE_MAX ? `${reason.slice(0, MESSAGE_MAX - 1)}…` : reason,
  };
}

/** @param {string | undefined} url */
function siteOf(url) {
  if (!url || !URL.canParse(url)) return null;
  const u = new URL(url);
  return u.protocol === "http:" || u.protocol === "https:" ? u.hostname.replace(/^www\./, "") : null;
}

/** @param {Notification} n */
export function notificationArgs(n) {
  return [...SCRIPT.flatMap((line) => ["-e", line]), "--", n.title, n.subtitle, n.message];
}

/** @param {Notification} n */
export function postNotification(n) {
  if (process.env.BATON_NOTIFY === "off") return;
  try {
    spawn("/usr/bin/osascript", notificationArgs(n), { detached: true, stdio: "ignore" })
      .on("error", () => {})
      .unref();
  } catch {}
}
