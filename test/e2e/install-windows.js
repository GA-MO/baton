import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const EVIDENCE = path.join(ROOT, "evidence");
const POWERSHELL = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const MAC_WORDS = /Library[\\/]|\/Applications|\.app\b|zprofile|zshrc|osascript|Full Disk Access|open -a|lsof|\bcurl\b|install\.sh|this Mac|Terminal\b|System Settings|Keychain|~\/\.local/;

const served = path.resolve(process.argv[2] ?? path.join(ROOT, "release"));
const release = JSON.parse(fs.readFileSync(path.join(served, "release.json"), "utf8"));
const { origin, repo, old: OLD, new: NEW } = release;
const LATEST = `${origin}/${repo}/releases/latest/download/latest.json`;
process.env.BATON_UPDATE_URL = LATEST;

fs.mkdirSync(EVIDENCE, { recursive: true });
const results = [];
const check = (name, ok, detail = {}) => {
  const row = { check: name, ok: Boolean(ok), ...detail };
  results.push(row);
  console.log(JSON.stringify(row));
  return row.ok;
};

const server = spawn(
  process.execPath,
  [
    "-e",
    `const http = require("http"), fs = require("fs"), path = require("path");
const [root, port] = process.argv.slice(1);
http.createServer((req, res) => {
  fs.readFile(path.join(root, decodeURIComponent(new URL(req.url, "http://x").pathname)), (e, body) => (e ? res.writeHead(404).end() : res.writeHead(200).end(body)));
}).listen(Number(port), "127.0.0.1");`,
    served,
    new URL(origin).port,
  ],
  { stdio: "ignore" },
);
const serving = async () => {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${origin}/release.json`)).ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
};
if (!(await serving())) throw new Error(`Nothing answers on ${origin}`);

/** @param {string} command @param {string[]} args @param {{ input?: string, env?: NodeJS.ProcessEnv }} [opts] */
function run(command, args, opts = {}) {
  const started = Date.now();
  const r = spawnSync(command, args, { encoding: "utf8", input: opts.input, env: { ...process.env, NO_COLOR: "1", ...opts.env }, maxBuffer: 64 << 20, timeout: 120_000 });
  return { status: r.error ? null : r.status, ms: Date.now() - started, out: r.stdout ?? "", err: `${r.stderr ?? ""}${r.error ? String(r.error) : ""}` };
}

function baton(args, opts = {}) {
  const path_ = "[Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')";
  const quoted = args.map((a) => `'${a.replace(/'/g, "''")}'`).join(" ");
  return run(POWERSHELL, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference = 'Stop'; $env:Path = ${path_}; [Console]::OutputEncoding = [Text.Encoding]::UTF8; $input | baton ${quoted}; exit $LASTEXITCODE`], opts);
}

const json = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const save = (name, text) => fs.writeFileSync(path.join(EVIDENCE, name), text);

const listings = [OLD, NEW].map((v) => run(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-tvzf", path.join(served, repo, "releases", "download", `v${v}`, "baton-cli.tar.gz")]));
const links = listings.flatMap((l) => l.out.split("\n").filter((line) => /^[lh]/.test(line)));
check("the release archives hold no links, which this admin runner could unpack but a standard user cannot", listings.every((l) => l.status === 0) && links.length === 0, { links });

const installed = run(POWERSHELL, ["-NoLogo", "-NoProfile", "-Command", `irm ${origin}/raw/${repo}/main/install.ps1 | iex`], { env: { BATON_CLI_URL: `${origin}/${repo}/releases/download/v${OLD}/baton-cli.tar.gz` } });
save("install.log", `${installed.out}\n${installed.err}`);
check(`irm | iex installs the ${OLD} release built by publish-public.js`, installed.status === 0 && installed.out.includes(`baton ${OLD} is installed`), { status: installed.status, tail: `${installed.out}\n${installed.err}`.trim().split("\n").slice(-4) });
const command = path.join(os.homedir(), ".local", "bin", "baton.cmd");
check("the command is ~\\.local\\bin\\baton.cmd", fs.existsSync(command), { command });

const v = baton(["--version"]);
check("a new PowerShell finds baton on the user PATH", v.status === 0 && v.out.includes(OLD), { out: v.out.trim(), err: v.err.trim() });

// Claude Code on Windows runs its commands in Git Bash, with the PATH a new terminal gets.
const userPath = run(POWERSHELL, ["-NoProfile", "-Command", "[Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')"]).out.trim();
const gitBash = run(path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe"), ["-lc", "baton --version && baton status --json"], { env: { PATH: userPath } });
check("Git Bash finds baton, as Claude Code's shell does", gitBash.status === 0 && gitBash.out.includes(OLD) && json(gitBash.out.trim().split("\n").at(-1) ?? "")?.browser !== undefined, { out: gitBash.out.trim().slice(0, 300), err: gitBash.err.trim().slice(0, 300) });

const doctorJson = baton(["doctor", "--json"]);
const doctor = json(doctorJson.out);
save("doctor.json", doctorJson.out);
const failing = doctor?.checks?.filter((c) => c.status === "fail") ?? null;
check("baton doctor passes", doctorJson.status === 0 && failing?.length === 0, { failing, err: doctorJson.err.trim() });

const words = [baton(["help"]), baton(["help", "import"]), baton(["help", "doctor"]), baton(["help", "sites"]), baton(["doctor"])].map((r) => `${r.out}\n${r.err}`).join("\n");
save("help-and-doctor.txt", words);
const said = words.split("\n").filter((l) => MAC_WORDS.test(l));
check("help and doctor name no Mac path or command", said.length === 0 && words.includes("baton doctor") && words.includes("Sign-ins"), { said });

const started = baton(["start"]);
check("baton start returns as soon as Chrome runs, leaving no handle on its output", started.status === 0 && /Agent Chrome/.test(started.out), { ms: started.ms, out: started.out.trim().split("\n").slice(-4), err: started.err.trim() });

const script = `
const task = await taskSpace("windows e2e");
const page = task.page("p1");
await page.goto("https://example.com");
const snapshot = await page.snapshot();
await new Promise((r) => setTimeout(r, 1500));
const overlay = await page.evaluate(() => document.getElementsByTagName("baton-overlay").length);
const shot = await page.cdp("Page.captureScreenshot", { format: "png" });
console.log(JSON.stringify({ title: await page.title(), snapshot, overlay, png: shot.data }));
await task.finish({ keep: [] });
`;
const ran = baton(["run"], { input: script });
const page = json(ran.out.trim().split("\n").at(-1) ?? "");
if (page?.png) fs.writeFileSync(path.join(EVIDENCE, "agent-chrome-example.png"), Buffer.from(page.png, "base64"));
check("baton run opens example.com and snapshots it", ran.status === 0 && page?.title === "Example Domain" && /documentation examples/.test(page?.snapshot ?? ""), { ms: ran.ms, title: page?.title, snapshot: page?.snapshot?.slice(0, 300), err: ran.err.trim().slice(-500) });
check("the page carries the overlay", page?.overlay > 0, { overlays: page?.overlay });

const statusRun = baton(["status", "--json"]);
const status = json(statusRun.out);
save("status.json", statusRun.out);
check("baton status shows the agent Chrome on 9333", statusRun.status === 0 && status?.browser?.state === "running" && status?.browser?.port === 9333, { browser: status?.browser });

const stopped = baton(["stop"]);
const after = json(baton(["status", "--json"]).out);
check("baton stop", stopped.status === 0 && after?.browser?.state === "stopped", { out: stopped.out.trim().split("\n").slice(-3), browser: after?.browser });

// The user's own Chrome open, as it is while a teammate works.
const userChrome = spawn(path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"), ["--no-first-run", "--no-default-browser-check", "about:blank"], { detached: true, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 8000));
const sites = baton(["sites", "--json"]);
save("sites-while-chrome-runs.txt", `${sites.out}\n${sites.err}`);
check("sites reads History while the user's Chrome runs", sites.status === 0 && Array.isArray(json(sites.out)), { status: sites.status, said: (sites.out + sites.err).trim().slice(0, 400) });
const imported = baton(["import", "--only", "example.test", "--json"]);
const importJson = json(imported.out);
save("import.json", imported.out);
check("import while the user's Chrome runs says why sign-ins stay behind, and copies the rest", imported.status === 0 && importJson?.items?.cookies === null && /App-Bound/.test(importJson?.unavailable?.cookies ?? ""), { import: importJson, err: imported.err.trim() });
const importText = baton(["import", "--only", "example.test"]);
save("import.txt", `${importText.out}\n${importText.err}`);
spawnSync("taskkill.exe", ["/PID", String(userChrome.pid), "/T", "/F"], { stdio: "ignore" });

const dir = path.join(os.homedir(), ".local", "share", "baton");
const checkedFile = path.join(dir, "update-check.json");
fs.writeFileSync(checkedFile, `${JSON.stringify({ checkedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(), latestCli: null })}\n`);
const kicked = baton(["status"]);
for (let i = 0; i < 60 && json(fs.readFileSync(checkedFile, "utf8"))?.latestCli !== NEW; i++) await new Promise((r) => setTimeout(r, 1000));
const checked = json(fs.readFileSync(checkedFile, "utf8"));
check("the daily update check runs in the background and finds the new release", kicked.status === 0 && checked?.latestCli === NEW, { checked, ms: kicked.ms });
const noticed = baton(["status"]);
save("update-notice.txt", noticed.err);
check("the next command says the new release is out, on stderr", noticed.status === 0 && noticed.err.includes(`Baton ${NEW} is available (this is ${OLD}). Run baton update to install it.`) && !noticed.out.includes("available"), { err: noticed.err.trim() });

const tampered = baton(["update"], { env: { BATON_UPDATE_URL: `${origin}/tampered/latest.json` } });
const stillOld = baton(["--version"]);
save("update-tampered.txt", `${tampered.out}\n${tampered.err}`);
check("baton update refuses an archive whose signature is another release's, and keeps the old version", tampered.status === 1 && /isn't signed with Baton's release key.*Nothing was installed/s.test(`${tampered.out}${tampered.err}`) && stillOld.out.includes(OLD), { said: `${tampered.out}${tampered.err}`.trim().split("\n").slice(-4), version: stillOld.out.trim() });

const updated = baton(["update"]);
save("update.txt", `${updated.out}\n${updated.err}`);
check(`baton update installs ${NEW} after checking its signature`, updated.status === 0 && updated.out.includes("signature checked") && updated.out.includes(`Updated baton ${OLD} to ${NEW}.`), { ms: updated.ms, out: updated.out.trim().split("\n").slice(-3), err: updated.err.trim() });
const afterUpdate = baton(["--version"]);
const afterBash = run(path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe"), ["-lc", "baton --version"], { env: { PATH: userPath } });
check(`a new PowerShell and Git Bash both run ${NEW}`, afterUpdate.status === 0 && afterUpdate.out.includes(NEW) && afterBash.out.includes(NEW), { powershell: afterUpdate.out.trim(), gitBash: afterBash.out.trim() });
const afterDoctor = json(baton(["doctor", "--json"]).out);
check("baton doctor still passes after the update", afterDoctor?.checks?.every((c) => c.status !== "fail"), { failing: afterDoctor?.checks?.filter((c) => c.status === "fail") });

fs.writeFileSync(path.join(EVIDENCE, "windows-e2e.json"), `${JSON.stringify(results, null, 2)}\n`);
server.kill();
process.exit(results.every((r) => r.ok) ? 0 : 1);
