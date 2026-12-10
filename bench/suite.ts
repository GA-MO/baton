import { countTokens } from "@anthropic-ai/tokenizer";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AB, BATON, LABEL, RESULTS, S, STATE, abEnv, bEnv, exec, gitHead, load } from "./env.ts";

const N = Number(process.env.N ?? 5);
const FILES = path.join(STATE, "files");
const OUT = path.join(STATE, "out");
const HELLO = path.join(FILES, "hello.txt");
mkdirSync(FILES, { recursive: true });
mkdirSync(OUT, { recursive: true });
writeFileSync(HELLO, "hello world!");

type Call = { ms: number; out: string; code: number };
type Res = { ok: boolean; ms: number; calls: number; chars: number; tokens: number; note: string; extra: Record<string, number> };

class Run {
  ms = 0; calls = 0; chars = 0; tokens = 0; note = ""; extra: Record<string, number> = {};
  see(c: Call) { this.ms += c.ms; this.calls++; this.chars += c.out.length; this.tokens += countTokens(c.out); return c; }
  done(ok: boolean, note = ""): Res { return { ok, ms: this.ms, calls: this.calls, chars: this.chars, tokens: this.tokens, note: note || this.note, extra: this.extra }; }
}


let session = "suite";
const ab = (r: Run, ...args: string[]) => r.see(exec([AB, "--session", session, ...args], abEnv));
const abb = (r: Run, cmds: string[][]) => r.see(exec([AB, "--session", session, "batch", "--bail"], abEnv, JSON.stringify(cmds)));
const abQuiet = (...args: string[]) => exec([AB, "--session", session, ...args], abEnv);

let space = 0;
const prelude = () => `const t = await taskSpace(${space}); const p = t.page("p1");\n`;
const bt = (r: Run, script: string) => r.see(exec([...BATON, "run", "--timeout", "90000"], bEnv, prelude() + script));
const btQuiet = (script: string) => exec([...BATON, "run", "--timeout", "90000"], bEnv, prelude() + script);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const abRef = (out: string, role: string, name: string) =>
  out.match(new RegExp(`${role} "${esc(name)}" \\[(?:[^\\]]*, )?ref=(e\\d+)`))?.[1] ?? "e0";
const bRef = (out: string, role: string, name: string) =>
  out.match(new RegExp(`${role} "${esc(name)}"(?: \\[[^\\]@]*\\])* \\[@(e\\d+)\\]`))?.[1] ?? "e0";

const abOpen = (r: Run, path: string, mode = "-i") => abb(r, [["open", path.startsWith("http") ? path : S + path], ["snapshot", mode]]);
const bOpen = (r: Run, path: string, opts = "") =>
  bt(r, `await p.goto(${JSON.stringify(path.startsWith("http") ? path : S + path)}); console.log(await p.snapshot(${opts}));`);

type Scenario = { name: string; group: string; n?: number; ab: () => Res; baton: () => Res };
const scenarios: Scenario[] = [];
const add = (s: Scenario) => scenarios.push(s);

for (const [label, want, n] of [["Quick", "done quick", N], ["Slow", "done slow", N], ["Fetch", "done fetch true", N], ["Steps", "done steps", N], ["Very slow", "done very slow", 3]] as const) {
  add({
    group: "wait", name: `async ${label}: read right after click`, n,
    ab: () => { const r = new Run(); const o = abOpen(r, "/async.html"); const c = abb(r, [["click", `@${abRef(o.out, "button", label)}`], ["get", "text", "#out"]]); return r.done(c.out.includes(want)); },
    baton: () => { const r = new Run(); const o = bOpen(r, "/async.html"); const c = bt(r, `const rc = await p.click("@${bRef(o.out, "button", label)}"); console.log(JSON.stringify(rc)); console.log(await p.innerText("#out"));`); return r.done(c.out.includes(want), c.out.match(/"settled":\{[^}]*\}/)?.[0] ?? ""); },
  });
  add({
    group: "wait", name: `async ${label}: with the guide's explicit wait`, n,
    ab: () => { const r = new Run(); const o = abOpen(r, "/async.html"); const c = abb(r, [["click", `@${abRef(o.out, "button", label)}`], ["wait", "--text", want], ["get", "text", "#out"]]); return r.done(c.out.includes(want)); },
    baton: () => { const r = new Run(); const o = bOpen(r, "/async.html"); const c = bt(r, `await p.click("@${bRef(o.out, "button", label)}"); await p.waitForSelector(${JSON.stringify(`text=${want}`)}); console.log(await p.innerText("#out"));`); return r.done(c.out.includes(want)); },
  });
}

