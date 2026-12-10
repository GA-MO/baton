// @ts-check

/**
 * A popup that has closed and stays in the DOM only to play its exit animation: Radix marks it
 * data-state="closed" until it unmounts. Only popups match: a trigger, a Collapsible or an Accordion
 * item at rest carries the same attribute while it is on screen. Code that runs in the page cannot
 * import this, so it takes the selector as an argument.
 */
export const CLOSED_POPUP =
  ":is(body > *, [data-radix-popper-content-wrapper] > *, [role=dialog], [role=alertdialog], [role=listbox], [role=menu], [role=tooltip])[data-state=closed]";
