#!/usr/bin/env node
// @ts-check
import { enableCompileCache } from "node:module";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { EXIT, BatonError, asBatonError, errorJson } from "../src/errors.js";
import { VERSION, locate, markRunning } from "../src/install.js";
import { batonHome, paths } from "../src/store.js";

async function loadViews() {
  const [{ Term }, views, help] = await Promise.all([import("../src/ui.js"), import("../src/views.js"), import("../src/help.js")]);
  return { out: new Term(process.stdout), err: new Term(process.stderr), v: { ...views, ...help } };
}

/** @template T @param {import("../src/ui.js").Board} board @param {Promise<T>} work */
async function failRowOnError(board, work) {
  try {
    return await work;
  } catch (e) {
    board.fail("it", "").close();
    throw e;
  }
}

/** Errors go to stdout as `{ "error": { code, message } }` when the caller asked for JSON. */
const JSON_OUTPUT = process.argv.includes("--json");
const COMMAND = process.argv[2];

/** @param {string[]} argv */
async function main(argv) {
  const [command, ...rest] = argv;
  if (command === "--version" || command === "version") {
    const { out, v } = await loadViews();
    out.print(v.versionLines(out, VERSION));
    return 0;
  }
  const home = batonHome();
  const p = paths(home);
  enableCompileCache(p.cache);
  const install = locate();
  if (install.kind === "cli") markRunning(install.dir);
  if (install.kind === "cli" && command !== "update") {
    const { checkInBackgroundWhenDue, newerRelease } = await import("../src/self-update.js");
    const latest = !JSON_OUTPUT && command !== "mcp" ? newerRelease(install.dir) : null;
    if (latest) {
      const { err, v } = await loadViews();
      err.print(v.noticeLines(err, latest, VERSION));
    }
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
      const { out, v } = await loadViews();
      const board = v.progress(out, VERSION, "start", "Agent Chrome", "starting…");
      v.startDone(out, board, await failRowOnError(board, ensureRunning(p, cdpPort())), home);
      return 0;
    }
    case "stop": {
      const { stop } = await import("../src/browser.js");
      const { out, v } = await loadViews();
      const board = v.progress(out, VERSION, "stop", "Agent Chrome", "stopping…");
      const was = await failRowOnError(board, stop(p));
      (was === "stopped" ? board.pass("it", "stopped") : board.skip("it", "was not running")).close();
      out.print([""]);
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
        const { out, v } = await loadViews();
        out.print(v.statusLines(out, VERSION, s));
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
        else {
          const { out, v } = await loadViews();
          out.print(v.actionsLines(out, VERSION, lines));
        }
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
        if (values.json) console.log(JSON.stringify(shot));
        else {
          const { out, v } = await loadViews();
          out.print(v.previewLines(out, VERSION, shot));
        }
        return 0;
      }
      const action = /** @type {import("../src/space.js").SpaceAction} */ (name);
      const r = await controlSpace(p, cdpPort(), Number(id), action);
      if (values.json) console.log(JSON.stringify(r));
      else {
        const { out, v } = await loadViews();
        out.print(v.spaceLines(out, VERSION, action, r));
      }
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
      const ui = values.json ? null : await loadViews();
      const board = ui ? ui.v.progress(ui.out, VERSION, "import", `Chrome profile "${values.from}"`, "copying…") : null;
      const work = (async () => {
        if (values["stop-browser"]) {
          const { stop } = await import("../src/browser.js");
          await stop(p);
        }
        return importProfile(p, { chromeDir, fromProfile: values.from, filter });
      })();
      const r = await (board ? failRowOnError(board, work) : work);
      const undecryptable = r.items.flatMap((i) => (i.status === "imported" && i.undecryptable ? [[i.name, i.undecryptable]] : []));
      const unavailable = r.items.flatMap((i) => (i.status === "unavailable" ? [[i.name, i.why]] : []));
      if (values.json) {
        console.log(
          JSON.stringify({
            items: Object.fromEntries(r.items.map((i) => [i.name, i.status === "imported" ? i.count : null])),
            ...(undecryptable.length ? { undecryptable: Object.fromEntries(undecryptable) } : {}),
            ...(unavailable.length ? { unavailable: Object.fromEntries(unavailable) } : {}),
          }),
        );
        return 0;
      }
      if (ui && board) ui.v.importDone(ui.out, board, r, filter);
      return 0;
    }
    case "profiles": {
      const { values } = parseArgs({ args: rest, options: { json: { type: "boolean" }, "chrome-dir": { type: "string" } } });
      const { DEFAULT_CHROME_DIR, listChromeProfiles } = await import("../src/import.js");
      const profiles = listChromeProfiles(values["chrome-dir"] ?? DEFAULT_CHROME_DIR);
      if (values.json) console.log(JSON.stringify(profiles));
      else {
        const { out, v } = await loadViews();
        out.print(v.profilesLines(out, VERSION, profiles));
      }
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
      else {
        const { out, v } = await loadViews();
        out.print(v.sitesLines(out, VERSION, sites));
      }
      return 0;
    }
    case "agents": {
      // --home-dir and --apps-dir point tests at a scratch home and applications folder.
      const { values } = parseArgs({ args: rest, options: { json: { type: "boolean" }, "home-dir": { type: "string" }, "apps-dir": { type: "string" } } });
      const { listAgents } = await import("../src/setup.js");
      const agents = listAgents(values["home-dir"] ?? os.homedir(), { applications: values["apps-dir"] ? [values["apps-dir"]] : undefined });
      if (values.json) console.log(JSON.stringify(agents));
      else {
        const { out, v } = await loadViews();
        v.agentsLines(out, VERSION, agents);
      }
      return 0;
    }
    case "setup": {
      const { values } = parseArgs({
        args: rest,
        options: { json: { type: "boolean" }, agents: { type: "string" }, cli: { type: "boolean" }, "home-dir": { type: "string" }, "apps-dir": { type: "string" } },
      });
      const { AGENTS, setup } = await import("../src/setup.js");
      const agents = values.agents?.split(",").map((a) => a.trim()).filter(Boolean);
      const r = setup(values["home-dir"] ?? os.homedir(), { agents, cli: Boolean(values.cli), applications: values["apps-dir"] ? [values["apps-dir"]] : undefined });
      if (values.json) console.log(JSON.stringify(r));
      else {
        const { out, v } = await loadViews();
        v.setupLines(out, VERSION, r, (id) => AGENTS.find((a) => a.id === id)?.name ?? id);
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
      const { doctor } = await import("../src/doctor.js");
      const { CHROME_APP } = await import("../src/browser.js");
      const { DEFAULT_CHROME_DIR } = await import("../src/import.js");
      const where = { home: values["home-dir"] ?? os.homedir(), p, applications: values["apps-dir"] ? [values["apps-dir"]] : undefined, chromeApp: values["chrome-app"] ?? CHROME_APP, chromeDir: values["chrome-dir"] ?? DEFAULT_CHROME_DIR };
      if (values.json) {
        const r = await doctor(where, { fix: Boolean(values.fix) });
        console.log(JSON.stringify(r));
        return r.ok ? 0 : EXIT.scriptError;
      }
      const { out, v } = await loadViews();
      const view = v.doctorView(out, VERSION);
      const r = await doctor(where, { fix: Boolean(values.fix), report: view.report }).catch((e) => {
        view.abandon();
        throw e;
      });
      view.done(r);
      return r.ok ? 0 : EXIT.scriptError;
    }
    case "update": {
      const { values } = parseArgs({ args: rest, options: { "auto-check": { type: "string" } } });
      const auto = values["auto-check"];
      if (auto !== undefined && auto !== "on" && auto !== "off") return usage("--auto-check must be on or off");
      const { setAutomaticChecks, update } = await import("../src/self-update.js");
      if (auto !== undefined) {
        if (install.kind !== "cli") return usage("--auto-check is for the baton the install command installed, not a source checkout");
        setAutomaticChecks(install.dir, auto === "on");
        const { out, v } = await loadViews();
        const said = auto === "on" ? "Automatic update checks are on: baton checks GitHub for a newer version at most once a day when you use it." : "Automatic update checks are off: baton contacts GitHub only when you run baton update.";
        out.print(v.settingLines(out, VERSION, "update", auto === "on", said));
        return 0;
      }
      const { out, v } = await loadViews();
      const board = v.progress(out, VERSION, "update", "baton", "looking for a newer release…");
      const r = await failRowOnError(board, update({ install }));
      board.pass("it", r.state === "updated" ? "downloaded, signature checked, installed" : "checked GitHub").close();
      out.print(out.closing(r.state === "updated" ? `Updated baton ${r.from} to ${r.to}.` : `baton ${r.version} is up to date.`));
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
      else {
        const { out, v } = await loadViews();
        const said = settings.cursor
          ? "The agent cursor is on: in the agent's pages a pointer moves to each point the agent clicks, with a ring as it clicks."
          : "The agent cursor is off: the agent's pages show the frame and the Agent driving bar only.";
        out.print(v.settingLines(out, VERSION, "overlay", settings.cursor, said));
      }
      return 0;
    }
    case "help":
    case "--help":
    case "-h": {
      const { out, v } = await loadViews();
      const [name] = rest.filter((a) => a !== "--json");
      out.print(name ? v.commandHelpLines(out, VERSION, name) : v.helpLines(out, VERSION));
      return 0;
    }
    default:
      return usage(command ? `unknown command "${command}"` : "");
  }
}

/** @param {string} message */
async function usage(message) {
  if (JSON_OUTPUT) {
    console.log(JSON.stringify(errorJson(new BatonError("usage", message || "no command"))));
    return EXIT.usage;
  }
  const { err, v } = await loadViews();
  err.print(message ? v.usageLines(err, VERSION, message, COMMAND) : v.helpLines(err, VERSION));
  return EXIT.usage;
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  async (e) => {
    if (JSON_OUTPUT) console.log(JSON.stringify(errorJson(e)));
    else {
      const { err, v } = await loadViews();
      err.print(v.errorLines(err, e instanceof Error ? e.message : String(e)));
    }
    process.exit(asBatonError(e).exit);
  },
);
