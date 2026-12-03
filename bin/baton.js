#!/usr/bin/env node
// @ts-check
import { enableCompileCache } from "node:module";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { EXIT, BatonError, asBatonError, errorJson } from "../src/errors.js";
import { VERSION, locate, markRunning } from "../src/install.js";
import { batonHome, paths } from "../src/store.js";

const USAGE = `baton: drive your own local Google Chrome from agent scripts

  baton run [-e '<code>'] [--timeout <ms>] [--files <dir>]
                                           run a script (from -e, or stdin heredoc); --files runs it
                                           with only the Baton API and keeps its files inside <dir>
  baton mcp                                serve Baton to Claude Desktop and Cowork over MCP (stdio)
  baton start | stop | status [--json]     manage the agent browser (run starts it on demand)
  baton import --only <domain,...> [--from <Chrome profile dir>]
                                           copy these sites' cookies, history, bookmarks, icons
                                           and IndexedDB from your Chrome
  baton import --all [--except <domain,...>] [--from <Chrome profile dir>]
                                           copy every site's data, minus the excepted domains
                                           (run imports yourself in Terminal; the browser must be stopped,
                                           or pass --stop-browser to stop it first; --json for scripts)
  baton profiles [--json]                  list your Chrome profile dirs and their names
  baton sites [--from <dir>] [--days 90] [--limit 200] [--json]
                                           the sites you visit most, grouped by domain
  baton space <id> takeover | release | stop | show [--json]
                                           take a task space from its agent, give it back, stop
                                           the task for good, or bring its window forward
  baton space <id> actions [--since <ISO time>] [--json]
                                           what the agent did in a running space (no typed text)
  baton space <id> preview [--width 960] [--json]
                                           a JPEG of the space's latest page, without raising it
  baton space <id> watch [--width 960] --json
                                           follow a space: one JSON event per line (state, new
                                           actions, previews) until it finishes or stdin closes
  baton agents [--json]                    agents found on this Mac and whether they have Baton
  baton setup [--agents claude-code,codex,cursor,grok,claude-desktop] [--cli] [--json]
                                           link the baton skill into each coding agent and add the
                                           Baton MCP server to Claude Desktop's config (default: every
                                           agent found); with --cli, write ~/.local/bin/baton
  baton doctor [--fix] [--json]            check Chrome, the baton command, PATH, each agent's link, the
                                           port and access to your Chrome profiles; --fix repairs what
                                           baton owns and checks again (exit 1 while a check fails)
  baton update [--auto-check on|off]       install the newest baton and the Node.js it runs on, or
                                           turn the daily update check on or off
  baton overlay [--cursor on|off]          show the in-page overlay's setting, or turn on or off the
                                           pointer that shows where the agent clicks (off by default)
  baton --version                          print this baton's version
  baton help

Environment: BATON_HOME (default ~/Library/Application Support/Baton), BATON_PORT (default 9333),
BATON_NOTIFY=off (no notification when a script waits for you in requestHelp).`;


/** Errors go to stdout as `{ "error": { code, message } }` when the caller asked for JSON. */
const JSON_OUTPUT = process.argv.includes("--json");

