#!/usr/bin/env node
// A stand-in for the baton CLI that prints contract-shaped JSON
// (docs/design/app-contract.md), so the app runs without touching a real
// Chrome profile or Baton home. State lives in BATON_FAKE_STATE.
//
//   BATON_CLI=$PWD/app/dev/fake-baton.js app/build/Baton.app/Contents/MacOS/baton
//
// Space 7 runs: it logs one action every BATON_FAKE_STEP_MS (default 4 s) and
// its preview cursor follows them. Space 8 asks for help with an OTP
// BATON_FAKE_HANDOFF_MS after the state file is created (default 20 s), which
// exercises the waiting notification. BATON_FAKE_SPACES=0 starts with no
// spaces. BATON_FAKE_PREVIEW_BUSY_AFTER_MS makes previews fail with page-busy
// after that long, as when a page shows alert(). BATON_FAKE_FAIL=<command> makes that command fail;
// BATON_FAKE_IMPORTED=1 starts as already imported; BATON_FAKE_LOG=<file>
// appends one line per call. `space <id> live` serves the live view protocol
// (fake-live.js) with the preview image as the page.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveLive } from "./fake-live.js";

const STATE_FILE = process.env.BATON_FAKE_STATE ?? join(tmpdir(), "baton-fake.json");
const HANDOFF_AFTER_MS = Number(process.env.BATON_FAKE_HANDOFF_MS ?? 20_000);
const STEP_MS = Number(process.env.BATON_FAKE_STEP_MS ?? 4_000);
const PREVIEW_DIR = new URL("preview/", import.meta.url);

const BACKOFFICE = "https://backoffice.example.com";
const TRELLO = "https://trello.com";

/** Each space's scripted actions. Cursor coordinates are in the 960x600 preview image. */
const SCRIPTS = {
  7: [
    { page: "p1", action: "goto", label: null, target: `${BACKOFFICE}/orders/search`, receipt: { url: { from: "about:blank", to: `${BACKOFFICE}/orders/search` }, title: { from: "", to: "Orders · Acme Back Office" } }, cursor: null },
    { page: "p1", action: "fill", label: "กรอก เลขที่คำสั่งซื้อ", target: "textbox เลขที่คำสั่งซื้อ", receipt: {}, cursor: { x: 384, y: 224 } },
    { page: "p1", action: "click", label: "คลิก ค้นหา", target: "button ค้นหา", receipt: { url: { from: `${BACKOFFICE}/orders/search`, to: `${BACKOFFICE}/orders/search` } }, cursor: { x: 874, y: 361 } },
    { page: "p1", action: "wait", label: null, target: "load", receipt: null, cursor: null },
    { page: "p1", action: "wait", label: null, target: "text ผลการค้นหา", receipt: null, cursor: null },
    { page: "p1", action: "innerText", label: null, target: "table", receipt: null, cursor: null },
    { page: "p1", action: "click", label: "คลิก ดูรายละเอียด", target: "button ดูรายละเอียด", receipt: { dialogs: { from: 0, to: 1 }, popups: ["p2"] }, cursor: { x: 838, y: 519 } },
    { page: "p2", action: "goto", label: null, target: `${BACKOFFICE}/login`, receipt: { url: { from: "about:blank", to: `${BACKOFFICE}/login` } }, cursor: null },
    { page: "p1", action: "click", label: "คลิก คำสั่งซื้อ", target: "link คำสั่งซื้อ", receipt: {}, cursor: { x: 90, y: 135 } },
    { page: "p1", action: "wait", label: null, target: "text ผลการค้นหา", receipt: null, cursor: null, outcome: "timeout" },
  ],
  8: [
    { page: "p1", action: "goto", label: "เปิดบอร์ด Storefront-Redesign", target: `${TRELLO}/b/x2/storefront-redesign`, receipt: { url: { from: `${TRELLO}/b/x2/storefront-redesign`, to: `${TRELLO}/login` } }, cursor: null },
    { page: "p1", action: "fill", label: "กรอกอีเมล", target: "textbox Email", receipt: null, cursor: { x: 480, y: 300 } },
    { page: "p1", action: "click", label: "คลิก ดำเนินการต่อ", target: "button Continue", receipt: { url: { from: `${TRELLO}/login`, to: `${TRELLO}/login/otp` } }, cursor: { x: 480, y: 384 } },
  ],
  9: [
    { page: "p1", action: "goto", label: "เปิด Hacker News", target: "https://news.ycombinator.com/", receipt: { url: { from: "about:blank", to: "https://news.ycombinator.com/" } }, cursor: null },
    { page: "p1", action: "innerText", label: "อ่านหัวข้อข่าว", target: "table.itemlist", receipt: null, cursor: null },
  ],
};
const PREVIEWS = { 7: "backoffice.jpg", 8: "otp.jpg", 9: "backoffice.jpg" };
const HELP_REASON = "Enter the 6-digit code Trello sent to the phone ending in 4821.";

