// @ts-check
// The in-page overlay against a real agent Chrome: it is on every page of a space on real sites
// (example.com, github.com with its strict CSP, an SPA) after navigations and reloads; Take over,
// Return to agent and Stop on its bar do what `baton space <id>` does, with no `baton run` attached;
// the agent's screenshot and snapshot leave it out; the agent's clicks pass through it as trusted
// clicks, even on a control under the bar; the edge light flows while the agent drives, its clicks
// included, swells on the side of the element the agent works on, falls back to the CSS halo while its
// WebGL context is lost, and holds still while the person drives; the cursor setting draws the pointer
// and its ring; reduced motion stops the halo's and the pointer's motion; and the agent Chrome never
// takes the front.
// The person is played over the page's own CDP endpoint with trusted mouse events.
// Prints one JSON line per check, writes stills to OUT (default <home>/../overlay-e2e), exits 1 if any fails.
//   BATON_HOME=<scratch dir> BATON_PORT=9571 node test/e2e/overlay.js
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { connectCdp } from "../../src/cdp.js";
import { BATON, baton, frontmost, scratchEnv, sleep, stopBrowser } from "./harness.js";

const { home, port, env } = scratchEnv();
const OUT = process.env.OUT ?? path.join(path.dirname(home), "overlay-e2e");
fs.mkdirSync(OUT, { recursive: true });
/** @type {{ name: string, ok: boolean }[]} */
const rows = [];
const check = (/** @type {string} */ name, /** @type {boolean} */ ok, extra = {}) => {
  rows.push({ name, ok });
  phases.push([name, Date.now() - sampledFrom]);
  console.log(JSON.stringify({ name, ok, ...extra }));
};

