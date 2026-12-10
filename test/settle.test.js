// @ts-check
import assert from "node:assert/strict";
import { test } from "node:test";
import { DIALOG_URL } from "../src/dialogs.js";
import { Inflight, NextDocument, QUIET_MS, SETTLE_CAP_MS, loadingLimit, settle } from "../src/settle.js";

/**
 * A page on a fake clock. `requests` are [start, end] ms after the action; `changes` are times the
 * DOM changed. domQuiet answers as the page script would, from those times.
 * @param {{ requests?: [number, number][], changes?: number[] }} page
 */
function fakeProbe({ requests = [], changes = [] }) {
  let now = 0;
  /** @type {number[]} */
  const quietAsked = [];
  return {
    quietAsked,
    probe: {
      now: () => now,
      sleep: async (/** @type {number} */ ms) => void (now += ms),
      open: () => requests.filter(([s, e]) => s <= now && now < e).length,
      domQuiet: async (/** @type {number} */ quiet, /** @type {number} */ max) => {
        quietAsked.push(now);
        const end = now + max;
        let still = now;
        for (const c of changes.filter((c) => c > now).sort((a, b) => a - b)) {
          if (c - still >= quiet || c >= end) break;
          still = c;
        }
        if (still + quiet <= end) {
          now = still + quiet;
          return /** @type {const} */ ("quiet");
        }
        now = end;
        return /** @type {const} */ ("busy");
      },
    },
  };
}

// The benchmark's search: the click disabled the button, the results came back about 2 s later, and
// the agents slept 2.5 s, saw no results, and spent another call waiting.
test("an action waits for the requests it started, then for the DOM to be still", async () => {
  const { probe, quietAsked } = fakeProbe({ requests: [[0, 1800]], changes: [5, 1820, 1840] });
  const s = await settle(probe);
  assert.equal(s.busy, undefined);
  assert.equal(s.ms, 1840 + QUIET_MS);
  assert.ok(quietAsked.every((t) => t >= 1800), "the DOM is not asked while the request is open");
});

test("a request that starts while the DOM is still restarts the wait", async () => {
  const { probe } = fakeProbe({ requests: [[0, 300], [400, 900]], changes: [300, 950] });
  const s = await settle(probe);
  assert.equal(s.ms, 950 + QUIET_MS);
});

test("a page that changes nothing costs one quiet window", async () => {
  const { probe } = fakeProbe({});
  assert.deepEqual(await settle(probe), { ms: QUIET_MS });
});

test("at the cap the receipt says what kept the page busy", async () => {
  assert.deepEqual(await settle(fakeProbe({ requests: [[0, 60_000], [10, 60_000]] }).probe), { ms: SETTLE_CAP_MS, busy: "2 requests still open" });
  const ticking = Array.from({ length: 100 }, (_, i) => i * 100);
  assert.deepEqual(await settle(fakeProbe({ changes: ticking }).probe), { ms: SETTLE_CAP_MS, busy: "the page kept changing" });
});

test("only requests a page renders from, started by the action, hold it", () => {
  const f = new Inflight();
  const sent = (/** @type {string} */ id, /** @type {string} */ type, /** @type {number} */ at, url = "https://bo.example/api") =>
    f.onEvent("Network.requestWillBeSent", { requestId: id, type, request: { url } }, at);
  sent("poll", "XHR", 10);
  sent("img", "Image", 100);
  sent("ws", "WebSocket", 100);
  sent("alert", "XHR", 100, `${DIALOG_URL}alert`);
  sent("search", "Fetch", 100);
  sent("chunk", "Script", 120);
  assert.equal(f.openSince(100), 2, "the long poll from before the action and the image, socket and dialog request do not count");
  f.onEvent("Network.loadingFinished", { requestId: "search" }, 300);
  f.onEvent("Network.loadingFailed", { requestId: "chunk" }, 300);
  assert.equal(f.openSince(100), 0);
});

test("a frame that moves to a process of its own takes its open requests with it", () => {
  // A cross-site iframe's document starts on the page's session, then the frame swaps to a target of
  // its own, which reports the request's end (Chrome 156: requestWillBeSent here, loadingFinished there).
  const f = new Inflight();
  f.onEvent("Network.requestWillBeSent", { requestId: "doc", type: "Document", frameId: "child", request: { url: "http://127.0.0.1:4102/cross.html" } }, 10);
  f.onEvent("Network.requestWillBeSent", { requestId: "api", type: "Fetch", frameId: "main", request: { url: "https://bo.example/api" } }, 10);
  f.onEvent("Page.frameDetached", { frameId: "child", reason: "swap" }, 15);
  assert.equal(f.openSince(0), 1, "only the main frame's request still holds the page");
  f.onEvent("Page.frameDetached", { frameId: "main", reason: "remove" }, 20);
  assert.equal(f.openSince(0), 0);
});

