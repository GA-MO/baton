// @ts-check
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { appendAction } from "../src/actions.js";
import { overlayPages, overlayView, parseOverlayMessage, readOverlaySettings, writeOverlaySettings } from "../src/overlay.js";
import { OverlayListener } from "../src/overlay-listener.js";
import { OVERLAY_SOURCE } from "../src/overlay-page.js";
import { doingText, readableTarget, stepText } from "../src/step-words.js";
import { acquireLease, createSpace, ensureDirs, loadSpace, parseSpaceRecord, paths, saveSpace, writeControl } from "../src/store.js";
import { baton } from "./cli-helper.js";
import { tempDir } from "./tmp.js";

function tmpHome() {
  const p = paths(tempDir("baton-overlay-"));
  ensureDirs(p);
  return p;
}

const line = (/** @type {string} */ action) => ({ t: new Date().toISOString(), page: "p1", action, label: null, target: null, outcome: "ok", receipt: null, cursor: null });

test("the cursor setting is off unless the file says exactly true", () => {
  const p = tmpHome();
  assert.deepEqual(readOverlaySettings(p), { cursor: false }, "no file");
  for (const text of ["", "{", "null", "[]", '{"cursor":"true"}', '{"cursor":1}', '{"other":true}']) {
    fs.writeFileSync(p.overlay, text);
    assert.deepEqual(readOverlaySettings(p), { cursor: false }, text);
  }
  writeOverlaySettings(p, { cursor: true });
  assert.deepEqual(readOverlaySettings(p), { cursor: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(p.overlay, "utf8")), { cursor: true });
});

test("baton overlay shows the setting, sets it with --cursor on|off, and refuses anything else", () => {
  const home = tempDir("baton-cli-");
  const run = (/** @type {string[]} */ args) => baton(["overlay", ...args], { BATON_HOME: home });
  assert.deepEqual(run(["--json"]).json(), { cursor: false });
  const on = run(["--cursor", "on"]);
  assert.equal(on.status, 0);
  assert.match(on.stdout, /The agent cursor is on/);
  assert.deepEqual(run(["--json"]).json(), { cursor: true });
  assert.match(run(["--cursor", "off"]).stdout, /The agent cursor is off/);
  assert.deepEqual(run(["--json"]).json(), { cursor: false });
  for (const bad of [["--cursor", "ON"], ["--cursor", "yes"], ["--cursor", ""], ["--cursor"], ["--colour", "on"]]) {
    const r = run([...bad, "--json"]);
    assert.equal(r.status, 2, bad.join(" "));
    assert.equal(r.json().error.code, "usage", bad.join(" "));
  }
  assert.deepEqual(run(["--json"]).json(), { cursor: false }, "a refused call changes nothing");
});

test("binding messages: only ready and the three actions get through", () => {
  assert.deepEqual(parseOverlayMessage('{"type":"ready"}'), { type: "ready" });
  for (const action of ["takeover", "release", "stop"]) assert.deepEqual(parseOverlayMessage(JSON.stringify({ type: "action", action, extra: 1 })), { type: "action", action });
  for (const bad of ["", "{", "null", "1", '"ready"', "[]", '{"type":"action"}', '{"type":"action","action":"finish"}', '{"type":"action","action":["stop"]}', '{"type":"Ready"}', '{"action":"stop"}']) {
    assert.equal(parseOverlayMessage(bad), undefined, bad);
  }
});

test("what the bar shows follows the control file and the record", () => {
  const p = tmpHome();
  const r = createSpace(p, "orders");
  const pages = [
    { label: "p1", targetId: "T1", origin: /** @type {const} */ ("agent") },
    { label: "p2", targetId: "T2", origin: /** @type {const} */ ("adopted") },
  ];
  saveSpace(p, { ...r, pages });
  const view = (/** @type {number} */ i = 0) => {
    const loaded = loadSpace(p, r.id);
    assert.equal(loaded.state, "live");
    return overlayView(p, /** @type {any} */ (loaded).record, pages[i], { cursor: true });
  };
  assert.deepEqual(view(), { mode: "agent", cursor: true, running: false });
  const lease = acquireLease(p, r.id);
  assert.deepEqual(view(), { mode: "agent", cursor: true, running: true }, "a run holds the space: the overlay holds still");
  lease.release();
  assert.deepEqual([...overlayPages(p, { cursor: false }).keys()], ["T1", "T2"]);

  writeControl(p, r.id, "user");
  assert.deepEqual(view(), { mode: "user", cursor: true, reason: null, next: null }, "taken over between runs: no step to show");

  appendAction(p, r.id, line("goto"));
  appendAction(p, r.id, line("snapshot"));
  saveSpace(p, { ...r, pages, nextStep: { text: "Save the order", at: new Date(Date.now() + 1000).toISOString() } });
  assert.deepEqual(view(), { mode: "user", cursor: true, reason: null, next: { text: "Save the order", step: 3 } });

  saveSpace(p, { ...r, pages, nextStep: { text: "Save the order", at: new Date(Date.now() - 60_000).toISOString() } });
  assert.deepEqual(view(), { mode: "user", cursor: true, reason: null, next: null }, "a step noted before this take-over is stale");

  saveSpace(p, { ...r, pages, helpReason: "Enter the code sent to your phone" });
  assert.deepEqual(view(), { mode: "user", cursor: true, reason: "Enter the code sent to your phone", next: null });

  writeControl(p, r.id, "stopped");
  assert.deepEqual(view(0), { mode: "stopped", cursor: true, closes: true });
  assert.deepEqual(view(1), { mode: "stopped", cursor: true, closes: false }, "Stop leaves an adopted tab open");
});