/** @param {string} code */
function run(code) {
  const r = spawnSync(process.execPath, [BATON, "run"], { env, input: code, encoding: "utf8" });
  return { out: r.stdout.trim(), err: r.stderr.trim(), code: r.status };
}
/** A run on space `id`'s p1 that prints what `body` puts in `out`, as JSON. @param {number} id @param {string} body */
function agent(id, body) {
  const r = run(`const t = await taskSpace(${id}); const p = t.page("p1"); const out = {};\n${body}\nconsole.log(JSON.stringify(out));`);
  return { ...r, json: r.code === 0 ? JSON.parse(r.out.split("\n").at(-1) ?? "null") : null };
}
/** The same, started without waiting, for a person to act while it runs. @param {number} id @param {string} body */
function agentLater(id, body) {
  const child = spawn(process.execPath, [BATON, "run"], { env, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  child.stdin.end(`const t = await taskSpace(${id}); const p = t.page("p1");\n${body}`);
  return new Promise((resolve) => child.on("exit", (code) => resolve({ out: out.trim(), err: err.trim(), code })));
}
const space = (/** @type {number} */ id) => baton(env, "status").spaces.find((/** @type {any} */ s) => s.id === id);

const EDGE_PX = 8;
const RASTER_NOISE = 16;
const FLOW_STEP = 4;

/** @param {string} b64 */
function pngPixels(b64) {
  const png = Buffer.from(b64, "base64");
  const width = png.readUInt32BE(16);
  if (png[24] !== 8 || (png[25] !== 2 && png[25] !== 6) || png[28] !== 0) throw new Error(`pngPixels reads 8-bit RGB or RGBA without interlace, not depth ${png[24]} type ${png[25]} interlace ${png[28]}`);
  const bpp = png[25] === 6 ? 4 : 3;
  const idat = [];
  for (let i = 8; i < png.length; ) {
    const len = png.readUInt32BE(i);
    if (png.toString("latin1", i + 4, i + 8) === "IDAT") idat.push(png.subarray(i + 8, i + 8 + len));
    i += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const rows = raw.length / (stride + 1);
  const out = new Uint8Array(stride * rows);
  for (let y = 0; y < rows; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      out[y * stride + x] = (v + [0, a, b, (a + b) >> 1, paeth][filter]) & 255;
    }
  }
  return out;
}

/** The person at the window: the page's own CDP endpoint, which neither selects the tab nor raises it. @param {string} targetId */
async function person(targetId) {
  const cdp = await connectCdp(`ws://127.0.0.1:${port}/devtools/page/${targetId}`);
  const send = (/** @type {string} */ m, /** @type {object} */ p = {}) => cdp.send(m, p);
  /** Every node of the overlay's closed shadow tree, through the DOM domain, which reaches into it. */
  const tree = async () => {
    const { root } = await send("DOM.getDocument", { depth: -1, pierce: true });
    /** @type {any[]} */
    const nodes = [];
    const walk = (/** @type {any} */ n, /** @type {boolean} */ inside) => {
      inside ||= n.nodeName === "BATON-OVERLAY";
      if (inside) nodes.push(n);
      for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? []), ...(n.pseudoElements ?? [])]) walk(c, inside);
    };
    walk(root, false);
    return nodes;
  };
  const text = (/** @type {any} */ n) => (n.children ?? []).map((/** @type {any} */ c) => c.nodeValue ?? "").join("");
  const box = async (/** @type {number} */ backendNodeId) => {
    const { model } = await send("DOM.getBoxModel", { backendNodeId });
    const [x1, y1, , , x3, y3] = model.border;
    return { x: (x1 + x3) / 2, y: (y1 + y3) / 2, width: x3 - x1 };
  };
  const mouse = async (/** @type {number} */ x, /** @type {number} */ y, /** @type {string[]} */ types) => {
    for (const type of types) await send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
  };
  return {
    send,
    async bar() {
      const nodes = await tree();
      const labels = nodes.filter((n) => n.nodeName === "SPAN" && n.parentId && nodes.find((p) => p.nodeId === n.parentId && /status/.test(p.attributes?.join(" ") ?? "")));
      return {
        present: nodes.length > 0,
        label: labels.map(text).find(Boolean) ?? null,
        buttons: nodes.filter((n) => n.nodeName === "BUTTON").map(text),
        panel: nodes.some((n) => /^panel\b/.test(n.attributes?.[1] ?? "") && !n.attributes.includes("hidden"))
          ? nodes.filter((n) => ["k", "n", "t"].includes(n.attributes?.[1])).map(text).filter(Boolean)
          : [],
        panelAside: nodes.some((n) => /^panel\b.*\bdodge\b/.test(n.attributes?.[1] ?? "")),
      };
    },
    async approach() {
      const nodes = await tree();
      const bar = nodes.find((n) => n.nodeName === "DIV" && /^bar\b/.test(n.attributes?.[1] ?? ""));
      if (!bar) throw new Error("no bar");
      const rest = await box(bar.backendNodeId);
      for (let i = 10; i >= 0; i--) {
        await mouse(rest.x + i * 6, rest.y - i * 14, ["mouseMoved"]);
        await sleep(16);
      }
      await sleep(400);
    },
    /** @param {string} label */
    async press(label) {
      await this.approach();
      const b = (await tree()).find((n) => n.nodeName === "BUTTON" && text(n) === label);
      if (!b) throw new Error(`the bar has no "${label}"`);
      const at = await box(b.backendNodeId);
      await mouse(at.x, at.y, ["mouseMoved"]);
      await sleep(100);
      await mouse(at.x, at.y, ["mousePressed", "mouseReleased"]);
      return at;
    },
    /** The bar's and the card's boxes. */
    async dockWidths() {
      const nodes = await tree();
      const cls = (/** @type {any} */ n) => n.attributes?.[(n.attributes ?? []).indexOf("class") + 1] ?? "";
      const quad = async (/** @type {any} */ n) => {
        const { model } = await send("DOM.getBoxModel", { backendNodeId: n.backendNodeId });
        const [left, , , , right] = model.border;
        return { left, right };
      };
      return { bar: await quad(nodes.find((n) => /^bar\b/.test(cls(n)))), panel: await quad(nodes.find((n) => /^panel\b/.test(cls(n)))) };
    },
    /**
     * How warm the 10 px ring around `box` is: the most red over blue in it. A neutral page and the
     * bar's own shadow stay near 0; the amber outline's glow does not.
     * @param {{ left: number, top: number, right: number, bottom: number }} box
     */
    async warmthAround(box) {
      const x = Math.floor(box.left) - 10;
      const y = Math.floor(box.top) - 10;
      const width = Math.ceil(box.right) + 10 - x;
      const height = Math.min(Math.ceil(box.bottom) + 6, (await send("Runtime.evaluate", { expression: "innerHeight", returnByValue: true })).result.value - 4) - y;
      const px = pngPixels((await send("Page.captureScreenshot", { format: "png", clip: { x, y, width, height, scale: 1 } })).data);
      const stride = px.length / height;
      const bpp = stride / width;
      let warm = 0;
      for (let row = 0; row < height; row++) {
        for (let col = 0; col < width; col++) {
          const inside = col >= 10 && col < width - 10 && row >= 10 && row < Math.ceil(box.bottom) - y;
          if (inside) continue;
          const i = row * stride + col * bpp;
          warm = Math.max(warm, px[i] - px[i + 2]);
        }
      }
      return warm;
    },
    async barState() {
      const nodes = await tree();
      const cls = (/** @type {any} */ n) => n.attributes?.[(n.attributes ?? []).indexOf("class") + 1] ?? "";
      const bar = nodes.find((n) => /^bar\b/.test(cls(n)));
      const { model } = await send("DOM.getBoxModel", { backendNodeId: bar.backendNodeId });
      const [left, top, , , right, bottom] = model.border;
      return { left, top, right, bottom, aside: nodes.some((n) => /^dock\b.*\baside\b/.test(cls(n))) };
    },
    async tag() {
      const nodes = await tree();
      const cls = (/** @type {any} */ n) => n.attributes?.[(n.attributes ?? []).indexOf("class") + 1] ?? "";
      const find = (/** @type {RegExp} */ re) => nodes.find((n) => re.test(cls(n)));
      const quad = async (/** @type {any} */ n) => {
        const { model } = await send("DOM.getBoxModel", { backendNodeId: n.backendNodeId });
        const [left, top, , , right, bottom] = model.border;
        return { left, top, right, bottom };
      };
      const tag = find(/^tag$/);
      const dock = await quad(find(/^dock\b/));
      if (!tag) return { shown: false, dock };
      return {
        shown: /\bstepping\b/.test(cls(find(/^root\b/))),
        text: text(find(/^tt$/)),
        n: text(find(/\btn\b/)),
        when: !find(/^when$/).attributes.includes("hidden"),
        tag: await quad(tag),
        outline: await quad(find(/^outline$/)),
        dock,
      };
    },
    async moveTo(/** @type {number} */ x, /** @type {number} */ y) {
      await mouse(x, y, ["mouseMoved"]);
    },
    /** @param {number} ms @param {string} dir */
    async record(ms, dir) {
      fs.mkdirSync(dir, { recursive: true });
      let n = 0;
      const t0 = Date.now();
      const off = cdp.on((e) => {
        if (e.method !== "Page.screencastFrame") return;
        fs.writeFileSync(path.join(dir, `${String(Date.now() - t0).padStart(5, "0")}ms.jpg`), Buffer.from(e.params.data, "base64"));
        n++;
        send("Page.screencastFrameAck", { sessionId: e.params.sessionId }).catch(() => {});
      });
      await send("Page.startScreencast", { format: "jpeg", quality: 80 });
      await sleep(ms);
      await send("Page.stopScreencast");
      off();
      return n;
    },
    /** @param {number} n @param {number} ms @param {number} [step] */
    async edgeChanges(n, ms, step = RASTER_NOISE) {
      const { cssVisualViewport: vp } = await send("Page.getLayoutMetrics");
      const [x, y, w, h] = [vp.pageX, vp.pageY, vp.clientWidth, vp.clientHeight];
      const strips = [{ x, y, width: w, height: EDGE_PX }, { x, y: y + h - EDGE_PX, width: w, height: EDGE_PX }, { x, y, width: EDGE_PX, height: h }, { x: x + w - EDGE_PX, y, width: EDGE_PX, height: h }];
      const edges = async () => {
        const px = [];
        for (const clip of strips) px.push(pngPixels((await send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } })).data));
        return px;
      };
      const differ = (/** @type {Uint8Array[]} */ a, /** @type {Uint8Array[]} */ b, noise = RASTER_NOISE) => a.some((px, k) => px.some((v, j) => Math.abs(v - b[k][j]) > noise));
      await send("Runtime.evaluate", { expression: `for (const e of document.getElementsByTagName("baton-overlay")) e.setAttribute("data-shot", "1")` });
      const bare = await edges();
      await send("Runtime.evaluate", { expression: `for (const e of document.getElementsByTagName("baton-overlay")) e.removeAttribute("data-shot")` });
      let changes = 0;
      let drawn = true;
      /** @type {Uint8Array[]} */
      let last = [];
      for (let i = 0; i < n; i++) {
        if (i) await sleep(ms);
        const now = await edges();
        drawn &&= differ(now, bare);
        if (last.length && differ(now, last, step)) changes++;
        last = now;
      }
      return { changes, drawn };
    },
    /** @param {{ x: number, y: number, width: number, height: number }} clip */
    async litDelta(clip) {
      const grab = async () => pngPixels((await send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } })).data);
      await send("Runtime.evaluate", { expression: `for (const e of document.getElementsByTagName("baton-overlay")) e.setAttribute("data-shot", "1")` });
      const bare = await grab();
      await send("Runtime.evaluate", { expression: `for (const e of document.getElementsByTagName("baton-overlay")) e.removeAttribute("data-shot")` });
      const lit = await grab();
      return lit.reduce((sum, v, j) => sum + Math.abs(v - bare[j]), 0) / lit.length;
    },
    async haloClass() {
      const nodes = await tree();
      const cls = (/** @type {any} */ n) => n.attributes?.[(n.attributes ?? []).indexOf("class") + 1] ?? "";
      return cls(nodes.find((n) => /^halo\b/.test(cls(n))));
    },
    /** @param {string} fn */
    async onRimCanvas(fn) {
      const canvas = (await tree()).find((n) => n.nodeName === "CANVAS");
      if (!canvas) return "no canvas";
      const { object } = await send("DOM.resolveNode", { backendNodeId: canvas.backendNodeId });
      return (await send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: fn, returnByValue: true })).result.value;
    },
    /** Whether a run holds the page, waiting up to `ms` for it to be `want`. @param {number} [ms] @param {boolean} [want] */
    async runHolds(ms = 5000, want = true) {
      for (const t0 = Date.now(); ; await sleep(100)) {
        const { result } = await send("Runtime.evaluate", { expression: `!!document.querySelector("baton-overlay")?.hasAttribute("data-run")`, returnByValue: true });
        if (result.value === want || Date.now() - t0 >= ms) return result.value;
      }
    },
    /** A picture of what the person sees, overlay included. @param {string} name */
    async still(name) {
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      const file = path.join(OUT, `${name}.png`);
      fs.writeFileSync(file, Buffer.from(data, "base64"));
      return file;
    },
    /** @param {string} cls @param {string} prop */
    async style(cls, prop) {
      await send("DOM.enable");
      await send("CSS.enable");
      const nodes = (await tree()).filter((n) => (n.attributes ?? []).join(" ").split(/\s+/).includes(cls));
      const out = [];
      for (const n of nodes) {
        const { computedStyle } = await send("CSS.getComputedStyleForNode", { nodeId: n.nodeId });
        out.push(computedStyle.find((/** @type {any} */ s) => s.name === prop)?.value);
      }
      return out;
    },
    async marks() {
      await send("DOM.enable");
      await send("CSS.enable");
      const nodes = await tree();
      const cls = (/** @type {any} */ n) => n.attributes?.[(n.attributes ?? []).indexOf("class") + 1] ?? "";
      const color = async (/** @type {any} */ n, /** @type {string} */ prop) =>
        (await send("CSS.getComputedStyleForNode", { nodeId: n.nodeId })).computedStyle.find((/** @type {any} */ s) => s.name === prop)?.value;
      const pointer = nodes.find((n) => /^cursor\b/.test(cls(n)));
      const drawing = nodes.find((n) => n.parentId === pointer.nodeId);
      return {
        outline: await color(nodes.find((n) => cls(n) === "outline"), "border-top-color"),
        ring: await color(nodes.find((n) => /^ring\b/.test(cls(n))), "border-top-color"),
        cursor: await color(nodes.find((n) => n.parentId === drawing.nodeId), "fill"),
      };
    },
    close: () => cdp.close(),
  };
}

