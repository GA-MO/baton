#!/usr/bin/env node
// ownb CLI entry. Thin shell: parse argv, dispatch, map errors to exit codes.
// Only `run` imports playwright-core (lazily, ~130 ms + ~90 MB RSS measured); start/stop/status/import never load it.
//
//   ownb import --only trello.com,atlassian.com [--from "Profile 1"]   (human, in Terminal)
//   ownb import --list                                                  (list Chrome profiles)
//   ownb start | stop | status
//   ownb run [-e '<code>'] [--timeout 120000]                          (code from -e or stdin heredoc)

import { enableCompileCache } from "node:module";
import { ownbHome } from "../src/store.ts";

/** Exit codes are part of the agent contract: SKILL.md tells agents what each means. */
export const EXIT = {
  ok: 0,
  scriptError: 1, // the agent's script threw; message printed to stderr
  usage: 2,
  browserUnavailable: 3, // Chrome missing, or port held by a process that is not our profile
  spaceBusy: 4, // another `ownb run` holds the lease on this task space
  userControl: 5, // space is handed to the human; agent must stop
} as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export type Command =
  | { kind: "import"; from: string; only: readonly string[] }
  | { kind: "import-list" }
  | { kind: "start" }
  | { kind: "stop" }
  | { kind: "status"; json: boolean }
  | { kind: "run"; source: { from: "inline"; code: string } | { from: "stdin" }; timeoutMs: number };

/** Pure. Throws UsageError with the usage text on bad input. */
export function parseArgs(argv: readonly string[]): Command {
  throw new Error("not implemented");
}

export async function main(argv: readonly string[]): Promise<ExitCode> {
  // Compile cache measured: -30 ms per invocation (180 -> 150 ms bare import). Cache lives under ownbHome()/cache.
  enableCompileCache(`${ownbHome()}/cache`);
  // TODO dispatch:
  //  import  -> (await import("../src/import.ts")).importCookies(...)
  //  start   -> browser.ensureRunning(); print endpoint
  //  stop    -> browser.stop()
  //  status  -> browser.status() + store.listSpaces(); print text or JSON
  //  run     -> (await import("../src/run.ts")).runScript(code, { timeoutMs })
  throw new Error("not implemented");
}
