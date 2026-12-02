// @ts-check
// The ai snapshot Playwright takes of test/e2e/fixtures/orders.html, generated: rows have no name of
// their own. Refs follow ids, as Playwright's follow an element within one process, except that
// Playwright gives a new ref to an element whose accessible name changes (measured): a row and its
// status cell when the status changes.

/**
 * @param {{ ids?: number[], status?: Record<number, string>, dialog?: boolean, menu?: number, last?: string }} [o]
 * @returns {string}
 */
export function ordersYaml(o = {}) {
  const ids = o.ids ?? Array.from({ length: 500 }, (_, i) => 1001 + i);
  const rows = ids.flatMap((id) => {
    const status = o.status?.[id] ?? "Pending";
    const renamed = status === "Pending" ? "" : status;
    return [
      `      - row [ref=r${id}${renamed}]:`,
      `        - cell "${id}" [ref=r${id}a]`,
      `        - cell "Customer ${id - 1000}" [ref=r${id}b]`,
      `        - cell "${status}" [ref=r${id}c${renamed}]`,
      `        - cell [ref=r${id}d]:`,
      `          - button "Ship" [ref=r${id}e]`,
      `          - button "Delete" [ref=r${id}f]`,
    ];
  });
  const menu = Array.from({ length: o.menu ?? 0 }, (_, i) => `    - link "Report ${i + 1}" [ref=m${i}]`);
  const dialog = o.dialog ? ['  - dialog "New order" [ref=d1]:', '    - textbox "Customer" [ref=d2]', '    - button "Save" [ref=d3]'] : [];
  return [
    "- generic [ref=e1]:",
    ...(menu.length ? ["  - navigation [ref=e2]:", ...menu] : []),
    '  - heading "Orders" [level=1] [ref=e4]',
    '  - button "New order" [ref=e9]',
    "  - table [ref=e10]:",
    "    - caption [ref=e11]: Open orders",
    "    - rowgroup [ref=e12]:",
    "      - row [ref=e13]:",
    ...["Order", "Customer", "Status", "Actions"].map((h, i) => `        - columnheader "${h}" [ref=e${14 + i}]`),
    "    - rowgroup [ref=e18]:",
    ...rows,
    ...dialog,
    ...(o.last ? [`  - paragraph [ref=e20]: ${o.last}`] : []),
  ].join("\n");
}