const FIXTURE = `await p.goto("about:blank"); await p.evaluate(() => {
  document.body.innerHTML = '<style>body{margin:0;font:15px system-ui}main{padding:40px}#under{position:fixed;left:50%;bottom:16px;translate:-50% 0;width:240px;height:32px;font:inherit}</style>'
    + '<main><h1>Overlay fixture</h1><button id="save">Save</button></main><button id="under">Under the bar</button>';
  window.clicks = [];
  for (const b of document.querySelectorAll("button")) b.addEventListener("click", (e) => window.clicks.push({ id: b.id || b.textContent, trusted: e.isTrusted }));
});`;

const TAGS = `await p.goto("about:blank"); await p.evaluate(() => {
  document.body.innerHTML = '<style>body{margin:0;font:15px system-ui;height:3000px}button{position:fixed;font:inherit;padding:8px 14px}#tall{left:30%;top:0;width:40%;height:100vh}#far{position:absolute;top:1600px;left:200px}</style>'
    + '<button id="mid" style="left:45%;top:45%">Middle</button><button id="tl" style="left:0;top:0">Top left</button><button id="bottom" style="left:30%;bottom:0">Bottom</button>'
    + '<button id="right" style="right:0;top:30%">Right edge</button><button id="far">Far down</button>';
});`;

