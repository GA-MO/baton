// @ts-check
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { helpNotification, postNotification } from "../src/notify.js";
import { notificationArgs } from "../src/platform/darwin.js";

const help = (/** @type {string | undefined} */ url, reason = "Enter the code sent to your phone") => helpNotification({ reason, url, agent: "Claude", spaceId: 7 });

test("the title names the site the user is needed on, without www, and falls back to Baton for pages that are not a site", () => {
  assert.deepEqual(help("https://www.github.com/login?return_to=%2F"), { title: "github.com needs you", subtitle: "Claude is waiting in task space 7", message: "Enter the code sent to your phone" });
  assert.equal(help("http://127.0.0.1:8080/x").title, "127.0.0.1 needs you");
  for (const url of [undefined, "", "about:blank", "chrome://settings", "not a url", "data:text/html,<b>x</b>"]) assert.equal(help(url).title, "Baton needs you", String(url));
});

test("the text reaches osascript as arguments, so quotes, backslashes, newlines and AppleScript in a reason stay text", { skip: process.platform !== "darwin" && "osascript is macOS" }, () => {
  const reason = 'Type "123" \\ then\nPress "OK" & do shell script "touch /tmp/baton-pwned"';
  const n = help("https://bank.example/otp", reason);
  const args = notificationArgs(n);
  assert.deepEqual(args.slice(-3), [n.title, n.subtitle, reason]);
  const script = args.filter((_, i) => args[i - 1] === "-e").join("\n").replace("display notification (item 3 of argv) with title (item 1 of argv) subtitle (item 2 of argv)", "return (item 1 of argv) & \"|\" & (item 2 of argv) & \"|\" & (item 3 of argv)");
  const r = spawnSync("/usr/bin/osascript", ["-e", script, "--", n.title, n.subtitle, reason], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.replace(/\r/g, "\n"), `${n.title}|${n.subtitle}|${reason}\n`);
});

test("a reason longer than a banner shows is cut to 300 characters, and posting never throws", () => {
  const long = "Enter the code ".repeat(100_000);
  const n = help("https://bank.example/otp", long);
  assert.equal(n.message.length, 300);
  assert.ok(n.message.endsWith("…"));
  assert.equal(help("https://bank.example/otp", "x".repeat(300)).message, "x".repeat(300));
  const saved = process.env.BATON_NOTIFY;
  delete process.env.BATON_NOTIFY;
  try {
    assert.doesNotThrow(() => postNotification({ title: "t", subtitle: "s", message: "x".repeat(3_000_000) }), "osascript refuses arguments past the 1 MB limit, and the caller never sees it");
  } finally {
    if (saved !== undefined) process.env.BATON_NOTIFY = saved;
  }
});

test("a site whose name starts with a dash reaches osascript as text, not as an option", { skip: process.platform !== "darwin" && "osascript is macOS" }, () => {
  const n = help("http://-ebeep/");
  assert.equal(n.title, "-ebeep needs you");
  const args = notificationArgs(n);
  assert.equal(args[args.indexOf("--") + 1], "-ebeep needs you");
  const echo = ["-e", "on run argv", "-e", "return item 1 of argv", "-e", "end run", ...args.slice(args.indexOf("--"))];
  const r = spawnSync("/usr/bin/osascript", echo, { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "-ebeep needs you\n");
});
