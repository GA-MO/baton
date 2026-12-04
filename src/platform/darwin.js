// @ts-check
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** @typedef {import("./contract.js").Platform} Platform */

const CHROME_APP = "/Applications/Google Chrome.app";
const CHROME_BINARY = `${CHROME_APP}/Contents/MacOS/Google Chrome`;
const INFO_PLIST = `${CHROME_APP}/Contents/Info.plist`;
const REDIRECT_OPENS = fileURLToPath(new URL("../redirect-opens.jxa", import.meta.url));
const FULL_DISK_ACCESS = `open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"`;
const PATH_LINE = 'export PATH="$HOME/.local/bin:$PATH"';
const NOTIFICATION = ["on run argv", "display notification (item 3 of argv) with title (item 1 of argv) subtitle (item 2 of argv)", "end run"];
const LOG_LINES = 300;
const DIAGNOSTIC_MS = 1800;

/**
 * `agentApp`: an agent's own app, whose shell the user does not run `baton import` in. Only Claude
 * Desktop is known: its shells carry its bundle id (measured on macOS 27.0.1).
 */
const AGENT_APPS = new Set(["com.anthropic.claudefordesktop"]);

/** The first letter of `ps -o stat`. T is a process stopped by a signal, as SIGSTOP leaves the network service. */
const PS_STATES = /** @type {Record<string, string>} */ ({ I: "idle", R: "running", S: "sleeping", T: "stopped", U: "uninterruptible wait", Z: "zombie" });

/** @param {string} file */
const fileUri = (file) => `file:${encodeURI(file).replace(/\?/g, "%3F").replace(/#/g, "%23")}`;

