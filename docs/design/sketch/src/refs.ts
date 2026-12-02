// Snapshot refs that survive across ownb invocations. Pure module: no Playwright, no I/O.
//
// Measured facts this module is built on (playwright-core 1.64.1, Chrome 155):
//  - page.ariaSnapshot({ mode: "ai" }) returns YAML with [ref=eN] (and fNeM inside iframes).
//  - locator("aria-ref=eN") resolves only against the injected script's _lastAriaSnapshotForQuery.
//    That script lives in a per-connection utility world, so after reconnect: count() === 0.
//  - A new process re-snapshotting renumbers from e1 in DOM order. Unchanged page -> same numbers.
//    Inserted element above -> every later number shifts (custname went e5 -> e9).
//  - Within one process, Playwright keeps refs stable across snapshots (element expandos; new nodes get new numbers).
// So refs are native within a process, and translated across processes by descriptor.
//
// Descriptor = role + accessible name + parent-block hash + ordinal among identical descriptors.
// The parent block is the parent node's subtree rendered without refs, which pins "the Delete button in the
// Gamma row" rather than "the third Delete button". Prototype (proto/refs2.mjs) results:
//   rows reordered (Gamma moved to top): @e8 -> e4, clicked Gamma's Delete     (correct)
//   row text edited:                     @e4 -> e6, clicked Alpha's Delete     (correct)
//   ordinal-only variant on row removal: refused as stale                      (correct)

/** "e12" or "f1e3". Agents write "@e12", "ref=e12", or "e12"; selectors.ts normalizes. */
export type Ref = string & { readonly __brand: "Ref" };

export interface RefDescriptor {
  readonly role: string;
  readonly name: string;
  /** Short hash of the parent node's subtree text (refs and [active] stripped). */
  readonly context: string;
  /** Index among refs with equal (role, name, context), in snapshot order. */
  readonly ordinal: number;
  /** Number of refs with equal (role, name, context). A count change means the neighborhood changed. */
  readonly count: number;
}

export interface RefTable {
  /** Main-frame URL when the snapshot was taken. A different document makes every ref stale. */
  readonly url: string;
  /** Identifies the process that took it; refs from the current process skip translation. */
  readonly takenBy: string;
  readonly takenAt: string;
  readonly refs: Readonly<Record<string, RefDescriptor>>;
}

/** Pure. Parses Playwright's ai-mode YAML into descriptors. Memoizes parent-block hashes (big lists are O(n)). */
export function describeSnapshot(yaml: string): Map<Ref, RefDescriptor> {
  throw new Error("not implemented");
}

/** Pure. Rewrites "[ref=e5]" to "[@e5]" so the printed tree matches the selector syntax agents type. */
export function renderForAgent(yaml: string): string {
  throw new Error("not implemented");
}

export type Translation =
  | { readonly kind: "same"; readonly ref: Ref } // table taken by this process: use aria-ref directly
  | { readonly kind: "moved"; readonly from: Ref; readonly to: Ref }
  | { readonly kind: "stale"; readonly ref: Ref; readonly message: string };

/**
 * Pure. `fresh` is undefined when the table was taken by this process (no re-snapshot needed).
 * Stale cases, each with an agent-facing message that names the element and says "take a new snapshot":
 *   unknown ref; URL changed; no fresh ref with equal (role, name, context, ordinal) and equal count.
 */
export function translateRef(
  table: RefTable,
  ref: Ref,
  current: { readonly process: string; readonly url: string; readonly fresh?: Map<Ref, RefDescriptor> },
): Translation {
  throw new Error("not implemented");
}
