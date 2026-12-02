// Human-run cookie import. Replaces import-profile.sh with the same policy, in Node, with parameterized SQL.
// Invariants (grounding.md hard constraints):
//  - allowlist only; rows outside it are deleted before the file reaches the agent profile
//  - cookie values stay encrypted; never touches the Keychain; never reads Login Data
//  - refuses while the agent browser runs (Chrome holds the SQLite file)
// Uses node:sqlite (Node 22.23: DatabaseSync + backup() verified present; prints an ExperimentalWarning we suppress).

/** A registrable domain the user typed, normalized. Branded so SQL building only accepts parsed input. */
export type AllowedDomain = string & { readonly __brand: "AllowedDomain" };

export interface ImportRequest {
  /** Chrome profile directory name under ~/Library/Application Support/Google/Chrome, e.g. "Default", "Profile 1". */
  readonly fromProfile: string;
  readonly only: readonly AllowedDomain[];
}

export interface ImportResult {
  readonly keptRows: number;
  readonly perDomain: ReadonlyMap<AllowedDomain, number>;
  readonly destination: string; // <home>/user-data/Default/Cookies
}

/** Boundary parse: lowercases, strips leading ".", rejects empty, wildcards, quotes, and anything outside [a-z0-9.-]. */
export function parseAllowlist(csv: string): AllowedDomain[] {
  throw new Error("not implemented");
}

/**
 * Pure: the DELETE statement keeping only allowlisted hosts.
 * host_key = d OR host_key = '.'||d OR host_key LIKE '%.'||d, all as bound parameters.
 */
export function allowlistDelete(domains: readonly AllowedDomain[]): { sql: string; params: string[] } {
  throw new Error("not implemented");
}

/** Lists Chrome profile dirs (Default, Profile N) with their display names from Local State. */
export function listChromeProfiles(): Array<{ dir: string; name: string }> {
  throw new Error("not implemented");
}

/**
 * Idempotent: running twice with the same args yields the same Cookies file.
 * Crash-safe: writes Cookies.importing, then rename(2) over Cookies; a crash leaves the old file intact.
 * Steps: refuse if browser.isRunning(); backup(src, tmp); DELETE outside allowlist; VACUUM; count; rename; chmod 600.
 */
export async function importCookies(req: ImportRequest): Promise<ImportResult> {
  throw new Error("not implemented");
}
