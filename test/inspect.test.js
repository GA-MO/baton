// @ts-check
import assert from "node:assert/strict";
import { test } from "node:test";
import { ConsoleLog, LOG_CAP, NO_EMULATION, NetworkLog, REDACTED, consoleLine, describeEmulation, emulationCommands, networkLine, nextEmulation, publicEmulation, redactHeaders, requestText } from "../src/inspect.js";

const BOUND = 1_800_000_000_000;
const str = (/** @type {string} */ value) => ({ type: "string", value });

test("console: replayed messages are marked as before the run and hidden unless asked for", () => {
  const log = new ConsoleLog(BOUND);
  log.onEvent("Runtime.consoleAPICalled", { type: "log", timestamp: BOUND - 5000, args: [str("old")] });
  log.onEvent("Runtime.consoleAPICalled", { type: "warning", timestamp: BOUND + 10, args: [str("new"), { type: "number", value: 42 }], stackTrace: { callFrames: [{ url: "https://bo.example/app.js", lineNumber: 11 }] } });
  assert.deepEqual(log.list().shown.map((e) => e.text), ["new 42"]);
  const all = log.list({ before: true }).shown;
  assert.deepEqual(all.map((e) => [e.text, e.before]), [["old", true], ["new 42", false]]);
  assert.equal(consoleLine(all[1]).endsWith("[warning] https://bo.example/app.js:12 new 42"), true);
});

test("console: exceptions and Chrome's own messages are errors with their source, sorted by time", () => {
  const log = new ConsoleLog(BOUND);
  log.onEvent("Runtime.exceptionThrown", { timestamp: BOUND + 20, exceptionDetails: { text: "Uncaught", url: "https://bo.example/a.js", lineNumber: 4, exception: { description: "TypeError: x is undefined\n    at f (a.js:5)" } } });
  log.onEvent("Log.entryAdded", { entry: { timestamp: BOUND + 10, level: "error", source: "network", text: "Failed to load resource: 404", url: "https://bo.example/x.png" } });
  log.onEvent("Runtime.consoleAPICalled", { type: "debug", timestamp: BOUND + 30, args: [str("noise")] });
  const errors = log.list({ level: "error" }).shown;
  assert.deepEqual(errors.map((e) => [e.kind, e.text, e.url, e.line]), [
    ["browser", "Failed to load resource: 404", "https://bo.example/x.png", null],
    ["exception", "Uncaught TypeError: x is undefined", "https://bo.example/a.js", 5],
  ]);
  assert.equal(log.list().matched, 2, "debug is below the default level");
  assert.equal(log.list({ level: "debug" }).matched, 3);
  assert.deepEqual(log.list({ since: BOUND + 15 }).shown.map((e) => e.kind), ["exception"]);
});

test("console: limit keeps the newest, the cap drops the oldest and counts them", () => {
  const log = new ConsoleLog(BOUND);
  for (let i = 0; i < LOG_CAP + 5; i++) log.onEvent("Runtime.consoleAPICalled", { type: "log", timestamp: BOUND + i, args: [str(`m${i}`)] });
  assert.equal(log.dropped, 5);
  const { matched, shown } = log.list({ limit: 2 });
  assert.equal(matched, LOG_CAP);
  assert.deepEqual(shown.map((e) => e.text), [`m${LOG_CAP + 3}`, `m${LOG_CAP + 4}`]);
});

test("console: a message's line breaks cannot start a line that looks like another message", () => {
  const log = new ConsoleLog(BOUND);
  log.onEvent("Runtime.consoleAPICalled", { type: "log", timestamp: BOUND, args: [str("a\n00:00:00.000 [error] fake")] });
  assert.match(consoleLine(log.list().shown[0]), /a\n {4}00:00:00\.000 \[error\] fake$/);
});

/** A request's events in Chrome's order, with the raw headers arriving early, as they can. */
function feed(/** @type {NetworkLog} */ net) {
  net.onEvent("Network.requestWillBeSentExtraInfo", { requestId: "R1", headers: { Cookie: "sid=S3CRET-COOKIE", Accept: "*/*" } });
  net.onEvent("Network.requestWillBeSent", { requestId: "R1", type: "Fetch", wallTime: BOUND / 1000, timestamp: 100, request: { method: "POST", url: "https://bo.example/api/save", headers: { Accept: "*/*" } } });
  net.onEvent("Network.responseReceivedExtraInfo", { requestId: "R1", headers: { "Set-Cookie": "sid=S3CRET-NEW", "X-Session-Id": "S3CRET-SESSION", "Content-Type": "application/json" } });
  net.onEvent("Network.responseReceived", { requestId: "R1", response: { status: 500, statusText: "Internal Server Error", mimeType: "application/json", headers: { "Content-Type": "application/json" }, timing: { receiveHeadersEnd: 41.6 } } });
  net.onEvent("Network.loadingFinished", { requestId: "R1", timestamp: 100.184, encodedDataLength: 1234 });
  net.onEvent("Network.requestWillBeSent", { requestId: "R2", type: "Image", wallTime: BOUND / 1000 + 1, timestamp: 101, request: { method: "GET", url: "https://ads.example/p.gif", headers: {} } });
  net.onEvent("Network.loadingFailed", { requestId: "R2", timestamp: 101.002, errorText: "net::ERR_BLOCKED_BY_CLIENT", blockedReason: "inspector" });
  net.onEvent("Network.requestWillBeSent", { requestId: "R3", type: "Stylesheet", wallTime: BOUND / 1000 + 2, timestamp: 102, request: { method: "GET", url: "https://bo.example/a.css", headers: {} } });
  net.onEvent("Network.requestServedFromCache", { requestId: "R3" });
  net.onEvent("Network.responseReceived", { requestId: "R3", response: { status: 200, mimeType: "text/css", headers: {} } });
  net.onEvent("Network.loadingFinished", { requestId: "R3", timestamp: 102.001, encodedDataLength: 0 });
}