test("the step number is left out once the timeline is capped", () => {
  const p = tmpHome();
  const r = createSpace(p, "long");
  const page = { label: "p1", targetId: "T1", origin: /** @type {const} */ ("agent") };
  for (let i = 0; i < 205; i++) appendAction(p, r.id, line("click"));
  writeControl(p, r.id, "user");
  const record = { ...r, pages: [page], nextStep: { text: "Click link \"Next\"", at: new Date(Date.now() + 1000).toISOString() } };
  assert.deepEqual(overlayView(p, record, page, { cursor: false }), { mode: "user", cursor: false, reason: null, next: { text: 'Click link "Next"', step: null } });
});

test("a record's nextStep that is not { text, at } strings is dropped on read", () => {
  const base = { id: 4, name: "x", nextLabel: 1, pages: [] };
  for (const nextStep of ["Save", { text: 1, at: "x" }, { text: "Save" }, null, []]) {
    assert.equal(parseSpaceRecord(JSON.stringify({ ...base, nextStep }), 4).nextStep, undefined, JSON.stringify(nextStep));
  }
  assert.deepEqual(parseSpaceRecord(JSON.stringify({ ...base, nextStep: { text: "Save", at: "2026-12-03T00:00:00.000Z" } }), 4).nextStep, { text: "Save", at: "2026-12-03T00:00:00.000Z" });
});

/** @param {Record<string, { role: string, name?: string }>} refs */
const reader = (refs) => (/** @type {string} */ ref) => refs[ref];
const none = reader({});

test("a selector reads as the element's name and role, never as selector syntax", () => {
  const refs = reader({ e12: { role: "link", name: "Issues" }, e7: { role: "button" }, e9: { role: "generic", name: "  Order   total " }, f1e3: { role: "button", name: "Save" } });
  assert.deepEqual(readableTarget("@e12", refs), { role: "link", name: "Issues" });
  assert.deepEqual(readableTarget("ref=e12", refs), { role: "link", name: "Issues" });
  assert.deepEqual(readableTarget("@12", refs), { role: "link", name: "Issues" });
  assert.deepEqual(readableTarget("@f1e3", refs), { role: "button", name: "Save" });
  assert.deepEqual(readableTarget("@e7", refs), { role: "button" });
  assert.deepEqual(readableTarget("@e9", refs), { name: "Order total" }, "a silent role is dropped and the name tidied");
  assert.equal(readableTarget("@e99", refs), null, "a ref the table does not hold");
  assert.deepEqual(readableTarget("loc=role:heading[name='About']", none), { role: "heading", name: "About" });
  assert.deepEqual(readableTarget('loc=role:button[name="Say \\"hi\\""]', none), { role: "button", name: 'Say "hi"' });
  assert.deepEqual(readableTarget("loc=role:link[name*='Sign']", none), { role: "link", name: "Sign" });
  assert.deepEqual(readableTarget("loc=role:link[name='Edit'] >> nth=0", none), { role: "link", name: "Edit" });
  assert.deepEqual(readableTarget("loc=role:dialog >> text=Rounds", none), { name: "Rounds" });
  assert.deepEqual(readableTarget('text="Save order"', none), { name: "Save order" });
  assert.deepEqual(readableTarget("loc=role:tab", none), { role: "tab" });
  assert.deepEqual(readableTarget("loc=role:button[name='   ']", none), { role: "button" }, "a blank name leaves the role");
  assert.deepEqual(readableTarget("loc=role:button[name='บันทึกคำสั่งซื้อ']", none), { role: "button", name: "บันทึกคำสั่งซื้อ" });
  for (const raw of ["#save", "a[href='/alibaba/page-agent/issues'] >> nth=0", "xpath=//button", "loc=css:.x", "loc=href:/settings", "", "loc=nope:x", "@bad", ">> nth=0"]) {
    assert.equal(readableTarget(raw, none), null, JSON.stringify(raw));
  }
});

