# Competitive study (2026-10-15)

Products studied from source (read-only clones) and docs: BrowserOS neo, Bromure Agentic Coding, vercel-labs/agent-browser (also run hands-on), Playwright MCP extension mode and playwright-cli, Tencent BrowserSkill (bsk). ego-lite, Claude in Chrome and chrome-devtools MCP were benchmarked earlier.

## Findings that shape Baton

- BrowserOS neo exposes almost the same agent interface as Baton (one JS script per call, `[ref=eN]` snapshot refs). Its import reads the Chrome Safe Storage key, decrypts every cookie and imports passwords, autofill and extensions. PostHog analytics are on by default, a free-text agent task summary leaves the machine, Sentry reports carry an install UUID, and the dashboard is session-replayed at 20%; the privacy page understates this.
- agent-browser: fast per command once warm (26–47 ms; 10-command httpbin flow in 5.57 s including a 4.9 s cold start). A stale ref after navigation reported success, a wrong `batch` selector reported success on every step, `tab new` in a headed session took macOS focus, and headless sends a `HeadlessChrome` user agent. It also uses `~/.agent-browser` as its home, which collides with Baton's default.
- Bromure isolates agents in VMs and gates credentials with time-limited approvals; heavy and Apple Silicon only.
- bsk and Playwright's extension mode act inside the user's real profile through an extension with debugger permission on all URLs.

## Adopted, in queue order

| Idea | Source | Where it lands |
|---|---|---|
| Mark page content as untrusted: delimit `snapshot()`/`innerText()` output and tell agents in the skill | bsk SKILL.md, agent-browser `--content-boundaries` | Safety quick wins |
| Report an "unknown effect" when an action times out, so agents never blindly retry a submit | bsk architecture `effect_state` | Safety quick wins |
| Refuse `javascript:`, `file:` and `data:` navigation | neo `guards/navigate_scheme.rs` | Safety quick wins |
| Skip device-bound Google cookies (`__Secure-1PSIDTS`, `__Secure-3PSIDTS`) on import, after confirming the failure happens in Baton | neo `chrome_cookie_importer.cc` | Safety quick wins (test first) |
| Live action timeline for running spaces only: metadata, never input values, Authorization/Cookie redacted, 0600, deleted when the space finishes | bsk operation audit, Bromure tracing | Main window phase |
| Help request that waits and resumes when the user presses Return to agent or a URL condition is met (opt-in per call) | neo `request_human_help`, bsk `request-help --target` | Main window phase |
| Move the default home away from `~/.agent-browser` | collision with agent-browser | Rename to `baton` |
| Delta snapshots for large tables | agent-browser `--delta` | Built: `snapshot({ delta: true })` (design.md, "Delta snapshots") |

## Not adopted

The user declined two ideas on 2026-10-15. Per-domain approval prompts: not wanted. Persistent audit logs and per-step screenshots: nobody would review them, so they would only accumulate; the timeline lives only while a space runs and one live preview replaces stored screenshots.


Decrypting cookies or importing passwords, autofill or extensions; telemetry of any kind; a Chromium fork; acting in the user's own tabs or profile through an extension; copying a whole profile; a password vault; headless Chrome for Testing by default; remote pairing or cloud AI features; VMs and man-in-the-middle credential proxies; self-promoting skill text.
