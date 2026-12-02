// @ts-check
// What a page's own CDP session tells baton about it, kept for the agent: the console log and the
// network log (reducers over CDP events), header redaction, device and throttling emulation as CDP
// commands, and the in-page reads behind layout() and metrics(). Everything here is pure or runs in the
// page; runtime.js wires it to a Page.

/** @typedef {"debug" | "info" | "warning" | "error"} Level */
/**
 * `at` is ms since the epoch. `before` marks an entry Chrome replayed when this run bound the page,
 * logged by the page before then. `kind` "browser" is Chrome's own message (a failed load, a violation).
 * @typedef {{ seq: number, at: number, level: Level, kind: "console" | "exception" | "browser", text: string, url: string | null, line: number | null, before: boolean }} ConsoleEntry
 */
/**
 * One request. `start` is ms since the epoch, `ms` the time to the last byte or the failure, `size`
 * the bytes on the wire, `ttfb` ms from the request's start to its response headers.
 * @typedef {{ id: number, requestId: string, method: string, url: string, type: string, start: number, t0: number,
 *   status: number | null, statusText: string, mimeType: string, size: number | null, ms: number | null, ttfb: number | null,
 *   failed: string | null, blocked: string | null, fromCache: boolean, fromServiceWorker: boolean,
 *   requestHeaders: Record<string, string>, responseHeaders: Record<string, string> | null, done: boolean }} NetworkEntry
 */

/** Entries kept per page; the oldest go first, and the summary says how many. */
export const LOG_CAP = 1000;
const TEXT_CAP = 2000;
const URL_CAP = 300;

const LEVELS = /** @type {const} */ (["debug", "info", "warning", "error"]);
const rank = (/** @type {Level} */ l) => LEVELS.indexOf(l);

/** @param {string} s @param {number} cap */
const clip = (s, cap) => (s.length > cap ? `${s.slice(0, cap - 1)}…` : s);

/** @param {string} type Runtime.consoleAPICalled's type @returns {Level} */
function consoleLevel(type) {
  if (type === "error" || type === "assert") return "error";
  if (type === "warning") return "warning";
  if (type === "debug") return "debug";
  return "info";
}

/** Chrome's own Log levels. @param {string} level @returns {Level} */
const logLevel = (level) => (level === "verbose" ? "debug" : /** @type {Level} */ (LEVELS.includes(/** @type {any} */ (level)) ? level : "info"));

/** A console argument as DevTools would print it, briefly. @param {any} a */
function argText(a) {
  if (a.type === "string") return String(a.value);
  if ("unserializableValue" in a) return String(a.unserializableValue);
  if ("value" in a && a.type !== "object") return String(a.value);
  if (a.subtype === "null") return "null";
  const p = a.preview;
  if (p?.properties) {
    const inner = p.properties.map((/** @type {any} */ x) => (p.subtype === "array" ? x.value : `${x.name}: ${x.type === "string" ? JSON.stringify(x.value) : x.value}`)).join(", ");
    const more = p.overflow ? ", …" : "";
    return p.subtype === "array" ? `[${inner}${more}]` : `{${inner}${more}}`;
  }
  return String(a.description ?? a.type);
}

/** @param {any} stack @returns {{ url: string | null, line: number | null }} */
function topFrame(stack) {
  const f = stack?.callFrames?.[0];
  return f ? { url: f.url || null, line: f.lineNumber + 1 } : { url: null, line: null };
}

/** The page's console messages, uncaught exceptions and Chrome's own log, from Runtime and Log events. */
export class ConsoleLog {
  /** @type {ConsoleEntry[]} */
  #entries = [];
  #seq = 0;
  dropped = 0;

  /** @param {number} boundAt ms since the epoch when this run bound the page */
  constructor(boundAt) {
    this.boundAt = boundAt;
  }