/** @param {string[]} argv */
async function main(argv) {
  const [command, ...rest] = argv;
  if (command === "--version" || command === "version") {
    console.log(VERSION);
    return 0;
  }
  const home = batonHome();
  const p = paths(home);
  enableCompileCache(p.cache);
  const install = locate();
  if (install.kind === "cli") markRunning(install.dir);
  if (install.kind === "cli" && command !== "update") {
    const { checkInBackgroundWhenDue, noticeNewerVersion } = await import("../src/self-update.js");
    if (!JSON_OUTPUT && command !== "mcp") noticeNewerVersion(install.dir);
    checkInBackgroundWhenDue(install.dir);
  }
  switch (command) {
    case "run": {
      const { values } = parseArgs({
        args: rest,
        options: { eval: { type: "string", short: "e" }, timeout: { type: "string", default: "120000" }, files: { type: "string" } },
      });
      const timeoutMs = Number(values.timeout);
      if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) return usage("--timeout must be a number of milliseconds");
      const code = values.eval ?? (process.stdin.isTTY ? "" : await readStdin());
      if (!code.trim()) return usage("no script: pass -e '<code>' or a heredoc on stdin");
      const { runScript } = await import("../src/run.js");
      if (values.files !== undefined && !path.isAbsolute(values.files)) return usage("--files must be an absolute directory");
      return runScript(code, { timeoutMs, files: values.files });
    }
    case "mcp": {
      const { serveMcp } = await import("../src/mcp.js");
      await serveMcp(p);
      return 0;
    }
    case "start": {
      const { cdpPort, ensureRunning } = await import("../src/browser.js");
      const { ensureDirs } = await import("../src/store.js");
      ensureDirs(p);
      const s = await ensureRunning(p, cdpPort());
      console.log(`running pid=${s.pid} port=${s.port} home=${home}`);
      return 0;
    }
    case "stop": {
      const { stop } = await import("../src/browser.js");
      console.log(await stop(p));
      return 0;
    }
    case "status": {
      const { values } = parseArgs({ args: rest, options: { json: { type: "boolean" } } });
      const { cdpPort } = await import("../src/browser.js");
      const { ensureDirs } = await import("../src/store.js");
      const { status } = await import("../src/status.js");
      ensureDirs(p);
      const s = await status(p, cdpPort());
      if (values.json) console.log(JSON.stringify(s));
      else {
        const b = s.browser;
        const detail = b.state === "running" ? ` pid=${b.pid} port=${b.port} chromeRSS=${b.rssMB}MB` : "";
        console.log(`${b.state}${detail} home=${home}`);
        const hang = s.lastRenderHang;
        if (hang) console.log("error" in hang ? `last render hang unknown: ${hang.error}` : `last render hang ${hang.at}: ${hang.file}`);
        for (const sp of s.spaces) console.log(`  space ${sp.id} "${sp.name}" ${sp.state} [${sp.pages.map((pg) => pg.label).join(" ")}]`);
      }
      return 0;
    }
    case "space": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { json: { type: "boolean" }, since: { type: "string" }, width: { type: "string", default: "960" } },
      });
      const { SPACE_ACTIONS, controlSpace, spaceActions, spacePreview } = await import("../src/space.js");
      const [id, name] = positionals;
      const commands = [...SPACE_ACTIONS, "actions", "preview", "watch"];
      if (!/^\d+$/.test(id ?? "") || !commands.includes(name) || positionals.length !== 2) return usage(`space needs an id and one of ${commands.join(", ")}`);
      const { cdpPort } = await import("../src/browser.js");
      const { ensureDirs } = await import("../src/store.js");
      ensureDirs(p);
      if (name === "actions") {
        if (values.since !== undefined && Number.isNaN(Date.parse(values.since))) return usage("--since must be a time such as 2026-10-15T09:30:00Z");
        const lines = spaceActions(p, Number(id), values.since === undefined ? undefined : new Date(values.since).toISOString());
        if (values.json) console.log(JSON.stringify(lines));
        else for (const l of lines) console.log(`${l.t} ${l.page} ${l.action}${l.target ? ` ${l.target}` : ""} ${l.outcome}`);
        return 0;
      }
      if (name === "watch") {
        const width = Number(values.width);
        if (!Number.isInteger(width) || width < 16 || width > 4096) return usage("--width must be a whole number of pixels from 16 to 4096");
        const { watchSpace } = await import("../src/watch.js");
        const stopped = new Promise((resolve) => {
          process.stdin.on("end", resolve).on("close", resolve).on("error", resolve).resume();
          process.stdout.on("error", resolve);
        });
        await watchSpace(p, cdpPort(), Number(id), width, {
          emit: (e) => process.stdout.write(`${JSON.stringify(e)}\n`),
          stopped: /** @type {Promise<void>} */ (stopped),
        });
        return 0;
      }
      if (name === "preview") {
        const width = Number(values.width);
        if (!Number.isInteger(width) || width < 16 || width > 4096) return usage("--width must be a whole number of pixels from 16 to 4096");
        const shot = await spacePreview(p, cdpPort(), Number(id), width);
        console.log(values.json ? JSON.stringify(shot) : `${shot.label} ${shot.url} ${shot.width}x${shot.height}${shot.cursor ? ` cursor ${shot.cursor.x},${shot.cursor.y}` : ""}`);
        return 0;
      }
      const action = /** @type {import("../src/space.js").SpaceAction} */ (name);
      const r = await controlSpace(p, cdpPort(), Number(id), action);
      console.log(values.json ? JSON.stringify(r) : `space ${r.id}: ${r.control ?? "agent"}${r.targetId ? ` (showing ${r.targetId})` : ""}`);
      return 0;
    }
    case "import": {
      const { values } = parseArgs({
        args: rest,
        options: {
          only: { type: "string" },
          all: { type: "boolean" },
          except: { type: "string" },
          from: { type: "string", default: "Default" },
          "chrome-dir": { type: "string" },
          "stop-browser": { type: "boolean" },
          json: { type: "boolean" },
        },
      });
      const { DEFAULT_CHROME_DIR, importProfile, parseDomains } = await import("../src/import.js");
      const chromeDir = values["chrome-dir"] ?? DEFAULT_CHROME_DIR;
      if (values.all === Boolean(values.only)) return usage("import needs exactly one of --only <domain,...> or --all");
      if (values.except && !values.all) return usage("--except only goes with --all");
      /** @type {import("../src/import.js").SiteFilter} */
      const filter = values.all
        ? { kind: "all", except: values.except ? parseDomains(values.except) : [] }
        : { kind: "only", domains: parseDomains(/** @type {string} */ (values.only)) };
      if (values["stop-browser"]) {
        const { stop } = await import("../src/browser.js");
        await stop(p);
      }
      const r = await importProfile(p, { chromeDir, fromProfile: values.from, filter });
      const undecryptable = r.items.flatMap((i) => (i.status === "imported" && i.undecryptable ? [[i.name, i.undecryptable]] : []));
      if (values.json) {
        // An item the source profile lacks is null: nothing was imported and the agent's copy is unchanged.
        console.log(JSON.stringify({ items: Object.fromEntries(r.items.map((i) => [i.name, i.status === "imported" ? i.count : null])), ...(undecryptable.length ? { undecryptable: Object.fromEntries(undecryptable) } : {}) }));
        return 0;
      }
      for (const [d, n] of r.perDomain) console.log(`${d}\t${n} cookies`);
      console.log(filter.kind === "all" ? `from every site${filter.except.length ? ` except ${filter.except.join(", ")}` : ""}:` : "in total:");
      for (const item of r.items) console.log(item.status === "imported" ? `  ${item.count} ${item.unit}` : `  ${item.unit}: not in this Chrome profile, left unchanged`);
      for (const [, n] of undecryptable)
        console.log(`  ${n} cookies left out: the agent Chrome cannot decrypt them. Chrome 158 and later encrypts cookies with another key in a profile outside Chrome's own folder; sign in to those sites in the agent browser instead`);
      console.log(`into ${r.destination}`);
      return 0;
    }
    case "profiles": {
      const { values } = parseArgs({ args: rest, options: { json: { type: "boolean" }, "chrome-dir": { type: "string" } } });
      const { DEFAULT_CHROME_DIR, listChromeProfiles } = await import("../src/import.js");
      const profiles = listChromeProfiles(values["chrome-dir"] ?? DEFAULT_CHROME_DIR);
      if (values.json) console.log(JSON.stringify(profiles));
      else for (const prof of profiles) console.log(`${prof.dir}\t${prof.name}${prof.lastUsed ? "\t(last used)" : ""}`);
      return 0;
    }
    case "sites": {
      const { values } = parseArgs({
        args: rest,
        options: {
          json: { type: "boolean" },
          from: { type: "string", default: "Default" },
          days: { type: "string", default: "90" },
          limit: { type: "string", default: "200" },
          "chrome-dir": { type: "string" },
        },
      });
      const days = Number(values.days);
      const limit = Number(values.limit);
      if (!Number.isInteger(days) || days <= 0) return usage("--days must be a positive whole number");
      if (!Number.isInteger(limit) || limit <= 0) return usage("--limit must be a positive whole number");
      const { DEFAULT_CHROME_DIR } = await import("../src/import.js");
      const { siteVisits } = await import("../src/sites.js");
      const sites = await siteVisits(values["chrome-dir"] ?? DEFAULT_CHROME_DIR, values.from, { days, limit });
      if (values.json) console.log(JSON.stringify(sites));
      else for (const s of sites) console.log(`${s.domain}\t${s.visits}\t${s.lastVisit}`);
      return 0;
    }
    case "agents": {
      // --home-dir and --apps-dir point tests at a scratch home and applications folder.
      const { values } = parseArgs({ args: rest, options: { json: { type: "boolean" }, "home-dir": { type: "string" }, "apps-dir": { type: "string" } } });
      const { listAgents } = await import("../src/setup.js");
      const agents = listAgents(values["home-dir"] ?? os.homedir(), { applications: values["apps-dir"] ? [values["apps-dir"]] : undefined });
      if (values.json) console.log(JSON.stringify(agents));
      else
        for (const a of agents) {
          const what = a.kind === "skill" ? "skill" : "MCP server";
          console.log(`${a.name}\t${a.detected ? "found" : "not found"}\t${what} ${a.installed ? `installed${a.via === "extension" ? " (extension)" : ""}` : "not installed"}\t${a.path}${a.target ? ` -> ${a.target}` : ""}`);
        }
      return 0;
    }
    case "setup": {
      const { values } = parseArgs({
        args: rest,
        options: { json: { type: "boolean" }, agents: { type: "string" }, cli: { type: "boolean" }, "home-dir": { type: "string" }, "apps-dir": { type: "string" } },
      });
      const { setup } = await import("../src/setup.js");
      const agents = values.agents?.split(",").map((a) => a.trim()).filter(Boolean);
      const r = setup(values["home-dir"] ?? os.homedir(), { agents, cli: Boolean(values.cli), applications: values["apps-dir"] ? [values["apps-dir"]] : undefined });
      if (values.json) console.log(JSON.stringify(r));
      else {
        for (const a of r.agents) console.log(`${a.id}\t${a.result}\t${a.path}`);
        if (r.cli) console.log(`cli\t${r.cli.result}\t${r.cli.path}`);
        if (r.agents.length === 0 && !r.cli) console.log("no agent found; name one with --agents claude-code,codex,cursor,grok,claude-desktop");
        for (const a of r.agents) if (a.restart) console.log(`Quit and reopen ${a.restart} to load Baton.`);
      }
      return 0;
    }
    case "doctor": {
      const { values } = parseArgs({
        args: rest,
        options: { json: { type: "boolean" }, fix: { type: "boolean" }, "home-dir": { type: "string" }, "apps-dir": { type: "string" }, "chrome-app": { type: "string" }, "chrome-dir": { type: "string" } },
      });
      for (const flag of /** @type {const} */ (["home-dir", "apps-dir", "chrome-app", "chrome-dir"])) {
        const dir = values[flag];
        if (dir !== undefined && !path.isAbsolute(dir)) return usage(`--${flag} must be an absolute path`);
      }
      const { doctor, doctorLines } = await import("../src/doctor.js");
      const { CHROME_APP } = await import("../src/browser.js");
      const { DEFAULT_CHROME_DIR } = await import("../src/import.js");
      const r = await doctor(
        { home: values["home-dir"] ?? os.homedir(), p, applications: values["apps-dir"] ? [values["apps-dir"]] : undefined, chromeApp: values["chrome-app"] ?? CHROME_APP, chromeDir: values["chrome-dir"] ?? DEFAULT_CHROME_DIR },
        { fix: Boolean(values.fix) },
      );
      console.log(values.json ? JSON.stringify(r) : doctorLines(r).join("\n"));
      return r.ok ? 0 : EXIT.scriptError;
    }
    case "update": {
      const { values } = parseArgs({ args: rest, options: { "auto-check": { type: "string" } } });
      const auto = values["auto-check"];
      if (auto !== undefined && auto !== "on" && auto !== "off") return usage("--auto-check must be on or off");
      const { setAutomaticChecks, update } = await import("../src/self-update.js");
      if (auto !== undefined) {
        if (install.kind !== "cli") return usage("--auto-check is for the baton that install.sh installed, not a source checkout");
        setAutomaticChecks(install.dir, auto === "on");
        console.log(auto === "on" ? "Automatic update checks are on: baton checks GitHub for a newer version at most once a day when you use it." : "Automatic update checks are off: baton contacts GitHub only when you run baton update.");
        return 0;
      }
      const r = await update({ install });
      console.log(r.state === "updated" ? `Updated baton ${r.from} to ${r.to}.` : `baton ${r.version} is up to date.`);
      return 0;
    }
    case "overlay": {
      const { values } = parseArgs({ args: rest, options: { cursor: { type: "string" }, json: { type: "boolean" } } });
      const cursor = values.cursor;
      if (cursor !== undefined && cursor !== "on" && cursor !== "off") return usage("--cursor must be on or off");
      const { readOverlaySettings, writeOverlaySettings } = await import("../src/overlay.js");
      const { ensureDirs } = await import("../src/store.js");
      ensureDirs(p);
      if (cursor !== undefined) writeOverlaySettings(p, { ...readOverlaySettings(p), cursor: cursor === "on" });
      const settings = readOverlaySettings(p);
      if (values.json) console.log(JSON.stringify(settings));
      else
        console.log(
          settings.cursor
            ? "The agent cursor is on: in the agent's pages a pointer moves to each point the agent clicks, with a ring as it clicks."
            : "The agent cursor is off: the agent's pages show the frame and the Agent driving bar only.",
        );
      return 0;
    }
    case "help":
    case "--help":
    case "-h":
      console.log(USAGE);
      return 0;
    default:
      return usage(command ? `unknown command "${command}"` : "");
  }
}

/** @param {string} message */
function usage(message) {
  if (JSON_OUTPUT) {
    console.log(JSON.stringify(errorJson(new BatonError("usage", message || "no command"))));
    return EXIT.usage;
  }
  if (message) console.error(`baton: ${message}\n`);
  console.error(USAGE);
  return EXIT.usage;
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    if (JSON_OUTPUT) console.log(JSON.stringify(errorJson(e)));
    else console.error(`baton: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(asBatonError(e).exit);
  },
);
