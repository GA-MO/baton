import { mkdirSync } from "node:fs";
import { loadavg } from "node:os";
import path from "node:path";

const HERE = import.meta.dir;
export const ROOT = path.resolve(HERE, "..");
export const STATE = path.join(HERE, ".state");
export const RESULTS = path.join(HERE, "results");

export const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const AB = path.join(HERE, "node_modules/.bin/agent-browser");
export const NODE = Bun.which("node") ?? "node";
/** The checkout whose Baton the bench drives: this one, or BATON_REPO for a before/after pair. */
export const REPO = path.resolve(process.env.BATON_REPO ?? ROOT);
export const BATON_JS = path.join(REPO, "bin/baton.js");
export const BATON = [NODE, BATON_JS];

export const PORT = Number(process.env.FIXTURE_PORT ?? process.env.TWIN_PORT ?? 4799);
export const CROSS_PORT = PORT + 1;
export const S = `http://localhost:${PORT}`;
export const LABEL = process.env.LABEL ?? "run";

const BATON_PORT = process.env.BATON_PORT ?? "9444";
const BATON_HOME = process.env.BATON_HOME ?? path.join(STATE, "baton-home");
if (BATON_PORT === "9333" || BATON_HOME.includes("Application Support/Baton")) throw new Error("bench drives a scratch Baton: set BATON_PORT to a free port (not 9333) and BATON_HOME to a scratch directory");

export const abEnv = { ...process.env, AGENT_BROWSER_EXECUTABLE_PATH: CHROME };
export const bEnv = { ...process.env, BATON_HOME, BATON_PORT };
export const BATON_HOME_DIR = BATON_HOME;

mkdirSync(STATE, { recursive: true });
mkdirSync(RESULTS, { recursive: true });

export const load = () => loadavg().map((x) => Math.round(x * 100) / 100);

export const exec = (cmd: string[], env: Record<string, string | undefined>, stdin?: string) => {
  const t = performance.now();
  const p = Bun.spawnSync(cmd, { env, stdin: stdin === undefined ? "ignore" : Buffer.from(stdin) });
  return { ms: performance.now() - t, out: p.stdout.toString() + p.stderr.toString(), code: p.exitCode ?? -1 };
};

export const gitHead = () => exec(["git", "-C", REPO, "rev-parse", "--short", "HEAD"], process.env).out.trim();
