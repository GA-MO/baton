// @ts-check

/** @typedef {{ r: number, g: number, b: number }} Rgb */
/** @typedef {0 | 1 | 2 | 3} ColorLevel */
/** @typedef {{ isTTY?: boolean, columns?: number, rows?: number, write: (text: string) => unknown }} Stream */

const ESC = "\x1b[";
const RESET = `${ESC}0m`;
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

/** @param {string} hex @returns {Rgb} */
const rgb = (hex) => ({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) });

export const ACCENT = rgb("#e4e6e9");
export const GLOW = rgb("#c8cbd0");
export const ADDED = rgb("#5ec489");
export const DANGER = rgb("#e8636b");
export const LIVE = rgb("#f0b45c");
export const PEARL = [rgb("#bcc0ca"), rgb("#feeae1"), rgb("#c0cef2")];

/** @type {[Rgb, number][]} */
const BASIC = [[ACCENT, 97], [GLOW, 37], [ADDED, 32], [DANGER, 31], [LIVE, 33]];

const INDENT = "  ";
const WIDEST_RULE = 62;
const WIDEST_LINE = 120;
const PLAIN_COLUMNS = 80;
const GAP = 3;
const NARROWEST_RIGHT = 28;
const ROOMY_RIGHT = 44;
const ORB = "◍";
const LETTERS = [
  ["1110", "1001", "1110", "1001", "1110"],
  ["1111", "1001", "1111", "1001", "1001"],
  ["111", "010", "010", "010", "010"],
  ["1111", "1001", "1001", "1001", "1111"],
  ["1001", "1101", "1011", "1001", "1001"],
];
const POINTER = "▸";

/** @param {Rgb} a @param {Rgb} b */
const distance = (a, b) => (a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2;

/** @param {Rgb} c */
const nearestBasic = (c) => BASIC.reduce((best, anchor) => (distance(anchor[0], c) < distance(best[0], c) ? anchor : best))[1];

const CUBE = [0, 95, 135, 175, 215, 255];
/** @param {number} v */
const cubeStep = (v) => CUBE.reduce((best, level, i) => (Math.abs(level - v) < Math.abs(CUBE[best] - v) ? i : best), 0);

/** @param {Rgb} c */
const isNearGrey = (c) => Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) < 40;

/** @param {Rgb} c */
export function nearest256(c) {
  const step = Math.min(23, Math.max(0, Math.round(((c.r + c.g + c.b) / 3 - 8) / 10)));
  const grey = { index: 232 + step, at: { r: 8 + 10 * step, g: 8 + 10 * step, b: 8 + 10 * step } };
  if (isNearGrey(c)) return grey.index;
  const [r, g, b] = [cubeStep(c.r), cubeStep(c.g), cubeStep(c.b)];
  const cube = { index: 16 + 36 * r + 6 * g + b, at: { r: CUBE[r], g: CUBE[g], b: CUBE[b] } };
  return distance(grey.at, c) < distance(cube.at, c) ? grey.index : cube.index;
}

/** @param {NodeJS.ProcessEnv} env @returns {ColorLevel} */
const termLevel = (env) => (/truecolor|24bit/i.test(env.COLORTERM ?? "") ? 3 : /256/.test(env.TERM ?? "") ? 2 : 1);

/** @param {Stream} stream @param {NodeJS.ProcessEnv} env @returns {ColorLevel} */
export function colorLevel(stream, env) {
  const forced = env.FORCE_COLOR;
  if (forced !== undefined && forced !== "") {
    if (forced === "0" || forced === "false") return 0;
    const asked = Number(forced);
    const floor = asked === 2 || asked === 3 ? asked : 1;
    return /** @type {ColorLevel} */ (Math.max(floor, termLevel(env)));
  }
  if (env.NO_COLOR) return 0;
  if (!stream.isTTY || env.TERM === "dumb") return 0;
  return termLevel(env);
}

