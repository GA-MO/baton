// On-disk state under OWNB_HOME (default ~/.own-browser, mode 700):
//   user-data/            Chrome profile (Cookies imported here)
//   spaces/<id>.json      one SpaceRecord per task space, including each page's RefTable
//   spaces/<id>.lease     pid of the `ownb run` currently driving the space (O_EXCL create)
//   cache/                Node compile cache
//
// Ownership rule (per separate-before-serializing-shared-state): a space file has exactly one writer at a
// time, the lease holder. Concurrent agents use different spaces, so they never write the same file. The
// browser itself is the only shared thing, and it is shared through CDP, not through files.
// Truth about which tabs exist lives in Chrome; a SpaceRecord is reconciled against Target.getTargets on load.

import type { RefTable } from "./refs.ts";

export type SpaceId = number & { readonly __brand: "SpaceId" };
/** Permanent per space: p1, p2, ... never reused after close (nextLabel only grows). */
export type PageLabel = `p${number}`;
/** CDP target id. Valid across processes for the life of the tab. Never shown to agents as something to persist. */
export type TargetId = string & { readonly __brand: "TargetId" };

export type Ownership = "agent" | "user";
/** Who opened the page decides whether finish() may close it. */
export type PageOrigin = "agent" | "popup" | "adopted";

export interface PageRecord {
  readonly label: PageLabel;
  readonly targetId: TargetId;
  readonly origin: PageOrigin;
  /** Last snapshot of this page; absent until the first snapshot. Replaced wholesale on each snapshot. */
  readonly refs?: RefTable;
}

export interface SpaceRecord {
  readonly id: SpaceId;
  readonly name: string;
  readonly ownership: Ownership;
  readonly createdAt: string; // ISO
  readonly nextLabel: number;
  readonly pages: readonly PageRecord[];
}

export class SpaceBusyError extends Error {
  readonly spaceId: SpaceId;
  readonly holderPid: number;
  constructor(spaceId: SpaceId, holderPid: number) {
    super(`task space ${spaceId} is in use by another ownb run (pid ${holderPid})`);
    this.spaceId = spaceId;
    this.holderPid = holderPid;
  }
}

export function ownbHome(): string {
  throw new Error("not implemented");
}

/** Allocates max(id)+1 by creating spaces/<id>.json with flag "wx"; retries on EEXIST. No global lock. */
export function createSpace(name: string): SpaceRecord {
  throw new Error("not implemented");
}

export function loadSpace(id: SpaceId): SpaceRecord | undefined {
  throw new Error("not implemented");
}

/** Write tmp + rename(2). A crash mid-write leaves the previous record. */
export function saveSpace(space: SpaceRecord): void {
  throw new Error("not implemented");
}

export function deleteSpace(id: SpaceId): void {
  throw new Error("not implemented");
}

export function listSpaces(): SpaceRecord[] {
  throw new Error("not implemented");
}

export interface Lease {
  readonly spaceId: SpaceId;
  release(): void; // unlink spaces/<id>.lease; also registered on process exit
}

/**
 * Creates spaces/<id>.lease with "wx" holding our pid. If it exists and the pid is dead
 * (process.kill(pid, 0) throws ESRCH), the lease is stale: take it over. Otherwise throw SpaceBusyError.
 */
export function acquireLease(id: SpaceId): Lease {
  throw new Error("not implemented");
}

/** Pure. Drops pages whose target no longer exists (closed by the human, crashed). */
export function reconcile(space: SpaceRecord, liveTargets: ReadonlySet<TargetId>): SpaceRecord {
  throw new Error("not implemented");
}
