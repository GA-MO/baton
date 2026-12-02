// `ownb run`: one Node process, one CDP connection, one agent script.
// Lifetime: ensureRunning -> connectOverCDP -> quarantine dialogs -> run script with globals -> save state ->
// release leases -> browser.close() (for connectOverCDP this only disconnects; pages stay, verified).

import type { ExitCode } from "../bin/ownb.ts";
import type { TaskSpace } from "./runtime.ts";
import type { SpaceId, SpaceRecord } from "./store.ts";

/** The globals an agent script sees. Nothing else from ownb is reachable. */
export interface ScriptGlobals {
  /** By name: creates a new space (opens p1 as a background window). By id: resumes an agent-owned space. */
  taskSpace(nameOrId: string | number): Promise<TaskSpace>;
  /** Resume a space after handOff(); flips ownership back to "agent". */
  takeOverTaskSpace(id: number): Promise<TaskSpace>;
  /** Take a user-owned space the human explicitly asked the agent to use. */
  claimTaskSpace(id: number): Promise<TaskSpace>;
  listTaskSpaces(): Promise<ReadonlyArray<Pick<SpaceRecord, "id" | "name" | "ownership"> & { pages: string[] }>>;
  /** Prints signatures and examples for a topic: "page", "space", "selectors", "files", "dialogs", "cdp". */
  help(topic?: string): string;
}

export interface RunOptions {
  /** Hard ceiling for the whole script. On expiry: print what was running, disconnect, exit 1. Pages stay. */
  readonly timeoutMs: number;
}

/**
 * Executes code as the body of an AsyncFunction whose parameters are the ScriptGlobals names, so top-level
 * await and dynamic import("node:fs/promises") work, and the script cannot reach ownb internals by name.
 * Errors: prints `ownb: <message>` (stack trimmed to the script's own frames) to stderr.
 * Always (finally): save every touched SpaceRecord, release leases, disconnect.
 */
export async function runScript(code: string, options: RunOptions): Promise<ExitCode> {
  throw new Error("not implemented");
}

/** Reads the whole script from stdin (heredoc). Rejects an empty script with usage help. */
export async function readStdin(): Promise<string> {
  throw new Error("not implemented");
}

export type { SpaceId };