const WIDE = /\p{Emoji_Presentation}|[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u;
const ZERO = /[\p{M}\u200b-\u200f\u2060\ufeff]/u;

/** @param {string} text */
export function defang(text) {
  return text.replace(/[\t\n\r]/g, " ").replace(/[\x00-\x1f\x7f-\x9f]/g, "\ufffd");
}

/** @param {string} text */
export function cells(text) {
  let n = 0;
  for (const ch of text.replace(ANSI, "")) n += ZERO.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1;
  return n;
}

/** @param {string} text @param {number} width */
const padEnd = (text, width) => text + " ".repeat(Math.max(0, width - cells(text)));

/** @param {string} text @param {number} width */
export function fit(text, width) {
  if (cells(text) <= width) return text;
  let out = "";
  for (const ch of text) {
    if (cells(out + ch) > width - 1) break;
    out += ch;
  }
  return `${out}…`;
}

const BREAK_TIERS = ["/", ",-", ".:?&="];

/** @param {string} word @param {number} width */
function chop(word, width) {
  /** @type {string[]} */
  const parts = [];
  let rest = word;
  while (cells(rest) > width) {
    let cut = 0;
    let used = 0;
    for (const ch of rest) {
      if (used + cells(ch) > width) break;
      used += cells(ch);
      cut += ch.length;
    }
    const soft = BREAK_TIERS.map((marks) => Math.max(...[...marks].map((mark) => rest.lastIndexOf(mark, cut - 1)))).find((i) => i >= cut / 2);
    const at = soft === undefined ? Math.max(cut, 1) : soft + 1;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at);
  }
  return [...parts, rest];
}