const sampler = frontmost(path.dirname(home));
const sampledFrom = Date.now();
/** When each check ran, in ms since sampling began, to place a frontmost sample that went wrong. @type {[string, number][]} */
const phases = [];
try {
  const created = run(`const t = await taskSpace("overlay e2e"); await t.page("p1").goto("https://example.com"); console.log(JSON.stringify({ id: t.spaceId, target: t.page("p1").targetId }));`);
  const { id, target } = JSON.parse(created.out);
  const human = await person(target);
  const waitBar = async (/** @type {(b: any) => boolean} */ ok, ms = 4000) => {
    const t0 = Date.now();
    for (;;) {
      const b = await human.bar().catch(() => ({ present: false }));
      if (ok(b) || Date.now() - t0 > ms) return { ...b, ms: Date.now() - t0 };
      await sleep(50);
    }
  };
  const sites = [
    ["example.com", `await p.goto("https://example.com");`],
    ["example.com reloaded", `await p.reload();`],
    ["github.com (strict CSP)", `await p.goto("https://github.com/alibaba/page-agent");`],
    ["github.com reloaded", `await p.reload();`],
    ["github.com in-app navigation", `out.r = await p.click("a[href='/alibaba/page-agent/issues'] >> nth=0"); await p.waitForURL(/issues/);`],
    ["SPA (TodoMVC React)", `await p.goto("https://todomvc.com/examples/react/dist/"); await p.fill("loc=role:textbox", "buy milk"); await p.press("loc=role:textbox", "Enter");`],
    ["SPA route change", `await p.click("loc=role:link[name='Active']"); await p.waitForURL(/active/);`],
    ["SPA reloaded", `await p.reload();`],
  ];
  for (const [name, body] of sites) {
    const step = agent(id, `${body} out.url = await p.url();`);
    const b = await waitBar((x) => x.label === "Agent driving");
    check(`d1 halo and bar on ${name}`, step.code === 0 && b.label === "Agent driving" && b.buttons.join() === "Take over,Stop", { url: step.json?.url, err: step.err, bar: b, still: await human.still(`d1-${name.replace(/\W+/g, "-")}`) });
  }

  const gh = agent(id, `await p.goto("https://github.com/alibaba/page-agent"); out.snap = await p.snapshot(); out.console = await p.console({ level: "error" });`);
  check("k5 github renders and its scripts run with the overlay on", gh.code === 0 && /link "Issues/.test(gh.json?.snap ?? "") && !/Content Security Policy.*(baton|overlay)/i.test(JSON.stringify(gh.json?.console ?? "")), { errors: gh.json?.console });
  const { changes: idle, drawn: idleDrawn } = await human.edgeChanges(8, 300, FLOW_STEP);
  await human.runHolds(5000, false);
  const clicking = agentLater(id, `for (let i = 0; i < 25; i++) await p.click("loc=role:heading[name='About']");`);
  await human.runHolds();
  const { changes: whileClicking, drawn: clickDrawn } = await human.edgeChanges(8, 300, FLOW_STEP);
  const stillClicking = await human.runHolds(0);
  const clicked6 = /** @type {{ code: number, err: string }} */ (await clicking);
  const aboutTag = /** @type {any} */ (await human.tag());
  check("a tag without a label names the element as a person reads it, never its selector", aboutTag.shown && aboutTag.text === "Clicking “About” heading" && !/loc=|role:|\[|#|>>/.test(aboutTag.text), { text: aboutTag.text });
  check("edge light flows while the agent drives on github.com, and while it clicks", idle === 7 && whileClicking === 7 && idleDrawn && clickDrawn && stillClicking && clicked6.code === 0, { idle, whileClicking, idleDrawn, clickDrawn, stillClicking, err: clicked6.err, still: await human.still("halo-agent-github") });
  baton(env, "space", String(id), "takeover");
  await waitBar((x) => x.label === "You're driving");
  await sleep(600);
  const { changes: held, drawn: heldDrawn } = await human.edgeChanges(6, 200);
  const released = await human.onRimCanvas("function () { return 'still here'; }");
  check("halo holds still while the person drives, and the rim has given its canvas and context back", held === 0 && heldDrawn && released === "no canvas", { held, heldDrawn, released, still: await human.still("halo-user-github") });
  baton(env, "space", String(id), "release");
  await waitBar((x) => x.label === "Agent driving");
  await human.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await sleep(800);
  const { changes: reducedFrames, drawn: reducedDrawn } = await human.edgeChanges(6, 200);
  await human.send("Emulation.setEmulatedMedia", { features: [] });
  check("prefers-reduced-motion holds the halo still while the agent drives", reducedFrames === 0 && reducedDrawn, { reducedFrames, reducedDrawn });

  const CORNERS = `await p.goto("about:blank"); await p.evaluate(() => { document.body.innerHTML = '<button id="ne" style="position:fixed;right:16px;top:16px">Cart</button><button id="sw" style="position:fixed;left:16px;bottom:16px">Back</button>'; });`;
  const { cssVisualViewport: vv } = await human.send("Page.getLayoutMetrics");
  const ne = { x: vv.clientWidth - 240, y: 0, width: 240, height: 48 };
  const sw = { x: 0, y: vv.clientHeight - 48, width: 240, height: 48 };
  const toNe = agent(id, `${CORNERS} await p.click("#ne"); out.ok = true;`);
  await sleep(1200);
  const atNe = { ne: await human.litDelta(ne), sw: await human.litDelta(sw), still: await human.still("rim-swell-top-right") };
  const toSw = agent(id, `await p.click("#sw"); out.ok = true;`);
  await sleep(1200);
  const atSw = { ne: await human.litDelta(ne), sw: await human.litDelta(sw), still: await human.still("rim-swell-bottom-left") };
  check("the rim swells on the side of the element the agent clicks, and follows it to the next", toNe.code === 0 && toSw.code === 0 && atNe.ne > 2 * atNe.sw && atSw.sw > 2 * atSw.ne, { atNe, atSw });

  const lost = await human.onRimCanvas("function () { const gl = this.getContext('webgl2'); (window.__batonLose = gl.getExtension('WEBGL_lose_context')).loseContext(); return gl.isContextLost(); }");
  await sleep(600);
  const lostHalo = await human.haloClass();
  const { changes: lostFrames, drawn: lostDrawn } = await human.edgeChanges(4, 300);
  const lostStill = await human.still("rim-context-lost");
  const restoredCall = await human.onRimCanvas("function () { window.__batonLose.restoreContext(); return true; }");
  await sleep(600);
  const restored = await human.haloClass();
  check("with its WebGL context lost the CSS halo turns instead, and the rim comes back on restore", lost === true && !/\bgl\b/.test(lostHalo) && lostDrawn && lostFrames === 3 && restoredCall === true && /\bgl\b/.test(restored), { lost, lostHalo, lostFrames, lostDrawn, restored, still: lostStill });

  const shotFile = path.join(OUT, "d3-agent-screenshot.png");
  const shot = agent(id, `await p.goto("https://example.com"); out.snap = await p.snapshot({ scope: "full_page" }); await p.screenshot({ path: ${JSON.stringify(shotFile)} });`);
  await waitBar((x) => x.present);
  await human.send("Runtime.evaluate", { expression: `for (const e of document.getElementsByTagName("baton-overlay")) e.setAttribute("data-shot", "1")` });
  await sleep(100);
  const { data: bare } = await human.send("Page.captureScreenshot", { format: "png" });
  await human.send("Runtime.evaluate", { expression: `for (const e of document.getElementsByTagName("baton-overlay")) e.removeAttribute("data-shot")` });
  const withOverlay = await human.still("d3-what-the-person-sees");
  check("d3 snapshot has none of the overlay's words", shot.code === 0 && !/Agent driving|Take over|baton-overlay/i.test(shot.json?.snap ?? "x"), { snapshotTail: (shot.json?.snap ?? "").slice(-200) });
  check("d3 screenshot is the page alone (same pixels as the page with the overlay hidden)", fs.readFileSync(shotFile).equals(Buffer.from(bare, "base64")), { shotFile, withOverlay });

  const tagPage = agent(id, `${TAGS} out.ok = true;`);
  await waitBar((x) => x.label === "Agent driving");
  const [vw, vh] = (await human.send("Runtime.evaluate", { expression: "[innerWidth, innerHeight]", returnByValue: true })).result.value;
  /** @param {string} sel */
  const rect = async (sel) => JSON.parse((await human.send("Runtime.evaluate", { expression: `JSON.stringify(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect())`, returnByValue: true })).result.value);
  /** @typedef {{ left: number, top: number, right: number, bottom: number }} Box */
  const inView = (/** @type {Box} */ b) => b.left >= 7.5 && b.top >= 7.5 && b.right <= vw - 7.5 && b.bottom <= vh - 7.5;
  const apart = (/** @type {Box} */ a, /** @type {Box} */ b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
  const rings = (/** @type {Box} */ o, /** @type {Box} */ r) => Math.abs(o.left - (r.left - 4)) <= 1.5 && Math.abs(o.top - (r.top - 4)) <= 1.5 && Math.abs(o.right - (r.right + 4)) <= 1.5 && Math.abs(o.bottom - (r.bottom + 4)) <= 1.5;
  /** @param {string} sel @param {string} body */
  const tagAfter = async (sel, body) => {
    const r = agent(id, body);
    await sleep(100);
    return { code: r.code, err: r.err, t: /** @type {any} */ (await human.tag()), el: await rect(sel) };
  };
  const labelled = await tagAfter("#mid", `await p.click("#mid", { label: "Save the order" });`);
  check("tag beside the element the agent clicks: the agent's label, the step number, below it, off it", labelled.code === 0 && labelled.t.shown && labelled.t.text === "Save the order" && /^#\d+$/.test(labelled.t.n) && !labelled.t.when && rings(labelled.t.outline, labelled.el) && labelled.t.tag.top >= labelled.el.bottom && inView(labelled.t.tag) && apart(labelled.t.tag, labelled.el), {
    ...labelled, still: await human.still("tag-labelled"),
  });
  const plain = await tagAfter("#mid", `await p.hover("#mid");`);
  check("tag without a label names the action and its element", plain.code === 0 && plain.t.shown && plain.t.text === "Pointing at “Middle” button" && rings(plain.t.outline, plain.el), { text: plain.t.text });
  for (const [sel, where] of [["#tl", "below"], ["#bottom", "above"], ["#right", "inside the window"]]) {
    const e = await tagAfter(sel, `await p.click(${JSON.stringify(sel)});`);
    const side = where === "below" ? e.t.tag.top >= e.el.bottom : where === "above" ? e.t.tag.bottom <= e.el.top : true;
    check(`tag on an element at the window's edge (${sel}) goes ${where}, off the element and the bar`, e.code === 0 && e.t.shown && rings(e.t.outline, e.el) && inView(e.t.tag) && apart(e.t.tag, e.el) && apart(e.t.tag, e.t.dock) && side, {
      ...e, still: await human.still(`tag-edge-${sel.slice(1)}`),
    });
  }
  const tall = await tagAfter("#tall", `await p.evaluate(() => document.body.append(Object.assign(document.createElement("button"), { id: "tall", textContent: "Tall" }))); await p.click("#tall");`);
  const mid = { x: (tall.el.left + tall.el.right) / 2, y: (tall.el.top + tall.el.bottom) / 2 };
  const onMiddle = tall.t.tag && mid.x >= tall.t.tag.left && mid.x <= tall.t.tag.right && mid.y >= tall.t.tag.top && mid.y <= tall.t.tag.bottom;
  check("tag on an element as tall as the window sits inside its edge, off the point a click aims at", tall.code === 0 && tall.t.shown && inView(tall.t.tag) && !onMiddle && apart(tall.t.tag, tall.t.dock), { ...tall, still: await human.still("tag-tall") });
  agent(id, `await p.evaluate(() => document.getElementById("tall").remove());`);
  const long = await tagAfter("#mid", `await p.click("#mid", { label: ${JSON.stringify("Review every line of the quarterly order export and confirm the totals match the invoice")} });`);
  const ellipsis = await human.style("tt", "text-overflow");
  check("tag with a long label is cut with … and stays inside the window", long.code === 0 && long.t.shown && inView(long.t.tag) && long.t.tag.right - long.t.tag.left <= 420 && ellipsis.every((v) => v === "ellipsis"), { box: long.t.tag, ellipsis, still: await human.still("tag-long-label") });
  const far = await tagAfter("#far", `await p.click("#far");`);
  await human.send("Runtime.evaluate", { expression: "scrollBy(0, 120)" });
  await sleep(200);
  const scrolled = /** @type {any} */ (await human.tag());
  const farNow = await rect("#far");
  check("tag follows its element when the page scrolls", far.t.shown && scrolled.shown && rings(scrolled.outline, farNow) && Math.abs(far.t.tag.top - scrolled.tag.top - 120) <= 2, { before: far.t.tag, after: scrolled.tag, el: farNow });
  const zeros = (/** @type {string[]} */ vs) => vs.length > 0 && vs.every((v) => v.split(",").every((d) => d.trim() === "0s"));
  let holding = false;
  const acting = agentLater(id, `await p.click("#mid"); await p.waitForTimeout(1500);`).finally(() => (holding = false));
  holding = true;
  let during = await human.style("tag", "transition-duration");
  while (holding && !zeros(during)) await sleep(100), (during = await human.style("tag", "transition-duration"));
  await acting;
  await sleep(300);
  const gliding = await human.style("tag", "transition-duration");
  check("tag jumps while a run holds the page (no motion during actions) and glides between runs", zeros(during) && !zeros(gliding), { during, gliding });
  const tagShot = path.join(OUT, "tag-agent-screenshot.png");
  const shotRun = agent(id, `await p.hover("#mid", { label: "Tag words probe" }); out.snap = await p.snapshot({ scope: "full_page" }); await p.screenshot({ path: ${JSON.stringify(tagShot)} });`);
  const shownThen = /** @type {any} */ (await human.tag());
  await human.send("Runtime.evaluate", { expression: `for (const e of document.getElementsByTagName("baton-overlay")) e.setAttribute("data-shot", "1")` });
  await sleep(100);
  const { data: tagBare } = await human.send("Page.captureScreenshot", { format: "png" });
  await human.send("Runtime.evaluate", { expression: `for (const e of document.getElementsByTagName("baton-overlay")) e.removeAttribute("data-shot")` });
  check("tag stays out of the agent's screenshot and snapshot", shotRun.code === 0 && shownThen.shown && shownThen.text === "Tag words probe" && !/Tag words probe|Pointing at/.test(shotRun.json?.snap ?? "x") && fs.readFileSync(tagShot).equals(Buffer.from(tagBare, "base64")), { err: shotRun.err });
  const navigated = agent(id, `await p.goto("https://example.com");`);
  await waitBar((x) => x.label === "Agent driving");
  const fresh = /** @type {any} */ (await human.tag());
  const onNew = await tagAfter("a", `await p.hover("a");`);
  check("tag after a navigation: the new page starts without one, and the next step there gets it", navigated.code === 0 && !fresh.shown && onNew.code === 0 && onNew.t.shown && rings(onNew.t.outline, onNew.el), { fresh, onNew, still: await human.still("tag-after-navigation") });

  const fix = agent(id, `${FIXTURE} out.ok = true;`);
  const atBottom = await waitBar((x) => x.label === "Agent driving");
  const pointed = agent(id, `await p.hover("#under", { label: "Press the button under the bar" });`);
  await sleep(400);
  const aside = await human.barState();
  const asideStill = await human.still("k1-bar-aside-for-the-step");
  await human.approach();
  const reached = await human.barState();
  await human.moveTo(20, 20);
  await sleep(700);
  check("the bar fades aside while the element the agent acts on is under it, and comes back for a person's hand", pointed.code === 0 && aside.aside && !reached.aside, { aside, reached, still: asideStill });
  const underBar = agent(id, `const [w, h] = await p.evaluate(() => [innerWidth, innerHeight]); await p.click("#under"); await p.mouse.click(Math.round(w / 2), h - 32); await p.click("#save"); out.clicks = await p.evaluate(() => window.clicks); out.control = null;`);
  const c = underBar.json?.clicks ?? [];
  const cleared = await human.barState();
  check("k1 clicks under the bar reach the page, trusted, and do not press Take over", fix.code === 0 && c.length === 3 && c.every((/** @type {any} */ k) => k.trusted) && c[0].id === "under" && c[1].id === "under" && space(id)?.control === null && !cleared.aside, {
    clicks: c, bar: atBottom, cleared, err: underBar.err, still: await human.still("k1-clicks-under-the-bar"),
  });

  await human.runHolds(5000, false);
  const running = agentLater(id, `await p.waitForTimeout(2500); await p.click("#save", { label: "Save the form" });`);
  await human.runHolds();
  await sleep(300);
  await human.press("Take over");
  let s = space(id);
  for (let i = 0; i < 40 && s?.control !== "user"; i++) await sleep(50), (s = space(id));
  const blocked = /** @type {{ code: number, err: string }} */ (await running);
  const user = await waitBar((x) => x.label === "You're driving");
  let next = /** @type {any} */ (await human.tag());
  for (let i = 0; i < 40 && !next.shown; i++) await sleep(50), (next = await human.tag());
  const save = await rect("#save");
  check("d2 Take over on the bar makes the space the user's, as baton space takeover does", s?.control === "user" && s?.state === "waiting", { status: s });
  check("d2 the running script stops hard at its next step (exit 5), and a When you return tag points at that step's element", blocked.code === 5 && user.buttons.join() === "Return to agent,Stop" && next.shown && next.when && next.text === "Save the form" && rings(next.outline, save) && inView(next.tag) && apart(next.tag, save) && apart(next.tag, next.dock) && user.panel.length === 0, {
    err: blocked.err, bar: user, next, still: await human.still("d2-you-are-driving-next-step"),
  });
  await human.send("Runtime.evaluate", { expression: `document.getElementById("save").remove()` });
  const card = await waitBar((x) => x.panel.length > 0, 3000);
  check("d2 with the step's element gone, the next-step card names the step instead", card.panel.some((/** @type {string} */ t) => /^Save the form$/.test(t)) && !(/** @type {any} */ (await human.tag())).shown, { bar: card, still: await human.still("d2-next-step-card") });
  const widths = await human.dockWidths();
  check("the next-step card is as wide as the bar, edges in line", Math.abs(widths.panel.left - widths.bar.left) <= 0.5 && Math.abs(widths.panel.right - widths.bar.right) <= 0.5, widths);
  /**
   * Adds `setup`'s element to the page, focuses what `focus` returns, and says whether the next-step card
   * stepped aside, then whether it came back once the element is gone. @param {string} setup @param {string} focus
   */
  const asideFor = async (setup, focus) => {
    await human.send("Runtime.evaluate", { expression: `(() => { const el = (${setup})(); el.id = "probe"; document.body.append(el); })()` });
    await sleep(1300);
    await human.send("Runtime.evaluate", { expression: `(${focus})(document.getElementById("probe")).focus()` });
    await sleep(200);
    const focused = (await human.bar()).panelAside;
    await human.send("Runtime.evaluate", { expression: `document.getElementById("probe").remove()` });
    await sleep(200);
    return { focused, after: (await human.bar()).panelAside };
  };
  const field = await asideFor(
    `() => Object.assign(document.createElement("textarea"), { style: "position:fixed;left:20%;bottom:40px;width:60%;height:120px" })`,
    `(el) => el`,
  );
  check("d2 the next step steps aside while the field it would cover has focus", field.focused && !field.after, field);
  const shadowApp = await asideFor(
    `() => { const h = document.createElement("div"); h.style = "position:fixed;inset:0;background:#111"; h.attachShadow({ mode: "open" }).innerHTML = '<button style="margin:90px 40px">Inside</button>'; return h; }`,
    `(el) => el.shadowRoot.querySelector("button")`,
  );
  const frame = await asideFor(
    `() => Object.assign(document.createElement("iframe"), { style: "position:fixed;inset:0;width:100%;height:100%;border:0", srcdoc: '<input style="margin:90px 40px">' })`,
    `(el) => el.contentDocument.querySelector("input")`,
  );
  const editor = await asideFor(
    `() => Object.assign(document.createElement("div"), { contentEditable: "true", style: "position:fixed;left:0;right:0;top:8%;height:88vh;background:#222" })`,
    `(el) => el`,
  );
  check("d2 the next step stays for focus in a page-wide web component, an iframe or a tall editor", !shadowApp.focused && !frame.focused && !editor.focused, { shadowApp, frame, editor });
  const shadowField = await asideFor(
    `() => { const h = document.createElement("div"); h.style = "position:fixed;inset:0;pointer-events:none"; h.attachShadow({ mode: "open" }).innerHTML = '<textarea style="position:fixed;left:20%;bottom:40px;width:60%;height:120px;pointer-events:auto"></textarea>'; return h; }`,
    `(el) => el.shadowRoot.querySelector("textarea")`,
  );
  check("d2 the next step steps aside for a field under it inside a page-wide web component", shadowField.focused && !shadowField.after, shadowField);
  const between = agent(id, `await p.url();`);
  check("d2 a run started while the user drives stops hard (exit 5)", between.code === 5 && /taken control/.test(between.err), { err: between.err });
  await human.send("Runtime.evaluate", {
    expression: `{ const b = Object.assign(document.createElement("button"), { id: "save", textContent: "Save" }); b.addEventListener("click", (e) => window.clicks.push({ id: "save", trusted: e.isTrusted })); document.querySelector("main").append(b); }`,
  });
  await human.press("Return to agent");
  s = space(id);
  for (let i = 0; i < 40 && s?.control !== null; i++) await sleep(50), (s = space(id));
  const back = agent(id, `await p.click("#save"); out.clicks = (await p.evaluate(() => window.clicks)).length;`);
  check("d2 Return to agent gives the space back, as baton space release does, and the agent goes on", s?.control === null && back.code === 0, { status: s, err: back.err });
  const again = await waitBar((x) => x.label === "Agent driving");
  check("d2 the bar says Agent driving again", again.label === "Agent driving", { bar: again });

  const agentBar = await human.barState();
  baton(env, "space", String(id), "takeover");
  const cliUser = await waitBar((x) => x.label === "You're driving");
  await sleep(500);
  const userBar = await human.barState();
  const centred = (/** @type {{ left: number, right: number, bottom: number }} */ b) => Math.abs((b.left + b.right) / 2 - vw / 2) <= 1 && Math.abs(b.bottom - (vh - 10)) <= 1;
  check("the bar sits at the bottom centre while the agent drives and while the person drives, in the same place", centred(agentBar) && centred(userBar) && agentBar.bottom === userBar.bottom, { agentBar, userBar, vw, vh });
  check("c1 baton space takeover and the bar's Take over end in the same state and bar", space(id)?.control === "user" && cliUser.buttons.join() === "Return to agent,Stop" && cliUser.panel.length === 0 && !(/** @type {any} */ (await human.tag())).shown, { bar: cliUser, still: await human.still("c1-cli-takeover-no-next-step") });
  await human.send("Runtime.evaluate", { expression: `document.getElementById("under").focus()` });
  await sleep(400);
  const focusAside = await human.barState();
  const focusStill = await human.still("user-focus-under-the-bar");
  await human.send("Runtime.evaluate", { expression: `document.activeElement.blur()` });
  await sleep(400);
  const blurred = await human.barState();
  check("while the person drives, the bar fades aside for a focused field under it and comes back when it blurs", focusAside.aside && !blurred.aside, { focusAside, blurred, still: focusStill });
  baton(env, "space", String(id), "release");
  await waitBar((x) => x.label === "Agent driving");
  await human.runHolds(5000, false);
  const pending = agentLater(id, `await p.waitForTimeout(2500); await p.click("#under", { label: "Press the button under the bar" });`);
  await human.runHolds();
  await sleep(300);
  baton(env, "space", String(id), "takeover");
  await pending;
  await waitBar((x) => x.label === "You're driving");
  await sleep(400);
  const nextUnder = /** @type {any} */ (await human.tag());
  const userAside = await human.barState();
  check("while the person drives, the bar stays for them even when the agent's next step is under it", nextUnder.shown && nextUnder.when && !userAside.aside, { nextUnder, userAside, still: await human.still("user-next-step-under-the-bar") });
  const warmth = await human.warmthAround(userAside);
  check("no amber from the step's outline shows around the bar while the person drives", warmth <= 12, { warmth });
  await human.press("Return to agent");
  await waitBar((x) => x.label === "Agent driving");
  const resumed = agent(id, `await p.hover("#under", { label: "Press the button under the bar" });`);
  await sleep(400);
  const handedBack = await human.barState();
  check("after Return to agent with the pointer still on the bar, the bar steps aside for the agent's element under it", resumed.code === 0 && handedBack.aside, { handedBack, err: resumed.err });
  await human.moveTo(20, 20);

  const before = baton(env, "overlay");
  const off = agent(id, `await p.click("#save");`);
  const offShown = await human.style("cursor", "opacity");
  baton(env, "overlay", "--cursor", "on");
  await sleep(300);
  const recording = human.record(2600, path.join(OUT, "d4-cursor"));
  await sleep(300);
  // Not spawnSync: the screencast needs this process to answer each frame while the run clicks.
  const clicked = /** @type {{ code: number }} */ (await agentLater(id, `await p.click("loc=role:heading"); await p.click("#save");`));
  const onShown = await human.style("cursor", "opacity");
  const frames = await recording;
  baton(env, "overlay", "--cursor", "off");
  check("d4 the cursor is off by default and shows with baton overlay --cursor on", before.cursor === false && off.code === 0 && offShown.every((v) => v === "0") && clicked.code === 0 && onShown.every((v) => v === "1"), {
    off: offShown, on: onShown, frames, dir: path.join(OUT, "d4-cursor"),
  });

  baton(env, "overlay", "--cursor", "on");
  /** @param {string} bg */
  const marksOn = async (bg) => {
    const r = agent(id, `await p.evaluate((bg) => { document.body.style.background = bg; }, ${JSON.stringify(bg)}); await p.click("#save"); out.ok = true;`);
    await sleep(200);
    return { code: r.code, err: r.err, ...(await human.marks()), still: await human.still(`marks-on-${bg.slice(1)}`) };
  };
  const onLight = await marksOn("#ffffff");
  const onDark = await marksOn("#121212");
  await human.send("Runtime.evaluate", { expression: `document.body.style.background = ""` });
  baton(env, "overlay", "--cursor", "off");
  check("the step's outline, the ring and the pointer take the rim's light-page amber (#c9781a, #e0912a) on a white page, and its dark-page amber (#f0b45c) once the page goes dark under the agent", onLight.code === 0 && onDark.code === 0
    && onLight.outline === "rgba(201, 120, 26, 0.95)" && onLight.ring === "rgb(201, 120, 26)" && onLight.cursor === "rgb(224, 145, 42)"
    && onDark.outline === "rgba(240, 180, 92, 0.95)" && onDark.ring === "rgb(240, 180, 92)" && onDark.cursor === "rgb(240, 180, 92)", { onLight, onDark });

  const motion = async () => ({
    halo: await human.style("vol", "transition-duration"),
    turn: await human.style("vol", "animation-name"),
    dock: await human.style("dock", "transition-duration"),
    cursor: await human.style("cursor", "transition-duration"),
    ring: await human.style("ring", "animation-name"),
    tag: await human.style("tag", "transition-duration"),
  });
  await human.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const still = await motion();
  await human.send("Emulation.setEmulatedMedia", { features: [] });
  const moving = await motion();
  const zero = (/** @type {string[]} */ vs) => vs.length > 0 && vs.every((v) => v.split(",").every((d) => d.trim() === "0s"));
  const none = (/** @type {string[]} */ vs) => vs.length > 0 && vs.every((v) => v === "none");
  check("d6 prefers-reduced-motion turns the halo's, the bar's, the tag's and the pointer's motion off", zero(still.halo) && none(still.turn) && zero(still.dock) && zero(still.cursor) && zero(still.tag) && !zero(moving.halo) && !none(moving.turn) && !zero(moving.dock) && !zero(moving.cursor) && !zero(moving.tag), { reduced: still, normal: moving });

  const kept = JSON.parse(run(`const t = await taskSpace("overlay e2e kept"); await t.page("p1").goto("https://example.com"); const target = t.page("p1").targetId; await t.finish({ keep: ["p1"] }); console.log(JSON.stringify({ id: t.spaceId, target }));`).out);
  const keptPage = await person(kept.target);
  await sleep(1500);
  const keptBar = await keptPage.bar();
  check("a page that finish({ keep }) leaves to the user carries no overlay", !keptBar.present, { bar: keptBar });
  keptPage.close();
  baton(env, "space", String(kept.id), "stop");

  await human.press("Stop");
  await sleep(1500);
  const gone = space(id);
  const after = agent(id, `await p.url();`);
  check("d2 Stop on the bar stops the space, as baton space stop does", gone === undefined && after.code === 5 && /stopped/.test(after.err), { err: after.err });

  const fronts = sampler.stop();
  const chromePid = baton(env, "status").browser.pid;
  const front = fronts.flatMap(([pid], i) => (pid === chromePid ? [i * 250] : []));
  check("k3 the agent Chrome never became the frontmost app", front.length === 0, { samples: fronts.length, frontAtMs: front, phases });
  human.close();
} finally {
  stopBrowser(env);
}
const failed = rows.filter((r) => !r.ok);
console.log(JSON.stringify({ passed: rows.length - failed.length, failed: failed.map((r) => r.name) }));
process.exit(failed.length ? 1 : 0);