  /** @param {string} method @param {any} e */
  onEvent(method, e) {
    if (method === "Runtime.consoleAPICalled") {
      const text = (e.args ?? []).map(argText).join(" ");
      this.#add({ at: e.timestamp, level: consoleLevel(e.type), kind: "console", text, ...topFrame(e.stackTrace) });
    } else if (method === "Runtime.exceptionThrown") {
      const d = e.exceptionDetails ?? {};
      const what = String(d.exception?.description ?? d.exception?.value ?? "").split("\n")[0];
      const text = what ? `${d.text ?? "Uncaught"} ${what}` : String(d.text ?? "Uncaught exception");
      const frame = topFrame(d.stackTrace);
      this.#add({ at: e.timestamp, level: "error", kind: "exception", text, url: d.url || frame.url, line: d.url ? d.lineNumber + 1 : frame.line });
    } else if (method === "Log.entryAdded") {
      const x = e.entry;
      this.#add({ at: x.timestamp, level: logLevel(x.level), kind: "browser", text: x.text, url: x.url || null, line: x.lineNumber === undefined ? null : x.lineNumber + 1 });
    }
  }

  /** @param {Omit<ConsoleEntry, "seq" | "before">} entry */
  #add(entry) {
    this.#entries.push({ ...entry, text: clip(entry.text, TEXT_CAP), seq: ++this.#seq, before: entry.at < this.boundAt });
    if (this.#entries.length > LOG_CAP) {
      this.#entries.shift();
      this.dropped++;
    }
  }

  /**
   * The newest `limit` entries at `level` or above, logged at or after `since`; those from before this
   * run bound the page only with `before`.
   * @param {{ level?: Level, since?: number, limit?: number, before?: boolean }} [options]
   */
  list(options = {}) {
    const { level = "info", since = -Infinity, limit = 50, before = false } = options;
    // Chrome replays the Runtime messages, then the Log ones, so replayed entries arrive out of time order.
    const matched = this.#entries.filter((e) => rank(e.level) >= rank(level) && e.at >= since && (before || !e.before)).sort((a, b) => a.at - b.at);
    return { matched: matched.length, shown: matched.slice(-limit) };
  }
}

/** Requests from Network events. A redirect ends one entry and starts the next under the same requestId. */
export class NetworkLog {
  /** @type {Map<number, NetworkEntry>} */
  #byId = new Map();
  /** @type {Map<string, NetworkEntry>} */
  #byRequest = new Map();
  /** Raw headers can arrive before the event they belong to. @type {Map<string, { request?: Record<string, string>, response?: Record<string, string> }>} */
  #extra = new Map();
  #seq = 0;
  dropped = 0;