/** @param {string} text @param {number} width @returns {string[]} */
export function wrap(text, width) {
  const room = Math.max(width, 1);
  /** @type {string[]} */
  const lines = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const token of paragraph.match(/\S+|\s+/g) ?? []) {
      if (!token.trim()) {
        line += token;
        continue;
      }
      for (const piece of chop(token, room)) {
        if (line.trim() && cells(line + piece) > room) {
          lines.push(line.trimEnd());
          line = piece;
        } else line += piece;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

/**
 * One broken inside a word ends in "\\" and the next starts at column 0, since the shell would keep
 * any indent there as a space. Single quotes are never broken: a backslash keeps its newline inside them.
 * @param {string} command @param {number} width @param {number} [indent] @returns {string[]}
 */
export function shellWrap(command, width, indent = 0) {
  for (const col of [indent, Math.min(indent, 2), 0]) if (col + cells(command) <= width) return [`${" ".repeat(col)}${command}`];
  const room = Math.max(width - indent - 4, 1);
  /** @type {string[]} */
  const lines = [];
  let line = { col: indent, text: "" };
  const words = command.match(/(?:[^\s']+|'[^']*')+/g) ?? [];
  for (const { part, joined } of words.flatMap((word) => (word.includes("'") ? [word] : chop(word, room)).map((part, i, all) => ({ part, joined: i < all.length - 1 })))) {
    if (line.text && line.col + cells(`${line.text} ${part}`) > width - 2) {
      lines.push(`${" ".repeat(line.col)}${line.text} \\`);
      line = { col: indent + 2, text: part };
    } else line = { ...line, text: line.text ? `${line.text} ${part}` : part };
    if (joined) {
      lines.push(`${" ".repeat(line.col)}${line.text}\\`);
      line = { col: 0, text: "" };
    }
  }
  return [...lines, `${" ".repeat(line.col)}${line.text}`];
}

export class Term {
  /** @param {Stream} stream @param {NodeJS.ProcessEnv} [env] */
  constructor(stream, env = process.env) {
    this.stream = stream;
    this.level = colorLevel(stream, env);
    this.canRepaint = this.level > 0 && Boolean(stream.isTTY) && !env.CI && env.TERM !== "dumb";
    /** Output only a person reads: a script that pipes it, even with FORCE_COLOR, gets the plain form. */
    this.forPerson = this.level > 0 && Boolean(stream.isTTY);
    this.width = Math.min(WIDEST_LINE, (stream.isTTY && stream.columns ? stream.columns : PLAIN_COLUMNS) - 1);
    this.ruleWidth = Math.max(1, Math.min(WIDEST_RULE, this.width - INDENT.length));
  }

  /** @param {Rgb} c @param {string} text */
  ink(c, text) {
    if (!this.level || !text) return text;
    const open = this.level === 3 ? `${ESC}38;2;${c.r};${c.g};${c.b}m` : this.level === 2 ? `${ESC}38;5;${nearest256(c)}m` : `${ESC}${nearestBasic(c)}m`;
    return `${open}${text}${RESET}`;
  }

  /** @param {string} text */
  dim(text) {
    return this.level && text ? `${ESC}2m${text}${RESET}` : text;
  }

  /** @param {string} text */
  bold(text) {
    return this.level && text ? `${ESC}1m${text}${RESET}` : text;
  }

  /** @param {string} text @param {Rgb[]} [stops] */
  gradient(text, stops = PEARL) {
    if (!this.level) return text;
    const glyphs = [...text];
    if (this.level === 1) return this.ink(stops[0], text);
    const last = Math.max(glyphs.length - 1, 1);
    return glyphs.map((g, i) => (g === " " ? g : this.ink(alongRamp(i / last, stops), g))).join("");
  }

  /** @param {string} text */
  write(text) {
    this.stream.write(text);
  }

  /** @param {string[]} lines */
  print(lines) {
    if (lines.length) this.stream.write(`${lines.join("\n")}\n`);
  }

  /** The B A T O N letters in half blocks, each column a step along the pearl ramp, as Orbit's help draws ORBIT. */
  blockWordmark() {
    const pixels = LETTERS[0].map((_, row) => LETTERS.map((letter) => letter[row]).join("0"));
    const width = pixels[0].length;
    /** @type {string[]} */
    const lines = [];
    for (let band = 0; band < pixels.length; band += 2) {
      let line = "";
      for (let col = 0; col < width; col += 1) {
        const top = pixels[band][col] === "1";
        const bottom = pixels[band + 1]?.[col] === "1";
        const glyph = top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
        line += glyph === " " ? "  " : this.ink(this.level === 1 ? PEARL[0] : alongRamp(col / (width - 1)), glyph.repeat(2));
      }
      lines.push(line.trimEnd());
    }
    return lines;
  }

  get blockWordmarkWidth() {
    return (LETTERS.reduce((n, letter) => n + letter[0].length, 0) + LETTERS.length - 1) * 2;
  }

  rule() {
    return `${INDENT}${this.gradient("═".repeat(this.ruleWidth))}`;
  }

  /** @param {string} command @param {string} version */
  heading(command, version) {
    const said = `${POINTER} ${command}`;
    const lead = `${ORB}  B A T O N   `;
    if (cells(lead) + cells(said) > this.ruleWidth) return ["", `${INDENT}${this.gradient(fit(`${ORB} BATON ${said}`, this.ruleWidth))}`, this.rule(), ""];
    const title = `${this.gradient(ORB)}  ${this.bold(this.gradient("B A T O N"))}   ${this.ink(GLOW, said)}`;
    const gap = this.ruleWidth - cells(lead) - cells(said) - cells(version);
    return ["", gap > 1 ? `${INDENT}${title}${" ".repeat(gap)}${this.dim(version)}` : `${INDENT}${title}`, this.rule(), ""];
  }

  /** @param {string} line @param {string[]} [hints] @param {string[]} [todo] */
  closing(line, hints = [], todo = []) {
    const room = this.width - INDENT.length - 2;
    const [first, ...rest] = wrap(line, room);
    return [
      "",
      this.rule(),
      `${INDENT}${this.gradient(ORB)} ${first}`,
      ...rest.map((l) => `${INDENT}  ${l}`),
      ...hints.flatMap((h) => wrap(h, room).map((l) => `${INDENT}  ${this.dim(l)}`)),
      ...todo.flatMap((h) => wrap(h, room - 2).map((l, i) => `${INDENT}  ${i ? "  " : `${this.ink(ACCENT, "↳")} `}${l}`)),
      "",
    ];
  }

  /** @param {string} text @param {(s: string) => string} [paint] */
  say(text, paint = (s) => s) {
    return wrap(text, this.width - INDENT.length).map((l) => `${INDENT}${paint(l)}`);
  }

  /** @param {string} message */
  alarm(message) {
    const [first, ...rest] = wrap(message, this.width - INDENT.length - 2);
    return [`${INDENT}${this.ink(DANGER, "✘")} ${first}`, ...rest.map((l) => `${INDENT}  ${l}`)];
  }

  /** @param {[string, string][]} rows @param {{ left?: (s: string) => string, right?: (s: string) => string }} [paint] @param {[string, string][]} [alignWith] */
  pairs(rows, { left = (s) => s, right = (s) => s } = {}, alignWith = rows) {
    const room = this.width - INDENT.length;
    const widest = Math.max(0, ...alignWith.map(([l]) => cells(l)));
    const leftWidth = room - widest - GAP >= ROOMY_RIGHT ? widest : Math.min(widest, Math.floor(room * 0.45));
    const rightWidth = room - leftWidth - GAP;
    const stacked = rightWidth < NARROWEST_RIGHT;
    /** @type {string[]} */
    const lines = [];
    for (const [l, r] of rows) {
      if (stacked) {
        lines.push(...wrap(l, room).map((s) => `${INDENT}${left(s)}`));
        if (r) lines.push(...wrap(r, room - 2).map((s) => `${INDENT}  ${right(s)}`));
        continue;
      }
      const under = `${INDENT}${" ".repeat(leftWidth + GAP)}`;
      const text = r ? wrap(r, rightWidth) : [];
      if (cells(l) <= leftWidth) {
        const [first = "", ...rest] = text;
        lines.push(`${INDENT}${first ? `${left(padEnd(l, leftWidth))}${" ".repeat(GAP)}${right(first)}` : left(l)}`);
        lines.push(...rest.map((s) => `${under}${right(s)}`));
      } else {
        lines.push(...wrap(l, room).map((s) => `${INDENT}${left(s)}`));
        lines.push(...text.map((s) => `${under}${right(s)}`));
      }
    }
    return lines;
  }
}

/** @param {Rgb} from @param {Rgb} to @param {number} ratio @returns {Rgb} */
const blend = (from, to, ratio) => ({
  r: Math.round(from.r + (to.r - from.r) * ratio),
  g: Math.round(from.g + (to.g - from.g) * ratio),
  b: Math.round(from.b + (to.b - from.b) * ratio),
});

/** @param {number} ratio @param {Rgb[]} [stops] */
function alongRamp(ratio, stops = PEARL) {
  const reach = Math.min(Math.max(ratio, 0), 1) * (stops.length - 1);
  const first = Math.min(Math.floor(reach), stops.length - 2);
  return blend(stops[first], stops[first + 1], reach - first);
}

/** @typedef {"running" | "passed" | "failed" | "skipped"} ChannelState */
/** @typedef {{ key: string, label: string }} ChannelSeed */
/** @typedef {ChannelSeed & { state: ChannelState, detail: string, fix: string, command: string }} Channel */

const SPINNER = [..."⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"];
const SPINNER_MS = 80;
const ARROW = "↳";

export class Board {
  /** @param {Term} term @param {ChannelSeed[]} seeds @param {{ oneLine?: boolean }} [opts] a one-line board cuts each detail with … instead of wrapping it */
  constructor(term, seeds, { oneLine = false } = {}) {
    this.term = term;
    this.oneLine = oneLine;
    /** @type {Channel[]} */
    this.channels = seeds.map((s) => ({ ...s, state: "running", detail: "", fix: "", command: "" }));
    this.frame = 0;
    this.painted = 0;
    this.outgrown = false;
    /** @type {ReturnType<typeof setInterval> | null} */
    this.ticker = null;
    this.restore = () => this.term.write(`${ESC}?25h`);
    this.interrupted = () => {
      this.release();
      process.kill(process.pid, "SIGINT");
    };
    /** @type {typeof process.stderr.write | null} */
    this.stderrWrite = null;
  }

  /** Warnings written to stderr mid-run (a Chrome restart, cookies it will drop) land above the board instead of under its next repaint. */
  holdStderr() {
    if (!process.stderr.isTTY || this.term.stream === process.stderr) return;
    const write = process.stderr.write;
    this.stderrWrite = write;
    process.stderr.write = /** @type {typeof process.stderr.write} */ ((/** @type {any[]} */ ...args) => {
      if (this.painted && !this.outgrown) this.term.write(`${ESC}${this.painted}A\r${ESC}0J`);
      this.painted = 0;
      const written = write.apply(process.stderr, /** @type {any} */ (args));
      this.outgrown = false;
      this.repaint();
      return written;
    });
  }

  release() {
    if (this.stderrWrite) process.stderr.write = this.stderrWrite;
    this.stderrWrite = null;
    process.off("exit", this.restore);
    process.off("SIGINT", this.interrupted);
    this.restore();
  }

  open() {
    if (!this.term.canRepaint) return this;
    this.term.write(`${ESC}?25l`);
    process.once("exit", this.restore);
    process.once("SIGINT", this.interrupted);
    this.holdStderr();
    this.repaint();
    this.ticker = setInterval(() => {
      this.frame += 1;
      if (this.channels.some((c) => c.state === "running")) this.repaint();
    }, SPINNER_MS);
    this.ticker.unref();
    return this;
  }

  /** @param {string} key @param {string} [detail] */
  begin(key, detail = "") {
    return this.set(key, { state: "running", detail, fix: "", command: "" });
  }

  /** @param {string} key @param {string} detail */
  pass(key, detail) {
    return this.set(key, { state: "passed", detail, fix: "", command: "" });
  }

  /** @param {string} key @param {string} detail @param {string} [fix] @param {string} [command] */
  fail(key, detail, fix = "", command = "") {
    return this.set(key, { state: "failed", detail, fix, command });
  }

  /** @param {string} key @param {string} detail @param {string} [fix] @param {string} [command] */
  skip(key, detail, fix = "", command = "") {
    return this.set(key, { state: "skipped", detail, fix, command });
  }

  /** @param {string} key @param {Omit<Channel, "key" | "label">} next */
  set(key, next) {
    const channel = this.channels.find((c) => c.key === key);
    if (!channel) throw new Error(`no row named ${key}`);
    Object.assign(channel, next);
    if (this.ticker) this.repaint();
    return this;
  }

  close() {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    if (!this.term.canRepaint) {
      this.term.print(this.block());
      return;
    }
    this.repaint(true);
    this.release();
  }

  /** Rows still running when the work behind them threw. */
  abandon() {
    for (const c of this.channels) if (c.state === "running") Object.assign(c, { state: "skipped", detail: "not finished" });
    this.close();
  }

  /** @param {ChannelState} state */
  glyph(state) {
    const t = this.term;
    if (state === "passed") return t.ink(ADDED, "✔");
    if (state === "failed") return t.ink(DANGER, "✘");
    if (state === "skipped") return t.dim("–");
    return t.canRepaint ? t.ink(LIVE, SPINNER[this.frame % SPINNER.length]) : t.dim("·");
  }

  block() {
    const t = this.term;
    const total = this.channels.length;
    const counterWidth = total > 1 ? `[${total}/${total}]`.length + 2 : 0;
    const labelWidth = Math.max(...this.channels.map((c) => cells(c.label)));
    const lead = INDENT.length + counterWidth;
    const detailAt = lead + 3 + labelWidth + 2;
    const narrow = t.width - detailAt < NARROWEST_RIGHT;
    const fixAt = narrow ? INDENT.length + 2 : lead + 3;
    /** @type {string[]} */
    const lines = [];
    this.channels.forEach((c, i) => {
      const counter = total > 1 ? `${t.dim(`[${String(i + 1).padStart(String(total).length)}/${total}]`)}  ` : "";
      const label = fit(c.label, t.width - lead - 3);
      const paint = c.state === "failed" ? (/** @type {string} */ s) => t.ink(DANGER, s) : (/** @type {string} */ s) => t.dim(s);
      const head = `${INDENT}${counter}${this.glyph(c.state)}  ${c.state === "running" ? t.dim(label) : label}`;
      const room = narrow ? t.width - fixAt : t.width - detailAt;
      const detail = !c.detail ? [] : this.oneLine ? [fit(c.detail, room)] : wrap(c.detail, room);
      if (narrow || !detail.length) {
        lines.push(head);
        lines.push(...detail.map((d) => `${" ".repeat(fixAt)}${paint(d)}`));
      } else {
        lines.push(`${padEnd(head, detailAt)}${paint(detail[0])}`);
        lines.push(...detail.slice(1).map((d) => `${" ".repeat(detailAt)}${paint(d)}`));
      }
      if (c.fix) {
        const [first, ...rest] = wrap(c.fix, t.width - fixAt - 2);
        lines.push(`${" ".repeat(fixAt)}${t.dim(`${ARROW} ${first}`)}`, ...rest.map((l) => `${" ".repeat(fixAt + 2)}${t.dim(l)}`));
      }
      if (c.command) lines.push(...shellWrap(c.command, t.width, fixAt + 2).map((l) => l.replace(/^( *)(.*)$/, (_, lead, text) => `${lead}${t.ink(ACCENT, text)}`)));
    });
    return lines;
  }

  /** @param {boolean} [last] */
  repaint(last = false) {
    const lines = this.block();
    if (!last && (this.outgrown || lines.length > (this.term.stream.rows ?? 24) - 1)) {
      this.outgrown = true;
      return;
    }
    const rewind = this.painted ? `${ESC}${this.painted}A\r${ESC}0J` : "";
    this.term.write(`${rewind}${lines.join("\n")}\n`);
    this.painted = lines.length;
  }
}
