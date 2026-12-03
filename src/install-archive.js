// @ts-check
import fs from "node:fs";
import { VERSION, installArchive } from "./install.js";
import { writeChecked } from "./self-update.js";

const [dir, archive, nodeArchive, shasums] = process.argv.slice(2);
try {
  const result = await installArchive(dir, fs.readFileSync(archive), VERSION, { kind: "local", archive: nodeArchive, shasums });
  if (result === "installed") writeChecked(dir, Date.now(), VERSION);
  console.log(result);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
