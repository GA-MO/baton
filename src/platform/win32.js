// @ts-check
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { shCommand } from "./darwin.js";

/** @typedef {import("./contract.js").Platform} Platform */
/** @typedef {import("./contract.js").ProcessLine} ProcessLine */

const SYSTEM32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const POWERSHELL = path.join(SYSTEM32, "WindowsPowerShell", "v1.0", "powershell.exe");
const LOCAL = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
const QUERY_MS = 15_000;
const DIAGNOSTIC_MS = 1800;

const CHROME_CANDIDATES = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], LOCAL].filter((d) => d !== undefined).map((dir) => path.join(dir, "Google", "Chrome", "Application", "chrome.exe"));
const CHROME_BINARY = CHROME_CANDIDATES.find((f) => fs.existsSync(f)) ?? CHROME_CANDIDATES[0];

// PowerShell writes in the console's code page unless told otherwise, which mangles a path in Thai.
// Constrained Language Mode (AppLocker, WDAC) refuses the setting, and the query still runs without it.
const UTF8 = "try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}; ";

/** @param {string} script */
const powershell = (script) => [POWERSHELL, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", UTF8 + script]];

/** @param {string} script @param {NodeJS.ProcessEnv} [env] */
function runPowerShell(script, env) {
  const [file, args] = powershell(script);
  return execFileSync(/** @type {string} */ (file), /** @type {string[]} */ (args), { encoding: "utf8", timeout: QUERY_MS, maxBuffer: 64 << 20, windowsHide: true, env: env ? { ...process.env, ...env } : process.env });
}

/** @param {string} script @param {number} timeout @returns {Promise<string>} */
function runPowerShellAsync(script, timeout) {
  const [file, args] = powershell(script);
  return new Promise((resolve, reject) =>
    execFile(/** @type {string} */ (file), /** @type {string[]} */ (args), { encoding: "utf8", timeout, maxBuffer: 64 << 20, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
  );
}

/** @param {string} value */
const quoted = (value) => `'${value.replace(/'/g, "''")}'`;

/**
 * One argument as CommandLineToArgvW reads it back: Start-Process joins its list with spaces and
 * quotes nothing.
 * @param {string} arg
 */
export function commandLineArg(arg) {
  if (arg !== "" && !/[\s"]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

/**
 * Chrome quotes `--user-data-dir="C:\...\user-data"` in its helpers' lines.
 * @param {string} exe @param {string} commandLine
 */
export function plainCommand(exe, commandLine) {
  const line = commandLine.trimStart();
  const end = line.startsWith('"') ? line.indexOf('"', 1) + 1 : line.search(/\s|$/);
  const args = line.slice(end).replace(/"/g, "").trim();
  const binary = exe.toLowerCase() === CHROME_BINARY.toLowerCase() ? CHROME_BINARY : exe;
  return args ? `${binary} ${args}` : binary;
}

const PROCESS_FIELDS = "'{0}|{1}|{2}|{3}' -f $_.ProcessId, [int64]($_.WorkingSetSize / 1024), $_.ExecutablePath, $_.CommandLine";

/** @param {string} out @returns {ProcessLine[]} */
function processLines(out) {
  return out.split(/\r?\n/).flatMap((l) => {
    const m = /^(\d+)\|(\d+)\|([^|]*)\|(.*)$/.exec(l);
    return m && m[3] ? [{ pid: Number(m[1]), rssKB: Number(m[2]), command: plainCommand(m[3], m[4]) }] : [];
  });
}

/** Its sender is PowerShell, the one app id every Windows knows. */
const TOAST = `
$n = $env:BATON_TOAST | ConvertFrom-Json
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText04)
$lines = $xml.GetElementsByTagName('text')
$lines.Item(0).AppendChild($xml.CreateTextNode($n.title)) | Out-Null
$lines.Item(1).AppendChild($xml.CreateTextNode($n.subtitle)) | Out-Null
$lines.Item(2).AppendChild($xml.CreateTextNode($n.message)) | Out-Null
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($toast)
`;

const USER_PATH = "[Environment]::GetEnvironmentVariable('Path', 'User')";

/** @param {string} a @param {string} b */
const samePath = (a, b) => a.trim().replace(/\\+$/, "").toLowerCase() === b.replace(/\\+$/, "").toLowerCase();

/**
 * cmd.exe reads a .cmd file in the console's code page, so a path in Thai written into it breaks.
 * Paths are written relative to the file's own folder (%~dp0), which cmd fills in itself, and a %
 * is doubled to stay text.
 * @param {string} node @param {string} bin @param {string} mark @param {string} dir
 */
export function cmdCommand(node, bin, mark, dir) {
  const from = (/** @type {string} */ file) => {
    const relative = path.win32.relative(dir, file);
    return (path.win32.isAbsolute(relative) ? relative : `%~dp0${relative}`).replace(/%(?!~dp0)/g, "%%");
  };
  return `@echo off\r\nrem ${mark}\r\n"${from(node)}" "${from(bin)}" %*\r\n`;
}

/** @type {Platform} */
export const win32 = {
  id: "win32",
  machine: "this PC",
  terminal: "PowerShell",
  then: "; ",
  homeShown: "%LOCALAPPDATA%\\Baton",
  commandShown: "~\\.local\\bin\\baton.cmd",
  importWhere: "in PowerShell",
  historyWhileOpen: "so it works while your Chrome runs",
  defaultHome: () => path.join(LOCAL, "Baton"),
  chrome: {
    app: CHROME_BINARY,
    binary: CHROME_BINARY,
    profiles: path.join(LOCAL, "Google", "Chrome", "User Data"),
    get: "start https://www.google.com/chrome/",
    open: "start chrome",
  },
  cookiesFile: ["Network", "Cookies"],
  chromeArgs: [],
  // Measured on Chrome 158 (scripts/windows-cookie-spike.js in CI): the user's Chrome writes v20
  // cookies, and a Chrome on another --user-data-dir deletes them at startup with either Local State
  // key copied; its own cookies it writes as v10 and keeps.
  signIns: {
    copied: false,
    why: "Chrome on Windows locks your sign-ins to your own Chrome (App-Bound Encryption, Chrome 127 and later), so no other Chrome can read them",
    instead: "Sign in to each site once in the agent's window when the agent asks you to; the agent Chrome keeps that sign-in",
  },

  processes: () => processLines(runPowerShell(`Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe'" | ForEach-Object { ${PROCESS_FIELDS} }`)),

  commandOf(pid) {
    try {
      return processLines(runPowerShell(`Get-CimInstance Win32_Process -Filter "ProcessId = ${Number(pid)}" | ForEach-Object { ${PROCESS_FIELDS} }`))[0]?.command ?? null;
    } catch {
      return null;
    }
  },

  // A child Node spawns on Windows inherits every inheritable handle, the caller's stdout pipe
  // included, so a Chrome started that way holds an agent's `baton start` open for as long as it
  // runs (measured in CI). Start-Process starts it through ShellExecute, which passes on none.
  startDetached(file, args, { hidden }) {
    const out = runPowerShell("$a = $env:BATON_START | ConvertFrom-Json; (Start-Process -FilePath $a.file -ArgumentList $a.args -WindowStyle $a.style -PassThru).Id", {
      BATON_START: JSON.stringify({ file, args: args.map(commandLineArg), style: hidden ? "Hidden" : "Normal" }),
    });
    const pid = Number(out.trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  },

  launchChrome(args) {
    win32.startDetached(CHROME_BINARY, args, { hidden: false });
  },

  // Without /F, taskkill asks the process to close its windows, as clicking X would.
  askToQuit(pid) {
    try {
      execFileSync(path.join(SYSTEM32, "taskkill.exe"), ["/PID", String(pid)], { stdio: "ignore", timeout: QUERY_MS, windowsHide: true });
    } catch {}
  },

  raise(pid) {
    runPowerShell(`(New-Object -ComObject WScript.Shell).AppActivate(${Number(pid)}) | Out-Null`);
  },

  // A taskbar or Start menu click opens chrome.exe on the default profile, which is the user's Chrome
  // and never this one, so there is nothing to hand on.
  watchOpens: null,

  notify(n) {
    const [file, args] = powershell(TOAST);
    spawn(/** @type {string} */ (file), /** @type {string[]} */ (args), { detached: true, stdio: "ignore", windowsHide: true, env: { ...process.env, BATON_TOAST: JSON.stringify(n) } })
      .on("error", () => {})
      .unref();
  },

  async backupDatabase(file, dst, readOnly) {
    const { loadSqlite } = await import("../imported.js");
    const { DatabaseSync, backup } = await loadSqlite();
    const db = new DatabaseSync(file, { readOnly });
    try {
      // node:sqlite's backup reports another program's exclusive lock as "not an error"; a read reports
      // "database is locked", which sends import to copying the file instead.
      db.prepare("SELECT count(*) FROM sqlite_master").get();
      await backup(db, dst);
    } finally {
      db.close();
    }
  },


  hostApp: (env) => ({ name: env.TERM_PROGRAM || "PowerShell", agentApp: false }),

  profilesDenied: {
    message: (chromeDir) => `Windows does not let this account read Google Chrome's profiles in ${chromeDir}`,
    fix: () => "Run baton as the Windows user who uses Google Chrome",
    grant: "access",
    command: "whoami",
  },

  listenerOn(port) {
    try {
      const out = runPowerShell(
        `Get-NetTCPConnection -LocalPort ${Number(port)} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 | ForEach-Object { '{0}|{1}' -f $_.OwningProcess, (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName }`,
      );
      const m = /^(\d+)\|(.+)$/m.exec(out.trim());
      return m ? `${m[2]} (pid ${m[1]})` : null;
    } catch {
      return null;
    }
  },
  listenerCommand: (port) => `Get-NetTCPConnection -LocalPort ${port} -State Listen`,

  shellPath: {
    where: "your user PATH",
    adds: "~\\.local\\bin in your user PATH",
    // Windows matches PATH entries without case and with or without a closing backslash.
    async has(_home, dir) {
      const out = await runPowerShellAsync(`[Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + ${USER_PATH}`, 10_000);
      return out.trim().split(";").some((entry) => samePath(entry, dir));
    },
    // The user PATH is REG_EXPAND_SZ; SetEnvironmentVariable would write it back as REG_SZ with every
    // %VAR% expanded, so the value is written through the registry and the change announced after.
    persist: (_home, dir) => {
      runPowerShell(`
$key = 'HKCU:\\Environment'
$raw = (Get-Item $key).GetValue('Path', '', 'DoNotExpandEnvironmentNames')
$parts = @($raw -split ';' | Where-Object { $_ })
$d = ${quoted(dir)}
if (-not ($parts | Where-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\') -ieq $d.TrimEnd('\\') })) {
  New-ItemProperty -Path $key -Name Path -PropertyType ExpandString -Value (($parts + $d) -join ';') -Force | Out-Null
  [Environment]::SetEnvironmentVariable('BATON_PATH_CHANGED', '1', 'User')
  [Environment]::SetEnvironmentVariable('BATON_PATH_CHANGED', $null, 'User')
}`);
    },
    lost: null,
  },

  // baton.cmd for PowerShell and cmd, and a sh script for Git Bash, the shell of Claude Code on
  // Windows, which runs no .cmd by its bare name.
  commandFiles: [
    { name: "baton.cmd", text: cmdCommand },
    { name: "baton", text: (node, bin, mark) => shCommand(node.replace(/\\/g, "/"), bin.replace(/\\/g, "/"), mark) },
  ],

  claudeDesktop: { app: "AnthropicClaude", applications: () => [LOCAL], support: path.join("AppData", "Roaming", "Claude") },

  // Windows lets anyone make a junction, while a symlink needs Developer Mode, so the runtime is
  // reached through a junction to its folder.
  runtime: {
    archive: (version) => `node-v${version}-win-x64.zip`,
    pin: "windowsSha256",
    members: ["node.exe", "LICENSE"],
    binary: ["node.exe"],
    link: (pkg, dir, version) => fs.symlinkSync(path.join(dir, "node", version), path.join(pkg, "node"), "junction"),
    through: ["node", "node.exe"],
  },

  // The tar Windows ships (bsdtar) unpacks zip as well; a GNU tar earlier on PATH reads C: as a host.
  tar: path.join(SYSTEM32, "tar.exe"),
  installCommand: "irm https://raw.githubusercontent.com/GA-MO/baton/main/install.ps1 | iex",

  diagnostics: {
    async processes(userData) {
      const flag = `--user-data-dir=${userData}`;
      const out = await runPowerShellAsync(
        `Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe'" | ForEach-Object { '{0}|{1}|{2}|{3}|{4}' -f $_.ProcessId, [int64]($_.WorkingSetSize / 1024), [int]((Get-Date) - $_.CreationDate).TotalSeconds, $_.ExecutablePath, $_.CommandLine }`,
        DIAGNOSTIC_MS,
      );
      return out.split(/\r?\n/).flatMap((l) => {
        const m = /^(\d+)\|(\d+)\|(\d+)\|([^|]*)\|(.*)$/.exec(l);
        if (!m) return [];
        const command = plainCommand(m[4], m[5]);
        if (!(command.includes(`${flag} `) || command.endsWith(flag))) return [];
        return [{ pid: Number(m[1]), command, state: null, stat: null, etime: `${m[3]}s`, rssMB: Math.round(Number(m[2]) / 1024) }];
      });
    },
    // Windows counts handles, its nearest to open files.
    async openFiles(pids) {
      if (pids.length === 0) return new Map();
      const filter = pids.map((pid) => `ProcessId = ${Number(pid)}`).join(" OR ");
      const out = await runPowerShellAsync(`Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object { '{0}|{1}' -f $_.ProcessId, $_.HandleCount }`, DIAGNOSTIC_MS);
      return new Map(out.split(/\r?\n/).flatMap((l) => {
        const m = /^(\d+)\|(\d+)$/.exec(l.trim());
        return m ? [[Number(m[1]), Number(m[2])]] : [];
      }));
    },
    versionOnDisk: async () => {
      const found = fs.readdirSync(path.dirname(CHROME_BINARY)).filter((n) => /^\d+\.\d+\.\d+\.\d+$/.test(n));
      if (!found.length) throw new Error(`no version folder beside ${CHROME_BINARY}`);
      return found.sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1) ?? "";
    },
    memory: async () => ({ freeMB: Math.round(os.freemem() / 2 ** 20), totalMB: Math.round(os.totalmem() / 2 ** 20) }),
    systemLog: async (pids) => {
      if (pids.length === 0) return [];
      throw new Error("Windows keeps no log per process that baton reads");
    },
  },
};