  /** @param {string} method @param {any} e */
  onEvent(method, e) {
    if (method === "Network.requestWillBeSent") {
      const prior = this.#byRequest.get(e.requestId);
      if (prior && e.redirectResponse) {
        this.#respond(prior, e.redirectResponse);
        prior.ms = Math.round((e.timestamp - prior.t0) * 1000);
        prior.done = true;
      }
      const extra = this.#extra.get(e.requestId);
      this.#extra.delete(e.requestId);
      /** @type {NetworkEntry} */
      const entry = {
        id: ++this.#seq,
        requestId: e.requestId,
        method: e.request.method,
        url: e.request.url,
        type: String(e.type ?? "other").toLowerCase(),
        start: Math.round(e.wallTime * 1000),
        t0: e.timestamp,
        status: null,
        statusText: "",
        mimeType: "",
        size: null,
        ms: null,
        ttfb: null,
        failed: null,
        blocked: null,
        fromCache: false,
        fromServiceWorker: false,
        requestHeaders: extra?.request ?? { ...e.request.headers },
        responseHeaders: extra?.response ?? null,
        done: false,
      };
      this.#byId.set(entry.id, entry);
      this.#byRequest.set(e.requestId, entry);
      if (this.#byId.size > LOG_CAP) {
        const [oldest] = this.#byId.values();
        this.#byId.delete(oldest.id);
        if (this.#byRequest.get(oldest.requestId) === oldest) this.#byRequest.delete(oldest.requestId);
        this.dropped++;
      }
      return;
    }
    const entry = this.#byRequest.get(e.requestId);
    if (method === "Network.requestWillBeSentExtraInfo" || method === "Network.responseReceivedExtraInfo") {
      const side = method === "Network.requestWillBeSentExtraInfo" ? "request" : "response";
      const headers = { ...e.headers };
      if (side === "request" && entry && !entry.done) entry.requestHeaders = headers;
      else if (side === "response" && entry?.responseHeaders) entry.responseHeaders = headers;
      else this.#extra.set(e.requestId, { ...this.#extra.get(e.requestId), [side]: headers });
      return;
    }
    if (!entry) return;
    if (method === "Network.responseReceived") {
      this.#respond(entry, e.response);
      const raw = this.#extra.get(e.requestId)?.response;
      if (raw) entry.responseHeaders = raw;
      this.#extra.delete(e.requestId);
    } else if (method === "Network.requestServedFromCache") entry.fromCache = true;
    else if (method === "Network.loadingFinished") {
      entry.size = e.encodedDataLength;
      entry.ms = Math.round((e.timestamp - entry.t0) * 1000);
      entry.done = true;
    } else if (method === "Network.loadingFailed") {
      entry.failed = e.canceled ? "canceled" : e.errorText;
      entry.blocked = e.blockedReason ?? e.corsErrorStatus?.corsError ?? null;
      entry.ms = Math.round((e.timestamp - entry.t0) * 1000);
      entry.done = true;
    }
  }

  /** @param {NetworkEntry} entry @param {any} r */
  #respond(entry, r) {
    entry.status = r.status;
    entry.statusText = r.statusText ?? "";
    entry.mimeType = r.mimeType ?? "";
    entry.fromCache ||= Boolean(r.fromDiskCache || r.fromPrefetchCache);
    entry.fromServiceWorker = Boolean(r.fromServiceWorker);
    entry.responseHeaders ??= { ...r.headers };
    if (r.timing) entry.ttfb = Math.round(r.timing.receiveHeadersEnd);
  }

  /** @param {number} id */
  get(id) {
    return this.#byId.get(id);
  }

  /**
   * The newest `limit` requests that match. `failed` keeps failed and blocked requests and HTTP errors
   * (status 400 and up); `type` is a resource type or a list of them; `url` a substring.
   * @param {{ type?: string | string[], failed?: boolean, url?: string, since?: number, limit?: number }} [options]
   */
  list(options = {}) {
    const { since = -Infinity, limit = 100, url } = options;
    const types = options.type === undefined ? undefined : new Set([options.type].flat().map((t) => t.toLowerCase()));
    const all = [...this.#byId.values()];
    const matched = all.filter(
      (e) => e.start >= since && (!types || types.has(e.type)) && (!url || e.url.includes(url)) && (!options.failed || isFailure(e)),
    );
    return { total: all.length, matched: matched.length, shown: matched.slice(-limit) };
  }
}

/** @param {NetworkEntry} e */
export const isFailure = (e) => e.failed !== null || (e.status ?? 0) >= 400;

/** Header names whose values never leave baton: credentials and anything that looks like one. */
const SECRET_HEADER = /^(cookie|set-cookie|authorization|proxy-authorization)$|token|secret|key|session/i;
export const REDACTED = "[redacted by baton]";

/** @param {Record<string, string> | null} headers @returns {{ headers: Record<string, string>, redacted: number }} */
export function redactHeaders(headers) {
  let redacted = 0;
  /** @type {Record<string, string>} */
  const out = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (SECRET_HEADER.test(name)) {
      out[name] = REDACTED;
      redacted++;
    } else out[name] = value;
  }
  return { headers: out, redacted };
}

