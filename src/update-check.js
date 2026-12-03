// @ts-check
import { checkLatest, latestUrl } from "./self-update.js";

const [dir] = process.argv.slice(2);
if (dir) {
  try {
    await checkLatest(dir, latestUrl());
  } catch {}
}
