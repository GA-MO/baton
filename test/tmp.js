// @ts-check
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** @type {string[]} */
const made = [];
process.on("exit", () => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** A new directory in the system temp dir, removed when the test file that made it exits. @param {string} prefix */
export function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}
