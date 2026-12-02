// The selector grammar agents type (ego-browser compatible) parsed into a small union. Pure.
// Most forms are already Playwright selector syntax and pass through untouched; only refs and loc= need work.

import type { Ref } from "./refs.ts";

export type Target =
  /** "@e12" | "ref=e12" | "e12" */
  | { readonly kind: "ref"; readonly ref: Ref }
  /** "loc=role:button[name='Sign in']" | "[name*='Sign']" -> page.getByRole(role, { name, exact }) */
  | { readonly kind: "role"; readonly role: string; readonly name?: string; readonly exact: boolean }
  /** "loc=href:/settings" -> a[href] whose resolved href contains the value */
  | { readonly kind: "href"; readonly href: string }
  /**
   * Everything else is handed to page.locator() verbatim: raw CSS, "loc=css:" (prefix stripped) -> CSS,
   * text=..., "text=\"exact\"", xpath=..., css=..., :has-text(), :text-is(), ">> nth=N".
   * Playwright's own semantics match the ego contract here (unquoted text: case-insensitive substring).
   */
  | { readonly kind: "playwright"; readonly selector: string };

export class SelectorSyntaxError extends Error {}

/** Pure. Throws SelectorSyntaxError with an example of the nearest valid form. */
export function parseSelector(input: string): Target {
  throw new Error("not implemented");
}