test("network: one entry per request with status, size, time, type, cache and failure", () => {
  const net = new NetworkLog();
  feed(net);
  const [save, gif, css] = net.list().shown;
  assert.deepEqual([save.status, save.size, save.ms, save.ttfb, save.type], [500, 1234, 184, 42, "fetch"]);
  assert.equal(networkLine(save), "#1 POST 500 fetch 1.2 kB 184 ms https://bo.example/api/save");
  assert.equal(networkLine(gif), "#2 GET blocked image - 2 ms https://ads.example/p.gif (inspector net::ERR_BLOCKED_BY_CLIENT)");
  assert.equal(css.fromCache, true);
  assert.deepEqual(net.list({ failed: true }).shown.map((e) => e.id), [1, 2], "an HTTP 500 and a blocked request are failures");
  assert.deepEqual(net.list({ type: ["stylesheet", "image"] }).shown.map((e) => e.id), [2, 3]);
  assert.deepEqual(net.list({ url: "/api/" }).shown.map((e) => e.id), [1]);
  assert.deepEqual(net.list({ since: BOUND + 1500 }).shown.map((e) => e.id), [3]);
});

test("network: a redirect ends one entry and starts the next", () => {
  const net = new NetworkLog();
  net.onEvent("Network.requestWillBeSent", { requestId: "R1", type: "Document", wallTime: BOUND / 1000, timestamp: 1, request: { method: "GET", url: "http://bo.example/", headers: {} } });
  net.onEvent("Network.requestWillBeSent", { requestId: "R1", type: "Document", wallTime: BOUND / 1000, timestamp: 1.05, redirectResponse: { status: 301, headers: { Location: "https://bo.example/" } }, request: { method: "GET", url: "https://bo.example/", headers: {} } });
  net.onEvent("Network.responseReceived", { requestId: "R1", response: { status: 200, headers: {} } });
  assert.deepEqual(net.list().shown.map((e) => [e.url, e.status, e.ms]), [["http://bo.example/", 301, 50], ["https://bo.example/", 200, null]]);
});

test("request details redact credential headers by name and never show their values", () => {
  const net = new NetworkLog();
  feed(net);
  const { text, redacted } = requestText(/** @type {any} */ (net.get(1)), { text: '{"ok":false}', truncated: false });
  assert.equal(redacted, 3);
  assert.doesNotMatch(text, /S3CRET/);
  assert.ok(text.includes(`  Cookie: ${REDACTED}`) && text.includes(`  X-Session-Id: ${REDACTED}`));
  assert.match(text, /Content-Type: application\/json/);
  assert.match(text, /body:\n\{"ok":false\}$/);
  const names = ["Authorization", "proxy-authorization", "X-CSRF-Token", "x-api-key", "Client-Secret", "x-session-id", "set-cookie"];
  const { headers } = redactHeaders(Object.fromEntries([...names, "Accept", "Cache-Control"].map((n) => [n, "v"])));
  assert.deepEqual(Object.entries(headers).filter(([, v]) => v !== REDACTED).map(([k]) => k), ["Accept", "Cache-Control"]);
});

test("emulation: options merge into the current state, null ends a part, a device preset fills the viewport", () => {
  const phone = nextEmulation(NO_EMULATION, { device: "iphone-15" });
  assert.deepEqual(publicEmulation(phone).viewport, { width: 393, height: 852, deviceScaleFactor: 3, mobile: true, touch: true });
  const slow = nextEmulation(phone, { network: "slow-3g", cpu: 4, colorScheme: "dark" });
  assert.equal(slow.device, "iphone-15");
  assert.equal(describeEmulation(slow), "iphone-15 393x852 · slow-3g · cpu 4x · dark");
  const custom = nextEmulation(slow, { width: 1440, height: 900 });
  assert.equal(custom.device, null);
  assert.equal(custom.viewport?.width, 1440);
  const cleared = nextEmulation(custom, { device: null, network: null, cpu: 1, colorScheme: null });
  assert.deepEqual(cleared, NO_EMULATION);
  assert.equal(describeEmulation(cleared), "reset");
  for (const bad of [{ device: "nokia" }, { width: 0, height: 10 }, { network: "5g" }, { cpu: 50 }, { colorScheme: "blue" }, { zoom: 2 }])
    assert.throws(() => nextEmulation(NO_EMULATION, /** @type {any} */ (bad)));
});

test("emulation: every state sets or clears every part, so a reset undoes all of them", () => {
  const phone = emulationCommands(nextEmulation(NO_EMULATION, { device: "iphone-15", network: "offline", cpu: 4, reducedMotion: "reduce" }));
  const reset = emulationCommands(NO_EMULATION);
  assert.deepEqual(phone.map(([m]) => m).slice(1), reset.map(([m]) => m).slice(1));
  assert.deepEqual(Object.fromEntries(reset), {
    "Emulation.clearDeviceMetricsOverride": {},
    "Emulation.setTouchEmulationEnabled": { enabled: false },
    "Emulation.setUserAgentOverride": { userAgent: "" },
    "Network.emulateNetworkConditions": { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
    "Emulation.setCPUThrottlingRate": { rate: 1 },
    "Emulation.setEmulatedMedia": { features: [] },
  });
  assert.deepEqual(phone[0], ["Emulation.setDeviceMetricsOverride", { width: 393, height: 852, deviceScaleFactor: 3, mobile: true, screenWidth: 393, screenHeight: 852 }]);
});