const page = (label, url, title) => ({ label, targetId: `T-${label}-${title.length}`, url, title });

function freshState() {
  const now = Date.now();
  const ago = (s) => new Date(now - s * 1000).toISOString();
  const spaces = [
    { id: 7, name: "ค้นคำสั่งซื้อ AC-2609-0011", agent: "Claude", startedAt: ago(41), control: null, helpReason: null, live: true, steps: 7,
      pages: [page("p1", `${BACKOFFICE}/orders/search`, "Orders · Acme Back Office"), page("p2", `${BACKOFFICE}/login`, "Login")] },
    { id: 8, name: "Trello: เปิดการ์ด Storefront", agent: "Codex", startedAt: ago(190), control: null, helpReason: null, live: true, steps: 3, helpPending: true,
      pages: [page("p1", `${TRELLO}/login/otp`, "Two-step verification | Trello")] },
    { id: 9, name: "สรุปข่าว Hacker News", agent: "Claude", startedAt: ago(1250), control: null, helpReason: null, live: false, steps: 2,
      pages: [page("p1", "https://news.ycombinator.com/", "Hacker News")] },
  ];
  return {
    createdAt: now,
    browser: { state: "running", pid: 51234, port: 9333, rssMB: 612 },
    spaces: process.env.BATON_FAKE_SPACES === "0" ? [] : spaces,
    imported: process.env.BATON_FAKE_IMPORTED ? { at: new Date().toISOString(), from: "Default", filter: { kind: "all", except: ["kasikornbank.com", "mail.google.com", "1password.com"] } } : null,
  };
}

const state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : freshState();
for (const s of state.spaces) {
  if (s.helpPending && Date.now() - state.createdAt > HANDOFF_AFTER_MS) {
    s.helpPending = false;
    if (s.control === null) Object.assign(s, { control: "user", helpReason: HELP_REASON });
  }
}
const save = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));

function derivedState(s) {
  if (s.control === "stopped") return "stopped";
  if (s.control === "user") return "waiting";
  return s.live ? "running" : "idle";
}

/** The action log as the lease holder would have written it: running spaces gain one line per STEP_MS, newest 200 kept. */
function actionLines(s) {
  const script = s.script ?? SCRIPTS[s.id] ?? [];
  if (script.length === 0) return [];
  const grown = derivedState(s) === "running" ? Math.floor((Date.now() - state.createdAt) / STEP_MS) : 0;
  const count = s.steps + grown;
  const started = Date.parse(s.startedAt);
  const spacing = derivedState(s) === "running" ? STEP_MS : 3000;
  const lines = [];
  for (let i = Math.max(0, count - 200); i < count; i++) {
    const step = script[i % script.length];
    const t = new Date(started + 2000 + i * spacing).toISOString();
    lines.push({ t, page: step.page, action: step.action, label: step.label, target: step.target, outcome: step.outcome ?? "ok", receipt: step.receipt, cursor: step.cursor });
  }
  return lines;
}

const previewFile = (s) => new URL(s.preview ?? PREVIEWS[s.id], PREVIEW_DIR);

/** The image is always the 960x600 render, so --width is accepted and ignored. */
function preview(s) {
  if (Date.now() - state.createdAt > Number(process.env.BATON_FAKE_PREVIEW_BUSY_AFTER_MS ?? Infinity)) fail("page-busy", "the page shows a JavaScript dialog", 1);
  const image = readFileSync(previewFile(s));
  const lines = actionLines(s);
  const last = lines.findLast((l) => l.cursor);
  const shown = s.pages.find((p) => p.label === (last?.page ?? "p1")) ?? s.pages[0];
  return {
    targetId: shown.targetId,
    label: shown.label,
    url: shown.url,
    title: shown.title,
    image: `data:image/jpeg;base64,${image.toString("base64")}`,
    width: 960,
    height: 600,
    cursor: last ? { ...last.cursor, label: last.label } : null,
  };
}

function fail(code, message, exit) {
  console.log(JSON.stringify({ error: { code, message } }));
  process.exit(exit);
}

const SITES = [
  ["trello.com", 412], ["github.com", 380], ["google.com", 300], ["mail.google.com", 260], ["atlassian.com", 190],
  ["kasikornbank.com", 88], ["scb.co.th", 40], ["pantip.com", 75], ["shopee.co.th", 70], ["1password.com", 12],
  ["notion.so", 66], ["figma.com", 51], ["slack.com", 49], ["outlook.com", 33], ["lazada.co.th", 28],
  ["youtube.com", 210], ["stackoverflow.com", 120], ["vercel.com", 22], ["paypal.com", 9], ["linear.app", 44],
];

