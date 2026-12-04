// @ts-check

/**
 * @typedef {{ pid: number, rssKB: number, command: string }} ProcessLine
 */

/**
 * @typedef {{ pid: number, command: string, state: string | null, stat: string | null, etime: string | null, rssMB: number }} DiagnosticProcess
 */

/**
 * @typedef {{
 *   where: string,
 *   adds: string,
 *   has: (home: string, dir: string) => Promise<boolean>,
 *   persist: (home: string, dir: string) => void,
 *   lost: { persisted: (home: string, dir: string) => boolean, what: string, brief: string, fix: string, command: string } | null,
 * }} ShellPath
 */

/**
 * @typedef {{
 *   archive: (version: string) => string,
 *   pin: "sha256" | "windowsSha256",
 *   members: string[],
 *   binary: string[],
 *   link: (pkg: string, dir: string, version: string) => void,
 *   through: string[],
 * }} Runtime
 */

/**
 * @typedef {{
 *   id: "darwin" | "win32",
 *   machine: string,
 *   terminal: string,
 *   then: string,
 *   homeShown: string,
 *   commandShown: string,
 *   importWhere: string,
 *   historyWhileOpen: string,
 *   defaultHome: () => string,
 *   chrome: { app: string, binary: string, profiles: string, get: string, open: string },
 *   cookiesFile: string[],
 *   chromeArgs: string[],
 *   signIns: { copied: true, dropped: string } | { copied: false, why: string, instead: string },
 *   processes: () => ProcessLine[],
 *   commandOf: (pid: number) => string | null,
 *   startDetached: (file: string, args: string[], opts: { hidden: boolean }) => number | undefined,
 *   launchChrome: (args: string[]) => void,
 *   askToQuit: (pid: number) => void,
 *   raise: (pid: number) => void,
 *   watchOpens: ((chromePid: number, port: number, raisedFile: string) => number | undefined) | null,
 *   notify: (n: { title: string, subtitle: string, message: string }) => void,
 *   backupDatabase: (file: string, dst: string, readOnly: boolean) => Promise<void>,
 *   hostApp: (env: NodeJS.ProcessEnv) => { name: string, agentApp: boolean },
 *   profilesDenied: { message: (chromeDir: string, app: string) => string, fix: (app: string) => string, grant: string, command: string },
 *   listenerOn: (port: number) => string | null,
 *   listenerCommand: (port: number) => string,
 *   shellPath: ShellPath,
 *   commandFiles: { name: string, text: (node: string, bin: string, mark: string, dir: string) => string }[],
 *   claudeDesktop: { app: string, applications: (home: string) => string[], support: string },
 *   runtime: Runtime,
 *   tar: string,
 *   installCommand: string,
 *   diagnostics: {
 *     processes: (userData: string) => Promise<DiagnosticProcess[]>,
 *     openFiles: (pids: number[]) => Promise<Map<number, number>>,
 *     versionOnDisk: () => Promise<string>,
 *     memory: () => Promise<Record<string, unknown>>,
 *     systemLog: (pids: number[]) => Promise<string[]>,
 *   },
 * }} Platform
 */

export {};