/** @param {number | null} n */
export function bytes(n) {
  if (n === null) return "-";
  if (n < 1000) return `${n} B`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)} kB`;
  return `${(n / 1_000_000).toFixed(1)} MB`;
}

const clock = (/** @type {number} */ at) => new Date(at).toISOString().slice(11, 23);

/** @param {ConsoleEntry} e */
export function consoleLine(e) {
  const where = e.url ? ` ${clip(e.url, URL_CAP)}${e.line ? `:${e.line}` : ""}` : "";
  // A message's own line breaks are indented, so every message still starts a line with its time.
  return `${clock(e.at)} [${e.level}]${e.kind === "console" ? "" : ` (${e.kind})`}${e.before ? " (before this run)" : ""}${where} ${e.text.replaceAll("\n", "\n    ")}`;
}

/** @param {NetworkEntry} e */
export function networkLine(e) {
  const status = e.blocked ? "blocked" : e.failed ? "failed" : e.status === null ? "pending" : String(e.status);
  const flags = [e.fromCache && "cache", e.fromServiceWorker && "service-worker", e.blocked, e.failed].filter(Boolean).join(" ");
  const ms = e.ms === null ? "-" : `${e.ms} ms`;
  return `#${e.id} ${e.method} ${status} ${e.type} ${bytes(e.size)} ${ms} ${clip(e.url, URL_CAP)}${flags ? ` (${flags})` : ""}`;
}

/** @param {Record<string, string>} headers */
const headerLines = (headers) => Object.entries(headers).map(([k, v]) => `  ${k}: ${clip(v, TEXT_CAP)}`);

/**
 * The text of one request: line, headers with secrets redacted, and the body when asked for.
 * @param {NetworkEntry} e @param {{ text: string, truncated: boolean } | undefined} body
 */
export function requestText(e, body) {
  const req = redactHeaders(e.requestHeaders);
  const res = redactHeaders(e.responseHeaders);
  const lines = [
    `${e.method} ${e.url}`,
    `${networkLine(e)}${e.statusText ? ` ${e.statusText}` : ""}${e.mimeType ? ` ${e.mimeType}` : ""}${e.ttfb === null ? "" : ` ttfb ${e.ttfb} ms`}`,
    "request headers:",
    ...headerLines(req.headers),
    "response headers:",
    ...(e.responseHeaders ? headerLines(res.headers) : ["  (none yet)"]),
  ];
  if (body) lines.push(`body${body.truncated ? " (truncated)" : ""}:`, body.text);
  return { text: lines.join("\n"), redacted: req.redacted + res.redacted };
}

// ---------- emulation ----------

/** @typedef {{ width: number, height: number, deviceScaleFactor: number, mobile: boolean, touch: boolean, userAgent?: string }} Viewport */
/** @typedef {keyof typeof NETWORK} NetworkPreset */
/**
 * What a page is emulating. Each part is null when it is not.
 * @typedef {{ device: string | null, viewport: Viewport | null, network: NetworkPreset | null, cpu: number | null, colorScheme: "light" | "dark" | null, reducedMotion: "reduce" | "no-preference" | null }} Emulation
 */

const IOS_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPAD_UA = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const ANDROID_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";

/** @type {Record<string, Viewport>} */
export const DEVICES = {
  "iphone-15": { width: 393, height: 852, deviceScaleFactor: 3, mobile: true, touch: true, userAgent: IOS_UA },
  "iphone-16": { width: 393, height: 852, deviceScaleFactor: 3, mobile: true, touch: true, userAgent: IOS_UA },
  "iphone-se": { width: 375, height: 667, deviceScaleFactor: 2, mobile: true, touch: true, userAgent: IOS_UA },
  "pixel-8": { width: 412, height: 915, deviceScaleFactor: 2.625, mobile: true, touch: true, userAgent: ANDROID_UA },
  ipad: { width: 820, height: 1180, deviceScaleFactor: 2, mobile: true, touch: true, userAgent: IPAD_UA },
  laptop: { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false, touch: false },
  desktop: { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false, touch: false },
};

