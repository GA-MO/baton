import assert from "node:assert/strict";
import { test } from "node:test";
import { percent, popoverUpdate, settingsUpdate } from "../ui/lib/update-view.js";

const base = { current: "0.2.0", automatic: true };
const at = (phase, rest = {}) => ({ ...base, phase, ...rest });

test("the popover says nothing until there is an update to act on", () => {
  for (const s of [null, undefined, at("idle"), at("checking"), at("up-to-date"), at("failed", { retry: "check", version: null, message: "offline" }), at("from-a-newer-shell")]) {
    assert.equal(popoverUpdate(s), null, JSON.stringify(s));
  }
});

test("an available update offers Update in the popover and as the primary in Settings", () => {
  const s = at("available", { version: "0.2.1" });
  assert.deepEqual(popoverUpdate(s), { tone: "ready", line: "Baton 0.2.1 is available", action: { kind: "install", label: "Update" } });
  assert.deepEqual(settingsUpdate(s), { text: "Baton 0.2.1 is available. You have 0.2.0.", action: { kind: "install", label: "Update", primary: true } });
});

test("a download shows its percent, and none while the size is unknown", () => {
  assert.equal(popoverUpdate(at("downloading", { version: "0.2.1", received: 512, total: 1024 })).progress, 50);
  assert.equal(popoverUpdate(at("downloading", { version: "0.2.1", received: 512, total: null })).progress, null);
  const s = settingsUpdate(at("downloading", { version: "0.2.1", received: 1023, total: 1024 }));
  assert.equal(s.progress, 99);
  assert.equal(s.action.disabled, true, "Update cannot start twice");
});

test("percent stays within 0 and 100 and refuses a size it cannot divide by", () => {
  assert.equal(percent(0, 10), 0);
  assert.equal(percent(15, 10), 100);
  assert.equal(percent(-5, 10), 0);
  assert.equal(percent(1, 3), 33);
  for (const total of [0, -1, null, undefined, NaN, Infinity]) assert.equal(percent(5, total), null, String(total));
  assert.equal(percent(NaN, 10), null);
});

test("installing shows a spinner and no action", () => {
  const p = popoverUpdate(at("installing", { version: "0.2.1" }));
  assert.equal(p.spinner, true);
  assert.equal(p.action, undefined);
  assert.equal(settingsUpdate(at("installing", { version: "0.2.1" })).text, "Installing Baton 0.2.1. Baton reopens when it's done.");
});

test("Check now answers that Baton is up to date with its version", () => {
  assert.deepEqual(settingsUpdate(at("idle")), { text: "You have Baton 0.2.0.", action: { kind: "check", label: "Check now" } });
  assert.deepEqual(settingsUpdate(at("checking")).action, { kind: "check", label: "Check now", disabled: true });
  assert.equal(settingsUpdate(at("up-to-date")).text, "Baton is up to date (0.2.0).");
});

test("a failed check offers Retry with the shell's message, in Settings only", () => {
  const s = at("failed", { retry: "check", version: null, message: "Baton couldn't reach GitHub. Check your internet connection, then try again." });
  assert.deepEqual(settingsUpdate(s), { text: "You have Baton 0.2.0.", error: s.message, action: { kind: "check", label: "Retry" } });
});

test("a failed install says which version did not install, why, and offers Retry in both places", () => {
  const s = at("failed", { retry: "update", version: "0.2.1", message: "the download isn't signed with Baton's release key" });
  assert.deepEqual(popoverUpdate(s), { tone: "danger", line: "Baton 0.2.1 didn't install", detail: s.message, action: { kind: "install", label: "Retry" } });
  assert.deepEqual(settingsUpdate(s), { text: "Baton 0.2.1 didn't install. You have 0.2.0.", error: s.message, action: { kind: "install", label: "Retry" } });
});

test("a phase this window does not know reads as idle in Settings", () => {
  assert.equal(settingsUpdate(at("from-a-newer-shell")).text, "You have Baton 0.2.0.");
});
