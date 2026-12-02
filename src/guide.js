// @ts-check
// The guide `baton mcp` gives Claude, made from skill/SKILL.md so the skill and the MCP server never
// say different things. SKILL.md marks its shell-only parts with <!-- cli --> ... <!-- /cli -->, keeps
// MCP-only text inside <!-- mcp ... --> comments, and marks the rules every chat must see with
// <!-- core --> ... <!-- /core -->.

import fs from "node:fs";
import { help as apiHelp } from "./run.js";

const SKILL = new URL("../skill/SKILL.md", import.meta.url);

/** @param {string} skill */
export function mcpGuide(skill = fs.readFileSync(SKILL, "utf8")) {
  const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "");
  const intro = /<!-- mcp\n([\s\S]*?)-->/.exec(body)?.[1].trim();
  if (!intro) throw new Error("SKILL.md has no <!-- mcp --> intro");
  const text = body
    .replace(/<!-- cli -->\n[\s\S]*?<!-- \/cli -->\n?/g, "")
    .replace(/<!-- mcp\n([\s\S]*?)-->\n?/g, "$1")
    .replace(/<!-- (\/?core) -->\n?/g, "")
    .replace(/<!-- [^]*?-->\n?/g, "")
    .replaceAll("`baton run`", "`run`")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const core = [...body.matchAll(/<!-- core -->\n([\s\S]*?)<!-- \/core -->/g)].map((m) => m[1].trim());
  const instructions = `Baton drives the user's own local Google Chrome (a separate agent profile) for you.\n\n${intro}\n\nRules:\n\n${core.join("\n\n")}`;
  /** @type {Map<string, string>} */
  const sections = new Map();
  for (const part of text.split(/\n(?=## )/).slice(1)) {
    const title = part.slice(3, part.indexOf("\n"));
    sections.set(slug(title), part.trim());
  }
  return { instructions, text, sections };
}

/** @param {string} title */
const slug = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** What the `help` tool returns for `topic`: the whole guide, one of its sections, or an API reference. @param {string} [topic] */
export function guideTopic(topic) {
  const g = mcpGuide();
  if (!topic) return g.text;
  const t = topic.trim().toLowerCase();
  const section = g.sections.get(slug(t));
  if (section) return section;
  const api = apiHelp(t);
  if (!api.startsWith("unknown topic") && !api.startsWith("Topics:")) return api;
  return `unknown topic "${topic}". Guide sections: ${[...g.sections.keys()].join(", ")}. API references: space, page, selectors, files, dialogs, imported, cdp. Call help with no topic for the whole guide.`;
}