/** @param {string} file @param {string[]} args @returns {Promise<string>} */
function run(file, args) {
  return new Promise((resolve, reject) =>
    execFile(file, args, { encoding: "utf8", timeout: DIAGNOSTIC_MS, killSignal: "SIGKILL", maxBuffer: 16 << 20 }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
  );
}

/** @param {string} file @param {string[]} args @param {import("node:child_process").ExecFileOptions} opts @returns {Promise<{ ok: boolean, stdout: string }>} */
function exec(file, args, opts) {
  return new Promise((resolve) => {
    execFile(file, args, { ...opts, encoding: "utf8" }, (err, stdout) => resolve({ ok: !err, stdout: String(stdout ?? "") })).stdin?.end();
  });
}

/** @param {string} node @param {string} bin @param {string} mark */
export function shCommand(node, bin, mark) {
  const q = (/** @type {string} */ s) => `'${s.replace(/'/g, `'\\''`)}'`;
  return `#!/bin/sh\n${mark}\nexec ${q(node)} ${q(bin)} "$@"\n`;
}

/** @param {string} file */
function readOrEmpty(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** @type {Platform} */
export const darwin = {
  id: "darwin",
  machine: "this Mac",
  terminal: "Terminal",
  then: " && ",
  homeShown: "~/Library/Application Support/Baton",
  commandShown: "~/.local/bin/baton",
  importWhere: "in Terminal, which needs Full Disk Access",
  historyWhileOpen: "so it works while your Chrome runs",
  defaultHome: () => path.join(os.homedir(), "Library", "Application Support", "Baton"),
  chrome: {
    app: CHROME_APP,
    binary: CHROME_BINARY,
    profiles: path.join(os.homedir(), "Library", "Application Support", "Google", "Chrome"),
    get: "open https://www.google.com/chrome/",
    open: "open -a 'Google Chrome'",
  },
  cookiesFile: ["Cookies"],
  // Chrome 158 encrypts cookies with a second key (v11) in any user-data-dir but its own folder, and
  // deletes at startup every cookie it cannot decrypt.
  // Measured: with this flag the agent Chrome reads and writes v10 and drops cookies it wrote as v11.
  chromeArgs: ["--disable-features=KeychainKeyProviderUserDataDirProtection"],
  signIns: { copied: true, dropped: "Chrome 158 and later encrypts cookies with another key in a profile outside Chrome's own folder" },

  processes() {
    const out = execFileSync("/bin/ps", ["-axww", "-o", "pid=,rss=,command="], { encoding: "utf8", maxBuffer: 64 << 20 });
    return out.split("\n").flatMap((l) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      return m ? [{ pid: Number(m[1]), rssKB: Number(m[2]), command: m[3] }] : [];
    });
  },

  commandOf(pid) {
    try {
      return execFileSync("/bin/ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
    } catch {
      return null;
    }
  },

  startDetached(file, args) {
    const child = spawn(file, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
    return child.pid;
  },

  launchChrome(args) {
    execFileSync("/usr/bin/open", ["-g", "-n", "-a", CHROME_APP, "--args", ...args]);
  },

  askToQuit(pid) {
    process.kill(pid, "SIGTERM");
  },

  // Activating by name could pick the user's own Chrome, so the app is activated by pid.
  raise(pid) {
    execFileSync("/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      `ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).activateWithOptions($.NSApplicationActivateIgnoringOtherApps)`,
    ]);
  },

  // Launch Services sends a Dock click, Spotlight or Finder open of Chrome to the agent Chrome when it
  // started first, even while the user's own Chrome runs (measured); the script hands each such open
  // to the user's Chrome.
  watchOpens(chromePid, port, raisedFile) {
    const child = spawn("/usr/bin/osascript", ["-l", "JavaScript", REDIRECT_OPENS, String(chromePid), CHROME_APP, String(port), raisedFile], { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
    return child.pid;
  },

  // osascript is the one sender every Mac has without an app bundle; macOS lists its notifications under
  // Script Editor.
  notify(n) {
    spawn("/usr/bin/osascript", notificationArgs(n), { detached: true, stdio: "ignore" })
      .on("error", () => {})
      .unref();
  },

  async backupDatabase(file, dst, readOnly) {
    execFileSync("/usr/bin/sqlite3", [readOnly ? `${fileUri(file)}?mode=ro` : fileUri(file), `.backup '${dst}'`], { stdio: ["ignore", "ignore", "pipe"] });
  },


  /** The app macOS asks about for this process: the one that started it, named by the bundle id macOS puts in its environment. */
  hostApp(env) {
    const id = env.__CFBundleIdentifier;
    const agentApp = id !== undefined && AGENT_APPS.has(id);
    if (id && /^[\w.-]+$/.test(id)) {
      const found = spawnSync("/usr/bin/mdfind", [`kMDItemCFBundleIdentifier == '${id}'`], { encoding: "utf8", timeout: 2000 }).stdout?.split("\n").find((l) => l.endsWith(".app"));
      if (found) return { name: path.basename(found, ".app"), agentApp };
    }
    const name = env.TERM_PROGRAM === "Apple_Terminal" ? "Terminal" : env.TERM_PROGRAM?.replace(/\.app$/, "") || "the app you run baton in";
    return { name, agentApp };
  },

  // macOS lets only apps the user allowed read another app's data; reading Chrome's folder fails with EPERM.
  profilesDenied: {
    message: (chromeDir, app) => `macOS does not let ${app} read Google Chrome's profiles in ${chromeDir}. Give ${app} Full Disk Access: run ${FULL_DISK_ACCESS}, turn on ${app}, then quit and reopen it`,
    fix: (app) => `In System Settings, Privacy & Security, Full Disk Access, turn on ${app}, then quit and reopen it`,
    grant: "Full Disk Access",
    command: FULL_DISK_ACCESS,
  },

  listenerOn(port) {
    const out = spawnSync("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"], { encoding: "utf8", timeout: 5_000 }).stdout ?? "";
    const pid = /^p(\d+)$/m.exec(out)?.[1];
    const name = /^c(.+)$/m.exec(out)?.[1];
    return pid && name ? `${name} (pid ${pid})` : null;
  },
  listenerCommand: (port) => `lsof -nP -iTCP:${port} -sTCP:LISTEN`,

  shellPath: {
    where: "~/.zprofile",
    adds: "one PATH line in ~/.zprofile",
    // Detached, so the interactive zsh cannot take the terminal from doctor while its rows still draw.
    async has(home, dir) {
      const shell = await exec("/bin/zsh", ["-lic", 'print -r -- "$PATH"'], { env: { HOME: home, USER: process.env.USER ?? "" }, timeout: 10_000, detached: true });
      return (shell.stdout.trim().split("\n").at(-1) ?? "").split(":").includes(dir);
    },
    persist: (home) => fs.appendFileSync(path.join(home, ".zprofile"), `\n${PATH_LINE}\n`),
    lost: {
      persisted: (home) => readOrEmpty(path.join(home, ".zprofile")).includes(PATH_LINE),
      what: "~/.zprofile adds ~/.local/bin to PATH, but a new zsh still does not have it",
      brief: "set in ~/.zprofile, lost by a new zsh",
      fix: "Look for a line in ~/.zshrc, ~/.zprofile or ~/.zlogin that sets PATH after it, and add ~/.local/bin there",
      command: "grep -sn PATH ~/.zprofile ~/.zshrc ~/.zlogin",
    },
  },

  commandFiles: [{ name: "baton", text: (node, bin, mark) => shCommand(node, bin, mark) }],

  claudeDesktop: { app: "Claude.app", applications: (home) => ["/Applications", path.join(home, "Applications")], support: "Library/Application Support/Claude" },

  runtime: {
    archive: (version) => `node-v${version}-darwin-arm64.tar.gz`,
    pin: "sha256",
    members: ["bin/node", "LICENSE"],
    binary: ["bin", "node"],
    link: (pkg, _dir, version) => fs.symlinkSync(path.join("..", "..", "node", version, "bin", "node"), path.join(pkg, "node")),
    through: ["node"],
  },

  tar: "tar",
  installCommand: "curl -fsSL https://raw.githubusercontent.com/GA-MO/baton/main/install.sh | bash",

  diagnostics: {
    /**
     * The browser and each helper on our profile. `type` is the browser, a renderer, the GPU process, or a
     * utility with its service, such as `utility network.mojom.NetworkService`.
     */
    async processes(userData) {
      const flag = `--user-data-dir=${userData}`;
      const out = await run("/bin/ps", ["-axww", "-o", "pid=,stat=,etime=,rss=,command="]);
      return out.split("\n").flatMap((l) => {
        const m = /^\s*(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(.*)$/.exec(l);
        if (!m || !(m[5].includes(`${flag} `) || m[5].endsWith(flag))) return [];
        return [{ pid: Number(m[1]), command: m[5], state: PS_STATES[m[2][0]] ?? m[2], stat: m[2], etime: m[3], rssMB: Math.round(Number(m[4]) / 1024) }];
      });
    },

    /**
     * Open file descriptors per pid, from lsof, which reads them from the kernel even for a stopped
     * process. Only numbered descriptors count: lsof also lists the cwd and mapped libraries.
     */
    async openFiles(pids) {
      /** @type {Map<number, number>} */
      const counts = new Map();
      if (pids.length === 0) return counts;
      // lsof exits 1 when one of the pids has gone; what it printed still counts.
      const out = await run("/usr/sbin/lsof", ["-nP", "-b", "-w", "-F", "p", "-p", pids.join(",")]).catch((e) => (typeof e?.stdout === "string" && e.stdout ? e.stdout : Promise.reject(e)));
      let pid = 0;
      for (const line of out.split("\n")) {
        if (line.startsWith("p")) pid = Number(line.slice(1));
        else if (/^f\d+$/.test(line)) counts.set(pid, (counts.get(pid) ?? 0) + 1);
      }
      return counts;
    },

    versionOnDisk: async () => (await run("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", INFO_PLIST])).trim(),

    async memory() {
      const [level, swap] = (await run("/usr/sbin/sysctl", ["-n", "kern.memorystatus_level", "vm.swapusage"])).trim().split("\n");
      return {
        freeMB: Math.round(os.freemem() / 2 ** 20),
        totalMB: Math.round(os.totalmem() / 2 ** 20),
        memorystatusLevel: Number(level),
        swap: swap?.trim() ?? null,
        loadavg: os.loadavg().map((n) => Math.round(n * 100) / 100),
      };
    },

    /** The last minute of the system log from our Chrome's processes, newest last. */
    async systemLog(pids) {
      if (pids.length === 0) return [];
      const out = await run("/usr/bin/log", ["show", "--last", "1m", "--style", "compact", "--predicate", `processID IN {${pids.join(",")}}`]);
      return out
        .split("\n")
        .filter((l) => l && !l.startsWith("Timestamp "))
        .slice(-LOG_LINES);
    },
  },
};

/** @param {{ title: string, subtitle: string, message: string }} n */
export function notificationArgs(n) {
  return [...NOTIFICATION.flatMap((line) => ["-e", line]), "--", n.title, n.subtitle, n.message];
}

export { REDIRECT_OPENS };