test("a worker's own script does not hold the page", () => {
  // Its request starts on the page's session with no document loader; the worker's target reports its end.
  const f = new Inflight();
  f.onEvent("Network.requestWillBeSent", { requestId: "w", type: "Script", loaderId: "", frameId: "main", request: { url: "https://vercel.com/turbopack-worker.js" } }, 10);
  f.onEvent("Network.requestWillBeSent", { requestId: "app", type: "Script", loaderId: "L1", frameId: "main", request: { url: "https://vercel.com/app.js" } }, 10);
  assert.equal(f.openSince(0), 1, "only the page's own script holds it");
});

const TOP = "TOP-FRAME";
const started = (/** @type {string} */ loaderId, /** @type {object} */ more = {}) => ({ frameId: TOP, url: `https://shop.example/${loaderId}`, loaderId, navigationType: "differentDocument", ...more });

test("the top frame's next document counts as loading from its start until its server answers", () => {
  const next = new NextDocument(TOP);
  assert.equal(next.loading, undefined);
  next.onEvent("Page.frameStartedNavigating", started("L1"), 100);
  next.onEvent("Network.requestWillBeSent", { requestId: "L1", loaderId: "L1", type: "Document", frameId: TOP }, 101);
  assert.deepEqual(next.loading, { url: "https://shop.example/L1", loaderId: "L1", since: 100 });
  next.onEvent("Network.responseReceived", { requestId: "other" }, 200);
  assert.ok(next.loading, "another request's answer is not the document's");
  next.onEvent("Network.responseReceived", { requestId: "L1" }, 300);
  assert.equal(next.loading, undefined);
});

test("a load ends when it fails, when the document commits, and when its response is no document", () => {
  for (const [method, e] of /** @type {[string, object][]} */ ([
    ["Network.loadingFailed", { requestId: "L1", errorText: "net::ERR_ABORTED" }],
    ["Network.loadingFinished", { requestId: "L1" }],
    ["Page.frameNavigated", { frame: { id: TOP } }],
  ])) {
    const next = new NextDocument(TOP);
    next.onEvent("Page.frameStartedNavigating", started("L1"), 0);
    next.onEvent(method, e, 10);
    assert.equal(next.loading, undefined, method);
  }
});

test("an iframe's load, a same-document navigation and an iframe committing leave the page as it was", () => {
  const next = new NextDocument(TOP);
  next.onEvent("Page.frameStartedNavigating", started("F1", { frameId: "CHILD" }), 0);
  next.onEvent("Page.frameStartedNavigating", started("S1", { navigationType: "sameDocument" }), 0);
  next.onEvent("Page.frameStartedNavigating", started("S2", { navigationType: "historySameDocument" }), 0);
  assert.equal(next.loading, undefined);
  next.onEvent("Page.frameStartedNavigating", started("L1"), 5);
  next.onEvent("Page.frameNavigated", { frame: { id: "CHILD", parentId: TOP } }, 6);
  assert.equal(next.loading?.loaderId, "L1");
});

test("reload, back and restore load a new document too, and a newer load replaces the one it cancelled", () => {
  for (const navigationType of ["reload", "reloadBypassingCache", "restore", "restoreWithPost", "historyDifferentDocument"]) {
    const next = new NextDocument(TOP);
    next.onEvent("Page.frameStartedNavigating", started("L1", { navigationType }), 0);
    assert.ok(next.loading, navigationType);
  }
  const next = new NextDocument(TOP);
  next.onEvent("Page.frameStartedNavigating", started("L1"), 0);
  next.onEvent("Page.frameStartedNavigating", started("L2"), 50);
  next.onEvent("Network.loadingFailed", { requestId: "L1", canceled: true }, 51);
  assert.deepEqual(next.loading, { url: "https://shop.example/L2", loaderId: "L2", since: 50 });
});

test("a call waits for the next document as long as its timeout, 0 without limit, and any other value as long as an action", () => {
  assert.equal(loadingLimit(3000, 10_000), 3000);
  assert.equal(loadingLimit(0.5, 10_000), 0.5);
  assert.equal(loadingLimit(1e9, 10_000), 1e9);
  assert.equal(loadingLimit(0, 10_000), Infinity);
  for (const odd of [undefined, null, -1, -0.5, NaN, Infinity * -1, "3000", "", {}, [], true]) assert.equal(loadingLimit(odd, 10_000), 10_000, String(odd));
  assert.equal(loadingLimit(Infinity, 10_000), Infinity);
});
