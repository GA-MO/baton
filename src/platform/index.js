// @ts-check
import { darwin } from "./darwin.js";
import { win32 } from "./win32.js";

/** @typedef {import("./contract.js").Platform} Platform */

/** @type {Partial<Record<NodeJS.Platform, Platform>>} */
const BY_PLATFORM = { darwin, win32 };

const chosen = BY_PLATFORM[process.platform];
if (!chosen) throw new Error(`baton runs on macOS and Windows, and this is ${process.platform}`);

export const platform = chosen;