/** DevTools' presets: bytes per second and added latency in ms. */
export const NETWORK = {
  offline: { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
  "slow-3g": { offline: false, latency: 2000, downloadThroughput: 50_000, uploadThroughput: 50_000 },
  "fast-3g": { offline: false, latency: 563, downloadThroughput: 180_000, uploadThroughput: 84_375 },
  "4g": { offline: false, latency: 165, downloadThroughput: 1_012_500, uploadThroughput: 168_750 },
};

/** @type {Emulation} */
export const NO_EMULATION = { device: null, viewport: null, network: null, cpu: null, colorScheme: null, reducedMotion: null };

/**
 * @typedef {{ device?: string | null, width?: number, height?: number, deviceScaleFactor?: number, mobile?: boolean, touch?: boolean,
 *   network?: NetworkPreset | null, cpu?: number | null, colorScheme?: "light" | "dark" | null, reducedMotion?: "reduce" | "no-preference" | null }} EmulateOptions
 */

/**
 * The emulation after `options` is applied to `current`: a part not named stays as it was, and null
 * ends it. `device` picks a preset; `width` and `height` alone are a custom desktop size.
 * @param {Emulation} current @param {EmulateOptions} options @returns {Emulation}
 */
export function nextEmulation(current, options) {
  if (typeof options !== "object" || options === null) throw new Error('emulate() takes an object, e.g. { device: "iphone-15" }; resetEmulation() ends it');
  const known = new Set(["device", "width", "height", "deviceScaleFactor", "mobile", "touch", "network", "cpu", "colorScheme", "reducedMotion"]);
  const unknown = Object.keys(options).filter((k) => !known.has(k));
  if (unknown.length) throw new Error(`emulate() has no option ${unknown.join(", ")}; it takes ${[...known].join(", ")}`);
  const next = { ...current };
  if (options.device !== undefined) {
    if (options.device === null) Object.assign(next, { device: null, viewport: null });
    else {
      const preset = DEVICES[options.device];
      if (!preset) throw new Error(`emulate() knows no device "${options.device}"; devices: ${Object.keys(DEVICES).join(", ")}, or pass { width, height }`);
      Object.assign(next, { device: options.device, viewport: { ...preset } });
    }
  }
  const sizing = ["width", "height", "deviceScaleFactor", "mobile", "touch"].filter((k) => k in options);
  if (sizing.length) {
    const base = next.viewport ?? { width: 0, height: 0, deviceScaleFactor: 0, mobile: false, touch: false };
    const v = { ...base, ...Object.fromEntries(sizing.map((k) => [k, /** @type {any} */ (options)[k]])) };
    for (const k of /** @type {const} */ (["width", "height"]))
      if (!Number.isInteger(v[k]) || v[k] < 1 || v[k] > 10_000) throw new Error(`emulate() ${k} is a whole number of CSS pixels from 1 to 10000`);
    if (typeof v.deviceScaleFactor !== "number" || v.deviceScaleFactor < 0 || v.deviceScaleFactor > 10) throw new Error("emulate() deviceScaleFactor is a number from 0 (the display's own) to 10");
    next.viewport = { ...v, mobile: Boolean(v.mobile), touch: Boolean(v.touch) };
    if (!("device" in options)) next.device = null;
  }
  if (options.network !== undefined) {
    if (options.network !== null && !(options.network in NETWORK)) throw new Error(`emulate() network is one of ${Object.keys(NETWORK).join(", ")}, or null`);
    next.network = options.network;
  }
  if (options.cpu !== undefined) {
    if (options.cpu !== null && (typeof options.cpu !== "number" || options.cpu < 1 || options.cpu > 20)) throw new Error("emulate() cpu is a slowdown factor from 1 to 20, or null");
    next.cpu = options.cpu === 1 ? null : options.cpu;
  }
  if (options.colorScheme !== undefined) {
    if (options.colorScheme !== null && !["light", "dark"].includes(options.colorScheme)) throw new Error('emulate() colorScheme is "light", "dark" or null');
    next.colorScheme = options.colorScheme;
  }
  if (options.reducedMotion !== undefined) {
    if (options.reducedMotion !== null && !["reduce", "no-preference"].includes(options.reducedMotion)) throw new Error('emulate() reducedMotion is "reduce", "no-preference" or null');
    next.reducedMotion = options.reducedMotion;
  }
  return next;
}

/** What emulate() tells the agent: the state without the user agent string. @param {Emulation} e */
export function publicEmulation(e) {
  if (!e.viewport) return e;
  const { userAgent: _ua, ...viewport } = e.viewport;
  return { ...e, viewport };
}

/** @param {Emulation} e */
export const isEmulating = (e) => Object.values(e).some((v) => v !== null);

/**
 * Every CDP command that puts the page in state `e`, each part set or cleared, so applying a state
 * never depends on the one before it.
 * @param {Emulation} e @returns {[string, object][]}
 */
export function emulationCommands(e) {
  const v = e.viewport;
  const features = [
    ...(e.colorScheme ? [{ name: "prefers-color-scheme", value: e.colorScheme }] : []),
    ...(e.reducedMotion ? [{ name: "prefers-reduced-motion", value: e.reducedMotion }] : []),
  ];
  return [
    v
      ? ["Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: v.deviceScaleFactor, mobile: v.mobile, screenWidth: v.width, screenHeight: v.height }]
      : ["Emulation.clearDeviceMetricsOverride", {}],
    ["Emulation.setTouchEmulationEnabled", v?.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false }],
    ["Emulation.setUserAgentOverride", { userAgent: v?.userAgent ?? "" }],
    ["Network.emulateNetworkConditions", e.network ? NETWORK[e.network] : { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }],
    ["Emulation.setCPUThrottlingRate", { rate: e.cpu ?? 1 }],
    ["Emulation.setEmulatedMedia", { features }],
  ];
}

/** The timeline's target for an emulate call: metadata only. @param {Emulation} e */
export function describeEmulation(e) {
  if (!isEmulating(e)) return "reset";
  const v = e.viewport;
  return [
    v && `${e.device ?? "custom"} ${v.width}x${v.height}`,
    e.network,
    e.cpu && `cpu ${e.cpu}x`,
    e.colorScheme,
    e.reducedMotion && `motion ${e.reducedMotion}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

// ---------- in-page reads ----------

/**
 * Runs in the page. Horizontal overflow against the layout viewport (`clientWidth`, which stays the
 * device width when a mobile page is zoomed out to fit its content, unlike `innerWidth`), and the boxes
 * of the agent's elements. An element counts as overflowing when its right edge passes the viewport,
 * no ancestor clips or scrolls it, and its parent does not overflow too, so one wide container is one
 * entry. `path` is built from tag names and positions only, never from the page's ids or classes.
 * @param {{ limit: number }} arg
 */
export function readLayout({ limit }) {
  const root = document.documentElement;
  const vw = root.clientWidth;
  const sx = scrollX;
  /** @param {Element} el */
  const path = (el) => {
    const parts = [];
    for (let e = el; e && e !== root; e = /** @type {Element} */ (e.parentElement)) {
      const tag = e.tagName.toLowerCase();
      const same = e.parentElement ? [...e.parentElement.children].filter((c) => c.tagName === e.tagName) : [];
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(e) + 1})` : tag);
    }
    return parts.join(" > ");
  };
  /** @type {Map<Element, boolean>} */
  const clipped = new Map();
  /** @param {Element | null} el @returns {boolean} */
  const insideClip = (el) => {
    if (!el || el === document.body || el === root) return false;
    const known = clipped.get(el);
    if (known !== undefined) return known;
    const own = getComputedStyle(el).overflowX !== "visible";
    const v = own || insideClip(el.parentElement);
    clipped.set(el, v);
    return v;
  };
  /** @param {Element} el */
  const over = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.right + sx > vw + 0.5 && el.checkVisibility();
  };
  const overflowing = [];
  let count = 0;
  for (const el of document.body ? document.body.querySelectorAll("*") : []) {
    if (!over(el) || insideClip(el.parentElement)) continue;
    const parent = el.parentElement;
    if (parent && parent !== document.body && over(parent)) continue;
    count++;
    if (overflowing.length < limit) {
      const r = el.getBoundingClientRect();
      overflowing.push({ path: path(el), left: Math.round(r.left + sx), right: Math.round(r.right + sx), width: Math.round(r.width) });
    }
  }
  return {
    viewport: { width: vw, height: root.clientHeight },
    scrollWidth: Math.max(root.scrollWidth, document.body?.scrollWidth ?? 0),
    scrollsHorizontally: Math.max(root.scrollWidth, document.body?.scrollWidth ?? 0) > vw,
    overflowCount: count,
    overflowing,
  };
}