const AGENTS = [
  { id: "claude-code", name: "Claude Code", kind: "skill", detected: true, installed: true, path: "~/.claude/skills/baton", target: null, via: null },
  { id: "codex", name: "Codex", kind: "skill", detected: true, installed: false, path: "~/.codex/skills/baton", target: null, via: null },
  { id: "cursor", name: "Cursor", kind: "skill", detected: false, installed: false, path: "~/.cursor/skills/baton", target: null, via: null },
  { id: "claude-desktop", name: "Claude Desktop", kind: "mcp", detected: true, installed: false, path: "~/Library/Application Support/Claude/claude_desktop_config.json", target: null, via: null },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const flag = (args, name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = (value) => console.log(JSON.stringify(value));

const [command, ...args] = process.argv.slice(2);
if (process.env.BATON_FAKE_LOG) appendFileSync(process.env.BATON_FAKE_LOG, `${Date.now()} ${process.argv.slice(2).join(" ")}\n`);
if (process.env.BATON_FAKE_FAIL === command) fail("error", `fake ${command} failure (BATON_FAKE_FAIL)`, 1);

switch (command) {
  case "status":
    out({
      home: "/tmp/fake-baton-home",
      browser: state.browser,
      spaces: state.spaces.map((s) => {
        const last = actionLines(s).at(-1);
        return {
          id: s.id, name: s.name, state: derivedState(s), control: s.control, leasePid: s.live ? 4400 + s.id : null,
          pages: s.pages, updatedAt: last?.t ?? s.startedAt,
          agent: s.agent, startedAt: s.startedAt,
          lastAction: last ? { t: last.t, action: last.action, label: last.label } : null,
          helpReason: s.control === "user" ? s.helpReason : null,
        };
      }),
      imported: state.imported,
    });
    break;
  case "profiles":
    out([{ dir: "Default", name: "Personal", lastUsed: true }, { dir: "Profile 1", name: "Work", lastUsed: false }]);
    break;
  case "sites":
    out(SITES.map(([domain, visits]) => ({ domain, visits, lastVisit: new Date().toISOString() })));
    break;
  case "import": {
    await sleep(1500);
    const only = flag(args, "--only");
    const except = flag(args, "--except");
    state.browser = { state: "stopped", pid: null, port: 9333, rssMB: null };
    state.imported = {
      at: new Date().toISOString(),
      from: flag(args, "--from") ?? "Default",
      filter: only ? { kind: "only", domains: only.split(",") } : { kind: "all", except: except ? except.split(",") : [] },
    };
    save();
    out({ items: { cookies: 812, history: 1196, bookmarks: 40, favicons: 300, topSites: null, indexedDB: 24 } });
    break;
  }
  case "agents":
    out(AGENTS);
    break;
  case "setup": {
    await sleep(600);
    const chosen = (flag(args, "--agents") ?? "").split(",").filter(Boolean);
    const results = { "claude-code": "installed", codex: "unchanged", cursor: "conflict", "claude-desktop": "installed" };
    out({
      agents: AGENTS.filter((a) => chosen.includes(a.id)).map((a) => ({ id: a.id, kind: a.kind, path: a.path, result: results[a.id], restart: a.kind === "mcp" && results[a.id] === "installed" ? a.name : null })),
      cli: args.includes("--cli") ? { path: "~/.local/bin/baton", result: "installed" } : null,
    });
    break;
  }
  case "space": {
    const [id, action] = args;
    const space = state.spaces.find((s) => s.id === Number(id));
    if (!space) {
      if (action === "stop") out({ id: Number(id), control: "stopped" });
      else fail("not-found", `no task space ${id}`, 1);
      break;
    }
    if (action === "actions") {
      const since = flag(args, "--since");
      out(actionLines(space).filter((l) => !since || l.t > since));
      break;
    }
    if (action === "preview") {
      out(preview(space));
      break;
    }
    if (action === "live") {
      if (space.pages.length === 0) fail("not-found", `task space ${id} has no open page`, 1);
      serveLive({
        id: space.id,
        read: () => JSON.parse(readFileSync(STATE_FILE, "utf8")).spaces.find((s) => s.id === space.id) ?? null,
        image: () => readFileSync(previewFile(space)),
        log: process.env.BATON_FAKE_LOG,
      });
      break;
    }
    if (action === "takeover") Object.assign(space, { control: "user", helpReason: null });
    else if (action === "release") Object.assign(space, { control: space.control === "user" ? null : space.control, helpReason: null });
    else if (action === "stop") state.spaces = state.spaces.filter((s) => s !== space);
    else if (action !== "show") fail("usage", `unknown space action ${action}`, 2);
    if (action !== "show") space.helpPending = false;
    save();
    out({ id: space.id, control: action === "stop" ? "stopped" : space.control, ...(action === "show" ? { targetId: space.pages[0]?.targetId } : {}) });
    break;
  }
  case "stop":
    state.browser = { state: "stopped", pid: null, port: 9333, rssMB: null };
    save();
    console.log("stopped");
    break;
  default:
    fail("usage", `fake baton does not know "${command}"`, 2);
}
if (!existsSync(STATE_FILE)) save();
