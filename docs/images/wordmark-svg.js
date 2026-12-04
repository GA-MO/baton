#!/usr/bin/env node
// @ts-check
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PEARL, Term } from "../../src/ui.js";

export const WORDMARK_SVG = new URL("./wordmark.svg", import.meta.url);

const PITCH = 16;
const DOT = 13;
const PAD = 32;
const TOP = new Set(["█", "▀"]);
const BOTTOM = new Set(["█", "▄"]);
const CELLS_PER_PIXEL = 2;

function wordmarkPixels() {
  const lines = new Term({ isTTY: false, write: () => 0 }, { NO_COLOR: "1" }).blockWordmark();
  const width = Math.max(...lines.map((l) => l.length)) / CELLS_PER_PIXEL;
  const rows = lines.flatMap((line) => {
    const glyphs = Array.from({ length: width }, (_, i) => line[i * CELLS_PER_PIXEL] ?? " ");
    return [glyphs.map((g) => (TOP.has(g) ? 1 : 0)), glyphs.map((g) => (BOTTOM.has(g) ? 1 : 0))];
  });
  while (rows.length && rows[rows.length - 1].every((p) => p === 0)) rows.pop();
  return rows;
}

export function wordmarkSvg() {
  const pixels = wordmarkPixels();
  const width = PAD * 2 + pixels[0].length * PITCH;
  const height = PAD * 2 + pixels.length * PITCH;
  const stops = PEARL.map((c, i) => `      <stop offset="${i / (PEARL.length - 1)}" stop-color="rgb(${c.r},${c.g},${c.b})"/>`);
  const dots = pixels.flatMap((row, y) => row.flatMap((on, x) => (on ? [`    <rect x="${PAD + x * PITCH}" y="${PAD + y * PITCH}" width="${DOT}" height="${DOT}"/>`] : [])));
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Baton">`,
    "  <defs>",
    `    <linearGradient id="ramp" gradientUnits="userSpaceOnUse" x1="${PAD}" y1="0" x2="${width - PAD}" y2="0">`,
    ...stops,
    "    </linearGradient>",
    "  </defs>",
    `  <rect x="0" y="0" width="${width}" height="${height}" rx="14" fill="#171614"/>`,
    '  <g fill="url(#ramp)">',
    ...dots,
    "  </g>",
    "</svg>",
    "",
  ].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(WORDMARK_SVG, wordmarkSvg());
  console.log(`wrote ${fileURLToPath(WORDMARK_SVG)}`);
}