/** Runs in the page, for each element a selector matched. @param {Element[]} els */
export function readBoxes(els) {
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  return els.map((el) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left + scrollX),
      y: Math.round(r.top + scrollY),
      width: Math.round(r.width),
      height: Math.round(r.height),
      right: Math.round(r.right + scrollX),
      bottom: Math.round(r.bottom + scrollY),
      visible: el.checkVisibility(),
      inViewport: r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh && r.right <= vw,
    };
  });
}

/**
 * Runs in the page: web vitals from the performance timeline, no trace. LCP and CLS come from buffered
 * observers, which deliver their entries in a task of their own, hence the wait. CLS is the largest
 * session window (shifts under 1 s apart, at most 5 s long) of shifts without recent input.
 */
export function readVitals() {
  return new Promise((resolve) => {
    /** @type {any[]} */
    let lcp = [];
    /** @type {any[]} */
    let shifts = [];
    const observers = [
      ["largest-contentful-paint", (/** @type {any[]} */ l) => (lcp = lcp.concat(l))],
      ["layout-shift", (/** @type {any[]} */ l) => (shifts = shifts.concat(l))],
    ].map(([type, add]) => {
      try {
        const o = new PerformanceObserver((list) => /** @type {any} */ (add)(list.getEntries()));
        o.observe({ type: /** @type {string} */ (type), buffered: true });
        return o;
      } catch {
        return undefined;
      }
    });
    setTimeout(() => {
      observers.forEach((o) => o?.disconnect());
      let cls = 0;
      let win = 0;
      let first = 0;
      let last = 0;
      for (const s of shifts) {
        if (s.hadRecentInput) continue;
        if (win && s.startTime - last < 1000 && s.startTime - first < 5000) win += s.value;
        else ((win = s.value), (first = s.startTime));
        last = s.startTime;
        cls = Math.max(cls, win);
      }
      const nav = /** @type {PerformanceNavigationTiming | undefined} */ (performance.getEntriesByType("navigation")[0]);
      const fcp = performance.getEntriesByName("first-contentful-paint")[0];
      const ms = (/** @type {number | undefined} */ n) => (n === undefined || n <= 0 ? null : Math.round(n));
      resolve({
        ttfb: ms(nav?.responseStart),
        fcp: ms(fcp?.startTime),
        lcp: ms(lcp.at(-1)?.startTime),
        cls: Math.round(cls * 1000) / 1000,
        domContentLoaded: ms(nav?.domContentLoadedEventEnd),
        load: ms(nav?.loadEventEnd),
        elements: document.getElementsByTagName("*").length,
      });
    }, 50);
  });
}