add({
  group: "safety", name: "covered button, ref: refuses fast and names the cover",
  ab: () => { const r = new Run(); const o = abOpen(r, "/covered.html"); const c = ab(r, "click", `@${abRef(o.out, "button", "Pay now")}`); const f = abQuiet("eval", "window.clicks").out; r.extra.failMs = Math.round(c.ms); return r.done(c.code !== 0 && !f.includes("1") && /banner|cover/i.test(c.out), c.out.trim().slice(0, 160)); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/covered.html"); const c = bt(r, `await p.click("@${bRef(o.out, "button", "Pay now")}");`); const f = btQuiet(`console.log(await p.evaluate(() => window.clicks))`).out; r.extra.failMs = Math.round(c.ms); return r.done(c.code !== 0 && !f.trim().endsWith("1") && /banner|cover/i.test(c.out), c.out.trim().slice(0, 160)); },
});
add({
  group: "safety", name: "covered button, text locator",
  ab: () => { const r = new Run(); abOpen(r, "/covered.html"); const c = ab(r, "find", "text", "Pay now", "click"); r.extra.failMs = Math.round(c.ms); return r.done(c.code !== 0 && /banner|cover/i.test(c.out), c.out.trim().slice(0, 160)); },
  baton: () => { const r = new Run(); bOpen(r, "/covered.html"); const c = bt(r, `await p.click("text=Pay now");`); r.extra.failMs = Math.round(c.ms); return r.done(c.code !== 0 && /banner|cover/i.test(c.out), c.out.trim().slice(0, 160)); },
});
add({
  group: "safety", name: "disabled button: refuses fast and says disabled",
  ab: () => { const r = new Run(); const o = abOpen(r, "/disabled.html"); const c = ab(r, "click", `@${abRef(o.out, "button", "Send")}`); r.extra.failMs = Math.round(c.ms); return r.done(c.code !== 0 && /disabled/i.test(c.out), c.out.trim().slice(0, 160)); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/disabled.html"); const c = bt(r, `await p.click("@${bRef(o.out, "button", "Send")}");`); r.extra.failMs = Math.round(c.ms); return r.done(c.code !== 0 && /disabled/i.test(c.out), c.out.trim().slice(0, 160)); },
});
add({
  group: "safety", name: "two 'Delete' buttons: text locator must not pick one",
  ab: () => { const r = new Run(); abOpen(r, "/ambiguous.html"); const c = ab(r, "find", "text", "Delete", "click"); return r.done(c.code !== 0, c.out.trim().slice(0, 160)); },
  baton: () => { const r = new Run(); bOpen(r, "/ambiguous.html"); const c = bt(r, `await p.click("text=Delete");`); return r.done(c.code !== 0, c.out.trim().slice(0, 160)); },
});

add({
  group: "actions", name: "button 3000px below the fold",
  ab: () => { const r = new Run(); const o = abOpen(r, "/offscreen.html"); const c = abb(r, [["click", `@${abRef(o.out, "button", "Bottom button")}`], ["get", "text", "#out"]]); return r.done(c.out.includes("clicked bottom"), c.code ? c.out.slice(0, 160) : ""); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/offscreen.html", `{ scope: "full_page" }`); const c = bt(r, `await p.click("@${bRef(o.out, "button", "Bottom button")}"); console.log(await p.innerText("#out"));`); return r.done(c.out.includes("clicked bottom"), c.code ? c.out.slice(0, 160) : ""); },
});
add({
  group: "wait", name: "button rendered 1.2 s after load, click by text at once",
  ab: () => { const r = new Run(); ab(r, "open", `${S}/late.html`); const c = abb(r, [["find", "text", "Go", "click"], ["wait", "--text", "late ok"], ["get", "text", "#out"]]); return r.done(c.out.includes("late ok"), c.code ? c.out.slice(0, 160) : ""); },
  baton: () => { const r = new Run(); const c = bt(r, `await p.goto("${S}/late.html"); await p.click("text=Go"); console.log(await p.innerText("#out"));`); return r.done(c.out.includes("late ok"), c.code ? c.out.slice(0, 160) : ""); },
});
add({
  group: "wait", name: "button rendered 1.2 s after load, guide: wait for it first",
  ab: () => { const r = new Run(); ab(r, "open", `${S}/late.html`); const c = abb(r, [["wait", "--text", "Go"], ["find", "text", "Go", "click"], ["wait", "--text", "late ok"], ["get", "text", "#out"]]); return r.done(c.out.includes("late ok"), c.code ? c.out.slice(0, 160) : ""); },
  baton: () => { const r = new Run(); const c = bt(r, `await p.goto("${S}/late.html"); await p.click("text=Go"); console.log(await p.innerText("#out"));`); return r.done(c.out.includes("late ok"), c.code ? c.out.slice(0, 160) : ""); },
});
add({
  group: "actions", name: "same-origin + cross-origin iframes via snapshot refs",
  ab: () => {
    const r = new Run(); const o = abOpen(r, "/iframe.html");
    const c = abb(r, [["fill", `@${abRef(o.out, "textbox", "Coupon")}`, "SAVE10"], ["click", `@${abRef(o.out, "button", "Apply")}`], ["click", `@${abRef(o.out, "button", "Confirm payment")}`], ["snapshot"]]);
    return r.done(c.out.includes("applied SAVE10") && c.out.includes("cross ok"), o.out.includes("Confirm payment") ? "" : "cross-origin frame missing from snapshot");
  },
  baton: () => {
    const r = new Run(); const o = bOpen(r, "/iframe.html");
    const c = bt(r, `await p.fill("@${bRef(o.out, "textbox", "Coupon")}", "SAVE10"); await p.click("@${bRef(o.out, "button", "Apply")}"); await p.click("@${bRef(o.out, "button", "Confirm payment")}"); console.log(await p.snapshot());`);
    return r.done(c.out.includes("applied SAVE10") && c.out.includes("cross ok"), o.out.includes("Confirm payment") ? "" : "cross-origin frame missing from snapshot");
  },
});
for (const [label, file] of [["same-origin", "/only-same.html"], ["cross-origin", "/only-cross.html"]] as const) {
  add({
    group: "navigation", name: `goto a page whose only content is a ${label} iframe`,
    ab: () => { const r = new Run(); const c = ab(r, "open", S + file); r.extra.gotoMs = Math.round(c.ms); return r.done(c.code === 0, c.code ? c.out.slice(0, 160) : ""); },
    baton: () => { const r = new Run(); const c = bt(r, `const s = Date.now(); const rc = await p.goto("${S}${file}"); console.log(JSON.stringify({ ms: Date.now() - s, settled: rc.settled }));`); const j = JSON.parse(c.out.trim().split("\n").pop() || "{}"); r.extra.gotoMs = j.ms ?? 0; return r.done(c.code === 0 && j.settled && !j.settled.busy, j.settled?.busy ?? (c.code ? c.out.slice(0, 160) : "")); },
  });
}
add({
  group: "wait", name: "a Web Worker answers 0.8 s after the click: read right after",
  ab: () => { const r = new Run(); const o = abOpen(r, "/worker-fetch.html"); const c = abb(r, [["click", `@${abRef(o.out, "button", "Ask worker")}`], ["get", "text", "#out"]]); return r.done(c.out.includes("worker true")); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/worker-fetch.html"); const c = bt(r, `const rc = await p.click("@${bRef(o.out, "button", "Ask worker")}"); console.log(JSON.stringify(rc.settled)); console.log(await p.innerText("#out"));`); return r.done(c.out.includes("worker true"), c.out.match(/\{"ms":[^}]*\}/)?.[0] ?? ""); },
});
add({
  group: "actions", name: "click a button on a still page (receipt time)",
  ab: () => { const r = new Run(); const o = abOpen(r, "/controls.html"); const c = ab(r, "click", `@${abRef(o.out, "button", "Review")}`); r.extra.clickMs = Math.round(c.ms); return r.done(c.code === 0); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/controls.html"); const c = bt(r, `const s = Date.now(); const rc = await p.click("@${bRef(o.out, "button", "Review")}"); console.log(JSON.stringify({ ms: Date.now() - s, settled: rc.settled }));`); const j = JSON.parse(c.out.trim().split("\n").pop() || "{}"); r.extra.clickMs = j.ms ?? 0; return r.done(c.code === 0, c.code ? c.out.slice(0, 160) : ""); },
});
add({
  group: "actions", name: "open shadow DOM form",
  ab: () => { const r = new Run(); const o = abOpen(r, "/shadow.html"); const c = abb(r, [["fill", `@${abRef(o.out, "textbox", "Email")}`, "a@b.co"], ["click", `@${abRef(o.out, "button", "Subscribe")}`], ["wait", "--text", "subscribed"], ["snapshot"]]); return r.done(c.out.includes("subscribed a@b.co")); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/shadow.html"); const c = bt(r, `await p.fill("@${bRef(o.out, "textbox", "Email")}", "a@b.co"); await p.click("@${bRef(o.out, "button", "Subscribe")}"); console.log(await p.snapshot());`); return r.done(c.out.includes("subscribed a@b.co")); },
});
add({
  group: "actions", name: "select + checkbox + radio",
  ab: () => { const r = new Run(); const o = abOpen(r, "/controls.html"); const c = abb(r, [["select", `@${abRef(o.out, "combobox", "Country")}`, "Thailand"], ["check", `@${abRef(o.out, "checkbox", "Agree to terms")}`], ["click", `@${abRef(o.out, "radio", "Express")}`], ["click", `@${abRef(o.out, "button", "Review")}`], ["get", "text", "#out"]]); return r.done(c.out.includes("Thailand|true|exp"), c.code ? c.out.slice(0, 160) : ""); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/controls.html"); const c = bt(r, `await p.selectOption("@${bRef(o.out, "combobox", "Country")}", "Thailand"); await p.click("@${bRef(o.out, "checkbox", "Agree to terms")}"); await p.click("@${bRef(o.out, "radio", "Express")}"); await p.click("@${bRef(o.out, "button", "Review")}"); console.log(await p.innerText("#out"));`); return r.done(c.out.includes("Thailand|true|exp"), c.code ? c.out.slice(0, 160) : ""); },
});
add({
  group: "actions", name: "custom dropdown: Radix-style select + cmdk combobox",
  ab: () => { const r = new Run(); const o = abOpen(r, "/dropdowns.html"); const c = abb(r, [["click", `@${abRef(o.out, "combobox", "Status")}`], ["find", "role", "option", "click", "--name", "Paid"], ["click", `@${abRef(o.out, "combobox", "Category")}`], ["find", "role", "option", "click", "--name", "Garden"], ["click", `@${abRef(o.out, "button", "Review")}`], ["get", "text", "#out"]]); return r.done(c.out.includes("Paid|Garden"), c.code ? c.out.slice(0, 160) : ""); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/dropdowns.html"); const c = bt(r, `await p.selectOption("@${bRef(o.out, "combobox", "Status")}", "Paid"); await p.selectOption("@${bRef(o.out, "combobox", "Category")}", "Garden"); await p.click("@${bRef(o.out, "button", "Review")}"); console.log(await p.innerText("#out"));`); return r.done(c.out.includes("Paid|Garden"), c.code ? c.out.slice(0, 160) : ""); },
});
add({
  group: "actions", name: "Thai text into input + contenteditable",
  ab: () => { const r = new Run(); const o = abOpen(r, "/editor.html"); const c = abb(r, [["fill", `@${abRef(o.out, "textbox", "Title")}`, "สรุปยอดขาย"], ["fill", `@${abRef(o.out, "textbox", "Body")}`, "สวัสดีครับ ทดสอบภาษาไทย"], ["click", `@${abRef(o.out, "button", "Preview")}`], ["get", "text", "#out"]]); return r.done(c.out.includes("สรุปยอดขาย / สวัสดีครับ ทดสอบภาษาไทย"), c.out.split("\n").filter(Boolean).pop() ?? ""); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/editor.html"); const c = bt(r, `await p.fill("@${bRef(o.out, "textbox", "Title")}", "สรุปยอดขาย"); await p.fill("@${bRef(o.out, "textbox", "Body")}", "สวัสดีครับ ทดสอบภาษาไทย"); await p.click("@${bRef(o.out, "button", "Preview")}"); console.log(await p.innerText("#out"));`); return r.done(c.out.includes("สรุปยอดขาย / สวัสดีครับ ทดสอบภาษาไทย"), c.out.split("\n").filter(Boolean).slice(-2, -1)[0] ?? ""); },
});
add({
  group: "files", name: "upload a file",
  ab: () => { const r = new Run(); ab(r, "open", `${S}/upload.html`); const c = abb(r, [["upload", "#f", HELLO], ["get", "text", "#out"]]); return r.done(c.out.includes("hello.txt 12")); },
  baton: () => { const r = new Run(); const c = bt(r, `await p.goto("${S}/upload.html"); await p.setInputFiles("#f", [${JSON.stringify(HELLO)}]); console.log(await p.innerText("#out"));`); return r.done(c.out.includes("hello.txt 12")); },
});
add({
  group: "files", name: "download a CSV",
  ab: () => { const r = new Run(); rmSync(path.join(OUT, "ab.csv"), { force: true }); const o = abOpen(r, "/download.html"); ab(r, "download", `@${abRef(o.out, "link", "Export CSV")}`, path.join(OUT, "ab.csv")); return r.done(existsSync(path.join(OUT, "ab.csv")) && readFileSync(path.join(OUT, "ab.csv"), "utf8").includes("Somchai")); },
  baton: () => { const r = new Run(); rmSync(path.join(OUT, "b.csv"), { force: true }); const o = bOpen(r, "/download.html"); bt(r, `const dl = p.waitForEvent("download", { timeout: 30000 }); await p.click("@${bRef(o.out, "link", "Export CSV")}"); await (await dl).saveAs(${JSON.stringify(path.join(OUT, "b.csv"))}); console.log("saved");`); return r.done(existsSync(path.join(OUT, "b.csv")) && readFileSync(path.join(OUT, "b.csv"), "utf8").includes("Somchai")); },
});
add({
  group: "tabs", name: "target=_blank popup: read the new tab",
  ab: () => { const r = new Run(); const o = abOpen(r, "/popup.html"); const c = abb(r, [["click", `@${abRef(o.out, "link", "Open guide")}`], ["tab"]]); const id = [...c.out.matchAll(/\b(t\d+)\b/g)].map((m) => m[1]).pop() ?? "t2"; const g = abb(r, [["tab", id], ["get", "text", "h1"]]); abQuiet("tab", "close", id); return r.done(g.out.includes("Guide opened"), c.out.includes("Guide") ? "" : "click output had no new-tab note"); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/popup.html"); const c = bt(r, `const pop = p.waitForEvent("popup"); await p.click("@${bRef(o.out, "link", "Open guide")}"); const p2 = await pop; console.log(await p2.innerText("h1")); await p2.close();`); return r.done(c.out.includes("Guide opened")); },
});
add({
  group: "dialogs", name: "confirm() accept",
  ab: () => { const r = new Run(); const o = abOpen(r, "/dialogs.html"); const c = abb(r, [["click", `@${abRef(o.out, "button", "Delete")}`], ["dialog", "accept"], ["get", "text", "#out"]]); return r.done(c.out.includes("deleted"), c.code ? c.out.slice(0, 160) : ""); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/dialogs.html"); const c = bt(r, `const rc = await p.click("@${bRef(o.out, "button", "Delete")}"); if (rc.dialog) await p.acceptDialog(); console.log(await p.innerText("#out"));`); return r.done(c.out.includes("deleted"), c.code ? c.out.slice(0, 160) : ""); },
});
add({
  group: "dialogs", name: "prompt() with an answer",
  ab: () => { const r = new Run(); const o = abOpen(r, "/dialogs.html"); const c = abb(r, [["click", `@${abRef(o.out, "button", "Name")}`], ["dialog", "accept", "Somchai"], ["get", "text", "#out"]]); return r.done(c.out.includes("hello Somchai"), c.code ? c.out.slice(0, 160) : ""); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/dialogs.html"); const c = bt(r, `const rc = await p.click("@${bRef(o.out, "button", "Name")}"); if (rc.dialog) await p.acceptDialog("Somchai"); console.log(await p.innerText("#out"));`); return r.done(c.out.includes("hello Somchai"), c.code ? c.out.slice(0, 160) : ""); },
});
add({
  group: "actions", name: "SPA pushState route, then form on the new view",
  ab: () => { const r = new Run(); const o = abOpen(r, "/spa.html"); const s = abb(r, [["click", `@${abRef(o.out, "link", "Settings")}`], ["wait", "--text", "Display name"], ["snapshot", "-i"]]); const c = abb(r, [["fill", `@${abRef(s.out, "textbox", "Display name")}`, "Mali"], ["click", `@${abRef(s.out, "button", "Save")}`], ["get", "text", "#o"]]); return r.done(c.out.includes("saved Mali")); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/spa.html"); const s = bt(r, `await p.click("@${bRef(o.out, "link", "Settings")}"); console.log(await p.snapshot());`); const c = bt(r, `await p.fill("@${bRef(s.out, "textbox", "Display name")}", "Mali"); await p.click("@${bRef(s.out, "button", "Save")}"); console.log(await p.innerText("#o"));`); return r.done(c.out.includes("saved Mali")); },
});
add({
  group: "refs", name: "list re-rendered (same names): click with the old ref",
  ab: () => { const r = new Run(); const o = abOpen(r, "/rerender.html"); abb(r, [["click", `@${abRef(o.out, "button", "Refresh list")}`]]); let c = abb(r, [["click", `@${abRef(o.out, "button", "Beta")}`], ["get", "text", "#out"]]); if (!c.out.includes("picked Beta")) { const s = ab(r, "snapshot", "-i"); c = abb(r, [["click", `@${abRef(s.out, "button", "Beta")}`], ["get", "text", "#out"]]); } return r.done(c.out.includes("picked Beta")); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/rerender.html"); bt(r, `await p.click("@${bRef(o.out, "button", "Refresh list")}");`); let c = bt(r, `await p.click("@${bRef(o.out, "button", "Beta")}"); console.log(await p.innerText("#out"));`); if (!c.out.includes("picked Beta")) { const s = bt(r, `console.log(await p.snapshot());`); c = bt(r, `await p.click("@${bRef(s.out, "button", "Beta")}"); console.log(await p.innerText("#out"));`); } return r.done(c.out.includes("picked Beta")); },
});
add({
  group: "actions", name: "hover menu, then click the revealed item",
  ab: () => { const r = new Run(); const o = abOpen(r, "/hover.html"); const s = abb(r, [["hover", `@${abRef(o.out, "button", "Account")}`], ["snapshot", "-i"]]); const c = abb(r, [["click", `@${abRef(s.out, "link", "Billing")}`], ["get", "text", "#out"]]); return r.done(c.out.includes("billing open")); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/hover.html"); const s = bt(r, `await p.hover("@${bRef(o.out, "button", "Account")}"); console.log(await p.snapshot());`); const c = bt(r, `await p.hover("@${bRef(o.out, "button", "Account")}"); await p.click("@${bRef(s.out, "link", "Billing")}"); console.log(await p.innerText("#out"));`); return r.done(c.out.includes("billing open")); },
});
add({
  group: "actions", name: "HTML5 drag and drop",
  ab: () => { const r = new Run(); ab(r, "open", `${S}/dnd.html`); const c = abb(r, [["drag", "#card", "#done"], ["get", "text", "#out"]]); return r.done(c.out.includes("moved"), c.code ? c.out.slice(0, 160) : ""); },
  baton: () => { const r = new Run(); const c = bt(r, `await p.goto("${S}/dnd.html"); await p.dragAndDrop("#card", "#done"); console.log(await p.innerText("#out"));`); return r.done(c.out.includes("moved"), c.code ? c.out.slice(0, 160) : ""); },
});
add({
  group: "actions", name: "type then Enter submits",
  ab: () => { const r = new Run(); const o = abOpen(r, "/keyboard.html"); const c = abb(r, [["fill", `@${abRef(o.out, "textbox", "Query")}`, "mango"], ["press", "Enter"], ["get", "text", "#out"]]); return r.done(c.out.includes("searched mango")); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/keyboard.html"); const c = bt(r, `await p.fill("@${bRef(o.out, "textbox", "Query")}", "mango"); await p.press("@${bRef(o.out, "textbox", "Query")}", "Enter"); console.log(await p.innerText("#out"));`); return r.done(c.out.includes("searched mango"), c.code ? c.out.slice(0, 160) : ""); },
});
add({
  group: "actions", name: "infinite scroll until 'Item 55' exists",
  ab: () => { const r = new Run(); ab(r, "open", `${S}/infinite.html`); for (let i = 0; i < 12; i++) { const c = abb(r, [["scroll", "down", "1500"], ["wait", "400"], ["snapshot", "-c"]]); if (c.out.includes("Item 55")) return r.done(true); } return r.done(false); },
  baton: () => { const r = new Run(); const c = bt(r, `await p.goto("${S}/infinite.html"); for (let i = 0; i < 12 && !(await p.evaluate(() => document.body.innerText.includes("Item 55"))); i++) { await p.mouse.wheel(0, 1500); await p.waitForTimeout(400); } console.log(await p.evaluate(() => document.body.innerText.includes("Item 55")));`); return r.done(c.out.trim().endsWith("true"), c.code ? c.out.slice(0, 160) : ""); },
});
add({
  group: "actions", name: "<dialog> modal form",
  ab: () => { const r = new Run(); const o = abOpen(r, "/modal.html"); const s = abb(r, [["click", `@${abRef(o.out, "button", "Edit profile")}`], ["snapshot", "-i"]]); const c = abb(r, [["fill", `@${abRef(s.out, "textbox", "Nickname")}`, "Noi"], ["click", `@${abRef(s.out, "button", "Save")}`], ["wait", "--text", "nick Noi"], ["get", "text", "#out"]]); return r.done(c.out.includes("nick Noi")); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/modal.html"); const s = bt(r, `await p.click("@${bRef(o.out, "button", "Edit profile")}"); console.log(await p.snapshot({ scope: "subtree", root: "loc=role:dialog" }));`); const c = bt(r, `await p.fill("@${bRef(s.out, "textbox", "Nickname")}", "Noi"); await p.click("@${bRef(s.out, "button", "Save")}"); console.log(await p.innerText("#out"));`); return r.done(c.out.includes("nick Noi")); },
});

add({
  group: "navigation", name: "server takes 3 s to send HTML",
  ab: () => { const r = new Run(); const c = abOpen(r, "/slow.html", "-c"); return r.done(c.out.includes("Slow page loaded")); },
  baton: () => { const r = new Run(); const c = bOpen(r, "/slow.html"); return r.done(c.out.includes("Slow page loaded")); },
});
add({
  group: "navigation", name: "302 → 302 redirect chain",
  ab: () => { const r = new Run(); const c = abb(r, [["open", `${S}/redirect`], ["get", "url"]]); return r.done(c.out.includes("/target.html")); },
  baton: () => { const r = new Run(); const c = bt(r, `await p.goto("${S}/redirect"); console.log(await p.url());`); return r.done(c.out.includes("/target.html")); },
});

add({
  group: "debug", name: "read console error, uncaught error, failed request",
  ab: () => { const r = new Run(); ab(r, "open", `${S}/errors.html`); const c = abb(r, [["wait", "300"], ["console"], ["errors"], ["network", "requests", "--filter", "fail"]]); return r.done(c.out.includes("boom") && c.out.includes("kaboom") && /fail[\s\S]*500|500[\s\S]*fail/.test(c.out), c.out.length > 600 ? "" : c.out.replace(/\s+/g, " ").slice(0, 200)); },
  baton: () => { const r = new Run(); const c = bt(r, `await p.goto("${S}/errors.html"); await p.waitForTimeout(300); console.log(await p.console({ level: "error", before: true })); console.log(await p.network({ failed: true }));`); return r.done(c.out.includes("boom") && c.out.includes("kaboom") && /fail[\s\S]*500|500[\s\S]*fail/.test(c.out), c.out.replace(/\s+/g, " ").slice(0, 200)); },
});
add({
  group: "debug", name: "web vitals of a page",
  ab: () => { const r = new Run(); ab(r, "open", `${S}/table.html`); const c = ab(r, "vitals", "--json"); return r.done(/lcp/i.test(c.out) && /cls/i.test(c.out), c.code ? c.out.slice(0, 160) : ""); },
  baton: () => { const r = new Run(); const c = bt(r, `await p.goto("${S}/table.html"); console.log(JSON.stringify(await p.metrics()));`); return r.done(/lcp/i.test(c.out) && /cls/i.test(c.out), c.code ? c.out.slice(0, 160) : ""); },
});
add({
  group: "debug", name: "emulate iPhone, read layout width",
  ab: () => { const r = new Run(); const prev = session; session = "emu"; const c = abb(r, [["set", "device", "iPhone 15"], ["open", `${S}/responsive.html`], ["get", "text", "#w"]]); abQuiet("close"); session = prev; const w = c.out.match(/screen (\d+)/)?.[1] ?? "?"; return r.done(w === "393", `screen ${w}`); },
  baton: () => { const r = new Run(); const c = bt(r, `await p.emulate({ device: "iphone-15" }); await p.goto("${S}/responsive.html"); console.log(await p.innerText("#w")); console.log(JSON.stringify((await p.layout()).scrollsHorizontally));`); const w = c.out.match(/screen (\d+)/)?.[1] ?? "?"; return r.done(w === "393", `screen ${w}`); },
});
add({
  group: "capture", name: "full-page screenshot of a 500-row table",
  ab: () => { const r = new Run(); rmSync(path.join(OUT, "ab.png"), { force: true }); ab(r, "open", `${S}/table.html`); ab(r, "screenshot", "--full", path.join(OUT, "ab.png")); const ok = existsSync(path.join(OUT, "ab.png")); r.extra.kb = ok ? Math.round(statSync(path.join(OUT, "ab.png")).size / 1024) : 0; return r.done(ok); },
  baton: () => { const r = new Run(); rmSync(path.join(OUT, "b.png"), { force: true }); bt(r, `await p.goto("${S}/table.html"); await p.screenshot({ path: ${JSON.stringify(path.join(OUT, "b.png"))}, fullPage: true });`); const ok = existsSync(path.join(OUT, "b.png")); r.extra.kb = ok ? Math.round(statSync(path.join(OUT, "b.png")).size / 1024) : 0; return r.done(ok); },
});
add({
  group: "data", name: "extract 5,000 rows as JSON (eval)",
  ab: () => { const r = new Run(); ab(r, "open", `${S}/huge.html`); const c = ab(r, "eval", "JSON.stringify([...document.querySelectorAll('tbody tr')].map(t=>[...t.cells].map(c=>c.textContent)))"); return r.done(c.out.includes("Customer 4999")); },
  baton: () => { const r = new Run(); const c = bt(r, `await p.goto("${S}/huge.html"); console.log(JSON.stringify(await p.evaluate(() => [...document.querySelectorAll("tbody tr")].map((t) => [...t.cells].map((c) => c.textContent)))));`); return r.done(c.out.includes("Customer 4999")); },
});
add({
  group: "snapshot", name: "5,000-row table: full-page snapshot",
  ab: () => { const r = new Run(); ab(r, "open", `${S}/huge.html`); const c = ab(r, "snapshot", "-c"); return r.done(c.out.includes("Customer 4999"), `${Math.round(c.out.length / 1000)}k chars`); },
  baton: () => { const r = new Run(); bt(r, `await p.goto("${S}/huge.html");`); const c = bt(r, `console.log(await p.snapshot({ scope: "full_page" }));`); return r.done(c.out.includes("Customer 4999"), `${Math.round(c.out.length / 1000)}k chars`); },
});
add({
  group: "snapshot", name: "500-row table: delta after adding a row",
  ab: () => { const r = new Run(); ab(r, "open", `${S}/table.html`); const f = abQuiet("snapshot", "--delta", "--full"); const c = abb(r, [["click", `@${abRef(f.out, "button", "Add row")}`], ["snapshot", "--delta"]]); return r.done(c.out.includes("New customer"), `${c.out.length} chars`); },
  baton: () => { const r = new Run(); const f = btQuiet(`await p.goto("${S}/table.html"); console.log(await p.snapshot({ scope: "full_page", delta: true }));`); const c = bt(r, `await p.click("@${bRef(f.out, "button", "Add row")}"); console.log(await p.snapshot({ scope: "full_page", delta: true }));`); return r.done(c.out.includes("New customer"), `${c.out.length} chars`); },
});
add({
  group: "snapshot", name: "Thai article: full snapshot tokens",
  ab: () => { const r = new Run(); const c = abOpen(r, "/thai.html", "-c"); return r.done(c.out.includes("ยืนยันการรับสินค้า")); },
  baton: () => { const r = new Run(); const c = bOpen(r, "/thai.html", `{ scope: "full_page" }`); return r.done(c.out.includes("ยืนยันการรับสินค้า")); },
});

add({
  group: "recovery", name: "page frozen 20 s by a busy loop: next command on a new page", n: 1,
  ab: () => { const r = new Run(); const o = abOpen(r, "/wedge.html"); ab(r, "click", `@${abRef(o.out, "button", "Freeze")}`); const c = abOpen(r, "/form.html"); return r.done(c.out.includes("Search"), c.out.includes("Search") ? "" : c.out.slice(0, 160)); },
  baton: () => { const r = new Run(); const o = bOpen(r, "/wedge.html"); bt(r, `await p.click("@${bRef(o.out, "button", "Freeze")}");`); const c = bOpen(r, "/form.html"); return r.done(c.out.includes("Search"), c.out.includes("Search") ? "" : c.out.slice(0, 160)); },
});

const REAL: [string, string][] = [
  ["https://example.com", "documentation examples"],
  ["https://news.ycombinator.com", "Hacker News"],
  ["https://github.com/vercel-labs/agent-browser", "agent-browser"],
  ["https://en.wikipedia.org/wiki/Bangkok", "Bangkok"],
  ["https://th.wikipedia.org/wiki/กรุงเทพมหานคร", "กรุงเทพมหานคร"],
  ["https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array", "Array"],
  ["https://www.npmjs.com/package/react", "react"],
  ["https://vercel.com", "Vercel"],
  ["https://pantip.com", "Pantip"],
  ["https://www.apple.com/th/", "Apple"],
];
for (const [url, want] of REAL) {
  const host = decodeURI(new URL(url).host + new URL(url).pathname).replace(/\/$/, "");
  add({
    group: "real", name: `open + snapshot: ${host}`, n: 3,
    ab: () => { const r = new Run(); const o = abOpen(r, url); const c = abQuiet("snapshot", "-c"); r.extra.compactTok = countTokens(c.out); r.extra.interactiveTok = countTokens(o.out); return r.done(o.out.includes(want) || c.out.includes(want), o.code ? o.out.slice(0, 120) : ""); },
    baton: () => { const r = new Run(); const o = bOpen(r, url); const c = btQuiet(`console.log(await p.snapshot({ scope: "full_page" }));`); r.extra.fullTok = countTokens(c.out); r.extra.viewportTok = countTokens(o.out); return r.done(o.out.includes(want) || c.out.includes(want), o.code ? o.out.slice(0, 120) : ""); },
  });
}
add({
  group: "real-task", name: "HN: open 'new', read the first story title", n: 3,
  ab: () => { const r = new Run(); ab(r, "open", "https://news.ycombinator.com"); const c = abb(r, [["find", "role", "link", "click", "--name", "new", "--exact"], ["wait", "--url", "**/newest"], ["get", "text", ".titleline > a"]]); return r.done(c.code === 0 && c.out.trim().length > 5, c.code ? c.out.slice(0, 160) : ""); },
  baton: () => { const r = new Run(); const c = bt(r, `await p.goto("https://news.ycombinator.com"); await p.click("loc=role:link[name='new']"); console.log(await p.url()); console.log(await p.innerText(".titleline > a >> nth=0"));`); return r.done(c.code === 0 && c.out.includes("newest"), c.code ? c.out.slice(0, 160) : ""); },
});
add({
  group: "real-task", name: "Wikipedia: search 'Chiang Mai' and land on the article", n: 3,
  ab: () => { const r = new Run(); ab(r, "open", "https://en.wikipedia.org/wiki/Main_Page"); const c = abb(r, [["fill", "#searchInput", "Chiang Mai"], ["press", "Enter"], ["wait", "--url", "**/Chiang_Mai"], ["get", "text", "h1"]]); return r.done(c.out.includes("Chiang Mai"), c.code ? c.out.slice(0, 160) : ""); },
  baton: () => { const r = new Run(); const c = bt(r, `await p.goto("https://en.wikipedia.org/wiki/Main_Page"); await p.fill("#searchInput", "Chiang Mai"); await p.press("#searchInput", "Enter"); await p.waitForURL(/Chiang_Mai/); console.log(await p.innerText("h1"));`); return r.done(c.out.includes("Chiang Mai"), c.code ? c.out.slice(0, 160) : ""); },
});
add({
  group: "real-task", name: "GitHub: open the Issues tab of a repo", n: 3,
  ab: () => { const r = new Run(); ab(r, "open", "https://github.com/vercel-labs/agent-browser"); const c = abb(r, [["find", "role", "link", "click", "--name", "Issues"], ["wait", "--url", "**/issues"], ["get", "url"]]); return r.done(c.out.includes("/issues"), c.code ? c.out.slice(0, 200) : ""); },
  baton: () => { const r = new Run(); const c = bt(r, `await p.goto("https://github.com/vercel-labs/agent-browser"); await p.click("loc=role:link[name*='Issues'] >> nth=0"); await p.waitForURL(/\\/issues/); console.log(await p.url());`); return r.done(c.out.includes("/issues"), c.code ? c.out.slice(0, 200) : ""); },
});

type Agg = { ok: string; ms: number; calls: number; tokens: number; chars: number; notes: string[]; extra: Record<string, number> };
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] ?? 0; };
function agg(rs: Res[]): Agg {
  const extra: Record<string, number> = {};
  for (const k of Object.keys(rs[0]?.extra ?? {})) extra[k] = median(rs.map((r) => r.extra[k] ?? 0));
  return { ok: `${rs.filter((r) => r.ok).length}/${rs.length}`, ms: Math.round(median(rs.map((r) => r.ms))), calls: median(rs.map((r) => r.calls)), tokens: median(rs.map((r) => r.tokens)), chars: median(rs.map((r) => r.chars)), notes: [...new Set(rs.map((r) => r.note).filter(Boolean))].slice(0, 2), extra };
}

const only = process.env.ONLY;
const file = path.join(RESULTS, `${LABEL}${only ? "-" + only.replace(/\W/g, "") : ""}.json`);
const out: Record<string, { group: string; load: number[]; ab: Agg; baton: Agg }> = {};
const meta = { label: LABEL, head: gitHead(), date: new Date().toISOString(), n: N, loadStart: load(), loadEnd: [] as number[] };
const save = () => writeFileSync(file, JSON.stringify({ meta, scenarios: out }, null, 2));
exec([AB, "close", "--all"], abEnv);
space = Number(exec([...BATON, "run"], bEnv, `console.log((await taskSpace("suite")).spaceId)`).out.trim().split("\n").pop());
abQuiet("open", "about:blank");
for (const s of scenarios) {
  if (only && !s.group.match(only) && !s.name.match(only)) continue;
  const at = load();
  const A: Res[] = [], B: Res[] = [];
  for (let i = 0; i < (s.n ?? N); i++) {
    const safe = (f: () => Res): Res => { try { return f(); } catch (e) { return { ok: false, ms: 0, calls: 0, chars: 0, tokens: 0, note: `harness: ${e}`, extra: {} }; } };
    if (i % 2) { B.push(safe(s.baton)); A.push(safe(s.ab)); } else { A.push(safe(s.ab)); B.push(safe(s.baton)); }
  }
  out[s.name] = { group: s.group, load: at, ab: agg(A), baton: agg(B) };
  const a = out[s.name]!.ab, b = out[s.name]!.baton;
  console.error(`${s.name.padEnd(62)} AB ${a.ok} ${String(a.ms).padStart(6)}ms ${a.calls}c ${a.tokens}t | Baton ${b.ok} ${String(b.ms).padStart(6)}ms ${b.calls}c ${b.tokens}t  load ${at[0]}`);
  meta.loadEnd = load();
  save();
}
exec([...BATON, "run"], bEnv, `await (await taskSpace(${space})).finish({ keep: [] })`);
abQuiet("close");
console.error(`wrote ${file}`);