test("the tag names the step being taken: the agent's label, else the action on the element's name and role, else the verb alone", () => {
  assert.equal(doingText("click", "Save the order", { role: "button", name: "Save" }), "Save the order");
  assert.equal(doingText("click", undefined, { role: "heading", name: "About" }), "Clicking “About” heading");
  assert.equal(doingText("click", undefined, { role: "link", name: "Issues" }), "Clicking “Issues” link");
  assert.equal(doingText("press", undefined, { role: "searchbox", name: "Search" }, "Enter"), "Pressing Enter in “Search” search field");
  assert.equal(doingText("fill", undefined, { role: "textbox", name: "Email" }), "Filling in “Email” field");
  assert.equal(doingText("click", undefined, { role: "button" }), "Clicking button", "a ref without a name keeps its role");
  assert.equal(doingText("click", undefined, { name: "Rounds" }), "Clicking “Rounds”");
  assert.equal(doingText("click", undefined, null), "Clicking", "nothing readable: the verb alone");
  assert.equal(doingText("hover", "", null), "Pointing at", "an empty label says nothing");
  assert.equal(doingText("click", undefined, { name: "x".repeat(80) }), `Clicking “${"x".repeat(39)}…”`, "a long name is cut");
});

test("the step a run did not take reads as the agent's label, else the action on the element's name and role", () => {
  assert.equal(stepText("click", "Save the order", { role: "button", name: "Save" }), "Save the order");
  assert.equal(stepText("click", undefined, { role: "link", name: "Issues" }), "Click “Issues” link");
  assert.equal(stepText("fill", undefined, null), "Fill");
  assert.equal(stepText("click", "", { role: "button", name: "OK" }), "Click “OK” button", "an empty label says nothing");
});

test("the page script parses, and names nothing from its module", () => {
  assert.doesNotThrow(() => new Function(OVERLAY_SOURCE));
  assert.doesNotMatch(OVERLAY_SOURCE, /\bimport\b|\bexport\b/);
});

test("pages a finish({ keep }) left to the user carry no overlay", () => {
  const p = tmpHome();
  const r = createSpace(p, "report");
  saveSpace(p, { ...r, pages: [{ label: "p2", targetId: "T9", origin: "agent" }], kept: true });
  writeControl(p, r.id, "user");
  assert.deepEqual([...overlayPages(p, { cursor: false }).keys()], []);
});

test("a page that answers nothing (a dialog is open) holds up no other page's bar", async () => {
  const p = tmpHome();
  const r = createSpace(p, "two pages");
  saveSpace(p, { ...r, pages: [{ label: "p1", targetId: "A", origin: "agent" }, { label: "p2", targetId: "B", origin: "agent" }] });
  /** @type {{ session: string, expression: string }[]} */
  const pushed = [];
  /** @type {Set<(e: any) => void>} */
  const listeners = new Set();
  const cdp = {
    /** @param {string} method @param {any} params @param {string} [session] */
    send: async (method, params, session) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "A", type: "page" }, { targetId: "B", type: "page" }] };
      if (method === "Target.attachToTarget") return { sessionId: `s-${params.targetId}` };
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
      if (method === "Runtime.evaluate" && params.expression.startsWith("globalThis.__batonOverlay?.(")) {
        pushed.push({ session: String(session), expression: params.expression });
        if (session === "s-A" && pushed.filter((x) => x.session === "s-A").length > 1) return new Promise(() => {});
      }
      return {};
    },
    on: (/** @type {(e: any) => void} */ l) => (listeners.add(l), () => listeners.delete(l)),
    closed: new Promise(() => {}),
    close() {},
  };
  const listener = new OverlayListener(p, /** @type {any} */ (cdp), 9399);
  try {
    await listener.start();
    assert.deepEqual(new Set(pushed.map((x) => x.session)), new Set(["s-A", "s-B"]), "both pages got the agent bar");
    writeControl(p, r.id, "user");
    const started = Date.now();
    const pass = listener.refresh();
    for (let i = 0; i < 40 && !pushed.some((x) => x.session === "s-B" && x.expression.includes('"mode":"user"')); i++) await new Promise((res) => setTimeout(res, 10));
    assert.ok(pushed.some((x) => x.session === "s-B" && x.expression.includes('"mode":"user"')), "B shows You're driving while A hangs");
    assert.ok(Date.now() - started < 400, `B was updated after ${Date.now() - started} ms`);
    await pass;
    assert.ok(Date.now() - started < 3_000, "the pass gives up on A");
  } finally {
    listener.stop();
  }
});

test("the helper processes start from a checkout whose path has a space in it", async () => {
  const root = path.join(tempDir("baton-space-"), "My Projects", "baton");
  fs.mkdirSync(root, { recursive: true });
  fs.cpSync(new URL("../src", import.meta.url), path.join(root, "src"), { recursive: true });
  fs.copyFileSync(new URL("../package.json", import.meta.url), path.join(root, "package.json"));
  const darwin = await import(pathToFileURL(path.join(root, "src", "platform", "darwin.js")).href);
  const overlay = await import(pathToFileURL(path.join(root, "src", "overlay.js")).href);
  assert.ok(fs.existsSync(darwin.REDIRECT_OPENS), darwin.REDIRECT_OPENS);
  assert.ok(fs.existsSync(overlay.LISTENER_ENTRY), overlay.LISTENER_ENTRY);
});
