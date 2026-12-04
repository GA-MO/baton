<p align="center">
  <img src="claude/icon.png" width="88" alt="Baton">
</p>

<h1 align="center">
  <img src="docs/images/wordmark.svg" width="268" alt="Baton">
</h1>

<p align="center">
  Let your coding agent use the sites you are signed in to, in your own Chrome, without handing it your browser.<br>
  A command-line tool for macOS and Windows: its own Chrome profile, with only the sign-ins you choose.
</p>

<p align="center">
  <a href="https://github.com/GA-MO/baton/releases/latest"><img src="https://img.shields.io/github/v/release/GA-MO/baton?label=release&color=f0b45c" alt="release"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-bcc0ca" alt="macOS on Apple Silicon and Windows on x64">
  <img src="https://img.shields.io/badge/runtime-Node.js-feeae1" alt="Node.js">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-c0cef2" alt="MIT"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#use">Use</a> ·
  <a href="docs/cli.md">Commands</a> ·
  <a href="skill/SKILL.md">Agent API</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#numbers">Numbers</a> ·
  <a href="docs/design/design.md">Design notes</a>
</p>

<p align="center">
  <img src="docs/images/agent-page.jpg" width="230" alt="An agent downloads an invoice: the amber edge swells beside the button, and a tag names the step">
  <img src="docs/images/doctor.jpg" width="230" alt="baton doctor right after an install">
  <img src="docs/images/help.jpg" width="230" alt="baton help: the BATON wordmark and the first command groups">
</p>

## What it is

Your agent asks for a browser, Baton opens one. Claude Code, Codex, Grok Build (formerly Cursor) and Claude Desktop get their own Google Chrome profile with only the sign-ins you choose. No browser build of its own, no cloud, no telemetry.

Each task gets its own *task space*: background Chrome windows on a separate profile that never take focus from the app you are typing in. While the agent works, every page of a task space wears an amber light along its edge that swells on the side of the element the agent is working on and glides to the next one. While you drive, the edge is still and bright. A small bar on the page says who is driving, so you can tell at a glance which windows the agent is using. When a site wants a password or a one-time code, the agent hands the page to you and waits. You can take any space over, give it back or stop it from that bar, or with `baton space <id>`.

Under the hood the agent runs one JavaScript script per call (`baton run`), and task spaces, page labels and snapshot refs persist across calls. It drives the Google Chrome you already have and runs on macOS on Apple Silicon and on Windows 10 and 11 on x64.

## What you get

- **Your Chrome, a separate profile.** Google's own Chrome, started on `~/Library/Application Support/Baton/user-data` (`%LOCALAPPDATA%\Baton\user-data` on Windows). Your everyday profile stays untouched.
- **Sign-ins you choose.** Import cookies, history, bookmarks and IndexedDB for an allowlist of sites. On Windows, sign in once in the agent's window instead ([why](#windows)). Passwords, autofill and payment cards are never copied.
- **Never steals focus.** Agent pages open as background windows behind your apps. Only `baton space <id> show` brings them forward.
- **Hand-offs.** The agent asks for help (`requestHelp()`) on a password, a code or a captcha, macOS or Windows notifies you with the site and what it waits for, you do the step in the agent Chrome window, the agent carries on.
- **You see who drives.** An amber edge light and an *Agent driving* bar on every page of a task space, on any site, strict CSP included. The light is dark amber on light pages and bright amber on dark ones. The agent's screenshots and snapshots leave them out.
- **Take over, return, stop.** *Take over*, *Return to agent* and *Stop* on the bar, or `baton space <id> takeover`, `release` and `stop`.
- **Every agent.** A skill for Claude Code, Codex and Grok Build (formerly Cursor), an MCP server for Claude Desktop, and a plugin you upload to Cowork.
- **History search.** Agents can search the history and bookmarks you imported, such as "the board I had open yesterday".
- **Self-contained.** The install brings its own Node.js, so there is nothing else to install.
- **Signed installs and updates.** `install.sh`, `install.ps1` and `baton update` install a version only when its signature matches Baton's release key.
- **Self-check.** `baton doctor` checks Chrome, the command, PATH, each agent's link, the port and access to your Chrome profiles, and says how to fix each; `--fix` repairs what baton owns.

## Install

### macOS

Requirements: macOS on Apple Silicon and Google Chrome in `/Applications`. You do not need Node.js.

Run this in Terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/GA-MO/baton/main/install.sh | bash
```

Then give that terminal Full Disk Access ([why](#import-your-sign-ins-you-run-this-not-the-agent)), quit and reopen it, and run:

```bash
baton doctor                          # what this Mac has, and what is left for you to do
baton import --only github.com        # copy one site's sign-ins (you run this, not the agent)
```

Now ask your agent to "use Baton to …".

### Windows

Requirements: Windows 10 (version 1803 or later) or Windows 11 on an x64 PC, and Google Chrome. You do not need Node.js.

Run this in PowerShell:

```powershell
irm https://raw.githubusercontent.com/GA-MO/baton/main/install.ps1 | iex
```

Then open a new terminal, so it finds `baton` on your PATH, and run:

```powershell
baton doctor                          # what this PC has, and what is left for you to do
```

Now ask your agent to "use Baton to …".

Sign-ins work differently on Windows. Chrome 127 and later locks the cookies in your own Chrome to that Chrome (App-Bound Encryption), so no other profile can read them. Measured in CI on Chrome 158: a cookie set in a normal Chrome and copied to another profile could not be read there, with or without Chrome's keys from `Local State` copied too, and Chrome deleted it when it started. So `baton import` there copies history, bookmarks, icons and IndexedDB but not sign-ins, and leaves the agent's own sign-ins as they are. Sign in once in the agent's Chrome window instead, when the agent asks you to (`requestHelp()`); the agent's Chrome keeps that sign-in. The Claude Desktop extension (`Baton.mcpb`) and the Cowork plugin (`Baton.plugin`) are for macOS only.

### What the install does

[`install.sh`](install.sh) downloads `baton-cli.tar.gz` and its `.sig` from the latest release, then the official Node.js build that version pins (from nodejs.org), checked against both the SHA-256 baton pins and the one nodejs.org lists in `SHASUMS256.txt`. It installs baton only when the signature matches the release key written in `install.sh` itself (the same key as `updater.pub`) and names `baton-cli.tar.gz` at the version the archive holds; otherwise it says why and installs nothing. Everything goes into `~/.local/share/baton`: each version in `versions/<version>`, Node.js in `node/<version>`, and `current`, a link to the version in use. Then it ends with `baton doctor --fix`: each coding agent it finds (Claude Code, Codex, Grok Build (formerly Cursor)) gets `skills/baton` linked to `~/.local/share/baton/current/skill` in its folder: `~/.claude`, `~/.codex`, and for Grok Build `~/.cursor` and the CLI's `~/.grok` (or `$GROK_HOME` when you set it), `~/.local/bin/baton` runs `current/node` on `current/bin/baton.js`, `~/.local/bin` goes on your PATH in `~/.zprofile` if a new terminal would not find `baton`, and a Claude Desktop entry an older Baton wrote is pointed at this one. Its last lines are the checks, each with what to do when it fails. It never imports sign-ins; it only checks whether your Chrome profiles can be read. If a step fails, it stops, says which step and what to do next, and leaves nothing half installed. Run it again to update; once baton is current, it changes nothing.

On Windows, [`install.ps1`](install.ps1) takes the same steps with the same `baton-cli.tar.gz`, signature check and key, and the `win-x64` Node.js zip that version pins (`nodeRuntime.windowsSha256` in `package.json`). It installs into `~\.local\share\baton`, with `current` and each version's `node` as junctions, writes `~\.local\bin\baton.cmd` for PowerShell and cmd and `~\.local\bin\baton` for Git Bash (the shell Claude Code uses on Windows), and `baton doctor --fix` adds `~\.local\bin` to your user PATH. baton keeps its data in `%LOCALAPPDATA%\Baton`.

If you used the Baton app before, the install moves the agents' skill links, `~/.local/bin/baton` and Claude Desktop's `baton` entry from the app to this baton. It does not delete the app; quit it and move it to the Trash when you like.

### Updates

When you use `baton` and a day has passed since the last check, it checks GitHub in the background for a newer release (see [Privacy](#privacy)). When there is one, each `baton` command prints `baton: Baton <version> is available (this is <version>). Run baton update to install it.` on stderr, never on stdout, so the output agents read stays the same. `baton update` downloads the new `baton-cli.tar.gz`, installs it only if its signature matches the public key your copy shipped with, installs the Node.js it pins when that changed (checked the same way as at install), and switches `current` to it. A `baton` already running keeps the version it started with. If the download is not signed with Baton's key, is changed, or the check fails, it says why, installs nothing and leaves your version working. `baton update --auto-check off` turns the background check off; `baton update` still works. Running the install command again also updates.

To remove baton, delete `~/.local/share/baton`, `~/.local/bin/baton`, the `skills/baton` links in `~/.claude`, `~/.codex`, `~/.cursor` and `~/.grok` (or `$GROK_HOME`), and the `baton` entry in Claude Desktop's config if you added it. On Windows, also delete `~\.local\bin\baton.cmd` and `%LOCALAPPDATA%\Baton`, and take `~\.local\bin` out of your user PATH if nothing else is there.

### Install with your agent

Paste this prompt into Claude Code, Codex or Grok Build (formerly Cursor):

```text
Install Baton on this Mac by running this command once:
curl -fsSL https://raw.githubusercontent.com/GA-MO/baton/main/install.sh | bash
It succeeded only if its output has a line that starts "baton" and contains
"is installed". If not, stop and show me its output; do not try another way. If
your sandbox blocks it, ask me to approve running that same command outside the
sandbox. Do not run baton import and do not read my Chrome profile. When it
finishes, show me the baton doctor checks it printed last, and tell me what
they say is left for me. If it added ~/.local/bin to my PATH, tell me to
open a new terminal and restart you.
```

On Windows, the same prompt with this PC and this command:

```text
powershell -NoProfile -Command "irm https://raw.githubusercontent.com/GA-MO/baton/main/install.ps1 | iex"
```

### Claude Desktop, chat

Claude Desktop's chat has no shell, so it uses Baton through `baton mcp`, an MCP server with three tools: `run` (one script, the same API as `baton run`), `wait` and `help`. Scripts from Claude Desktop see only the Baton API, and every file they save stays in `~/Library/Application Support/Baton/files`. Install the baton command first, then choose one of these, not both:

- **From the command line (recommended).** Run `baton setup --agents claude-desktop`. This adds a `baton` server to `~/Library/Application Support/Claude/claude_desktop_config.json` that runs `~/.local/share/baton/current/node` on `current/bin/baton.js`, so it always runs the installed version, keeps everything else in that file, and backs the file up once to `claude_desktop_config.json.baton-backup`. Then quit Claude Desktop (⌘Q) and open it again.
- **As an extension.** Download [`Baton.mcpb`](https://github.com/GA-MO/baton/releases/latest/download/Baton.mcpb). In Claude Desktop, open Settings → Extensions, choose to install an extension, and pick `Baton.mcpb`. The extension holds no copy of baton: it starts the one in `~/.local/share/baton`, and says how to install it when there is none.

To check, ask Claude in a new chat to use Baton's help tool. `baton agents` shows Claude Desktop as installed, with "(extension)" for the extension.

### Cowork

Cowork's shell runs in a virtual machine, so it cannot use the skill. Download [`Baton.plugin`](https://github.com/GA-MO/baton/releases/latest/download/Baton.plugin) and upload it in Cowork → Customize. It holds the same `baton mcp` server launcher as the extension and the Baton guide as a skill. Whether Cowork starts a plugin's server on your Mac, where it can reach the agent Chrome, is not yet confirmed; see "Open questions" in [`docs/design/design.md`](docs/design/design.md).

The Desktop app's Code tab is Claude Code and uses the skill above.

## Import your sign-ins (you run this, not the agent)

On Windows, the import copies everything below but cookies; see [Windows](#windows). The agent browser starts with none of your sign-ins. To let an agent use a site you are signed in to, run the import in your own Terminal. Your agent can walk you through it: it lists your profiles and most visited sites, you pick, and it gives you the one command to run. Agent sandboxes cannot read your Chrome profile, and the import must not run while the agent browser is open.

On macOS, before you import, give the terminal you run it in Full Disk Access: System Settings → Privacy & Security → Full Disk Access, turn it on, then quit and reopen it. Google Chrome's profile folder is protected so that only apps you allow can read it, and `baton import`, `baton profiles` and `baton sites` all read it. Measured on macOS 27.0.1: Terminal with Full Disk Access read every file `baton import` reads, while Ghostty without it and a shell that Claude Desktop started got "Operation not permitted" for each one. `baton doctor`, run in that terminal, tells you whether it can read them. If one of these commands says macOS does not let an app read Chrome's profiles, that app is the one to turn on.

```bash
baton stop
baton profiles                                       # Chrome profile directories and their names
baton import --only trello.com,atlassian.com         # from the "Default" profile
baton import --from "Profile 1" --only github.com    # from another profile
baton import --all --except mybank.co.th,gmail.com  # every site except these
```

`--only` keeps exactly the listed domains and their subdomains. `--all` keeps every site you are signed into, which also lets a page that tricks the agent reach those accounts, so use `--except` for banking, email and anything else the agent should never touch. Repeat the import when a site signs the agent out.

What one import copies, for the sites the filter allows. Each item replaces the agent profile's own copy, so the agent's own history and site databases are replaced too. An item your profile does not have leaves the agent's copy unchanged.

| Item | Source in your profile | What is kept |
|---|---|---|
| Cookies | `Cookies` | Cookies whose host is an allowed domain or a subdomain of one. Values stay encrypted. A cookie the agent Chrome cannot decrypt is left out, and the import says how many (see below). |
| History | `History` | Visited URLs on allowed sites (http and https only), their visits, and searches made on those sites. |
| Bookmarks | `Bookmarks` | Bookmarks to allowed sites, and the folders that hold them. |
| Icons and top sites | `Favicons`, `Top Sites` | Entries for allowed pages. |
| IndexedDB | `IndexedDB/` | The databases of allowed origins. Many web apps keep their offline data here. |

The agent Chrome decrypts cookies with the same Keychain key as your Chrome. Chrome 158 and later encrypts cookies with a second key in any profile folder but its own, which by its name is hardening for profiles kept elsewhere, and deletes each cookie it cannot decrypt when it starts, together with the other cookies of that site. The agent Chrome turns that second key off on purpose (`--disable-features=KeychainKeyProviderUserDataDirProtection`), so it can read the cookies you import. Measured on Chrome 158.0.8127.107: without the flag, cookies imported from a profile in Chrome's own folder were all gone once the agent Chrome had opened; with it they stay. Cookies the agent Chrome wrote with the second key before this change are dropped the first time it starts with the flag: `baton run` says how many when that happens, and `baton doctor` fails its sign-ins check while any are left, so sign in again or import again. A cookie from a profile outside Chrome's own folder carries the second key, so the import leaves it out and prints how many it left out.

What is never imported: saved passwords (`Login Data`, `Login Data For Account`), autofill, addresses and payment cards (`Web Data`), Local Storage and Session Storage, downloads, extensions, and Chrome sync data. In a copied database, any table `baton` has no rule for is emptied, so a table that a later Chrome version adds cannot carry other sites' data. Deleted rows are also removed from the file's free space.

The import also writes a copy of the imported history and bookmarks to `BATON_HOME/imported/`. Agents search it with `history.search()` and `bookmarks.search()` in `baton run` scripts, for example to find "the board I had open yesterday". Your browsing history is personal data. An agent that can search it can also repeat it in a chat or send it to a site. With `--all`, that is the history of every site you visited, so prefer `--only`, and use `--except` for sites whose URLs you would not show the agent.


## Use

Ask your agent in plain words and name Baton, for example:

> Use Baton to open billing.example.com, download every November invoice as a PDF, and tell me the total.

> With Baton, open the pull requests on git.example.org/acme/web that were opened this week and summarize them by label.

> Use Baton to renew the staging domain at registrar.example.net. I'll enter the code when it asks.

The agent reads the skill, opens a task space and drives the page in the agent Chrome, whose windows stay behind your apps. Each of its pages shows the edge light and the *Agent driving* bar, and a tag beside the element the agent is working on, with a dashed outline round it, that names the step and its number in the timeline. Rest the pointer on the bar to press *Take over* (the agent stops before its next step, and a *When you return* tag points at that step's element) or *Stop*; *Return to agent* gives the page back. The bar sits at the bottom centre of the window whoever drives, and only its words and buttons change when control changes hands. While the element the agent acts on is under it, the bar fades aside until you point at it, and the agent's clicks pass through it to the page. When the agent's next step has no element on the page you see, the step shows on a card above the bar instead, and the card moves aside when your pointer or the field you are typing in comes under it. `baton overlay --cursor on` also shows a pointer that moves to each point the agent clicks. `baton status` lists the task spaces, `baton space <id> show` brings one in front, and `baton space <id> actions` lists what the agent did. When it reaches a sign-in code, the agent tells you in the chat, you enter the code in the agent Chrome window, and you hand the space back with `baton space <id> release` (or the agent carries on by itself once the page moves on).

Each agent call is one script. The skill teaches agents to write scripts like these:

```bash
baton run <<'EOF'
const task = await taskSpace("check the example page");
const page = task.page("p1");
await page.goto("https://example.com");
console.log(task.spaceId, await page.snapshot());
await task.finish({ keep: [] });
EOF
```

```js
const task = await taskSpace(7);                       // resume the space by id
const page = task.page("p1");
await page.click("loc=role:button[name='Renew']");
await task.requestHelp("Enter the code sent to your phone", { until: { url: /\/dashboard/ } });
const dl = page.waitForEvent("download", { timeout: 30_000 });
await page.click("text=Download receipt");
await (await dl).saveAs("/abs/path/receipt.pdf");
```

The agent API (snapshots, clicks, downloads, dialogs, devices, hand-offs, history search) is in [`skill/SKILL.md`](skill/SKILL.md). Every command, exit code, environment variable and file Baton keeps is in [`docs/cli.md`](docs/cli.md). The design and its measurements are in [`docs/design/`](docs/design/).


## Privacy

Agent browsers that reuse your signed-in sessions usually ship their own browser build, and that build can report usage to a vendor. `baton` keeps the useful part, an agent that is already signed in to the sites you allow, and removes the third party:

- The browser is Google's Chrome from `/Applications`, started on a separate profile (`~/Library/Application Support/Baton/user-data`). Chrome's usage-statistics reporting is turned off in that profile before each launch.
- Site data comes from your Chrome profile through an allowlist of domains you name. Data for every other domain is deleted before a file reaches the agent profile. Cookie values stay encrypted, and nothing reads the Keychain or saved passwords.
- To drive Chrome, baton talks only to Chrome's debugging port on 127.0.0.1.
- `install.sh` and `install.ps1` download `baton-cli.tar.gz` from GitHub's latest release, and the pinned Node.js build and its `SHASUMS256.txt` from `https://nodejs.org/dist/`.
- baton itself makes one kind of request, for updates. When you run a `baton` command and the last check is a day old, `baton` starts a background process that downloads `https://github.com/GA-MO/baton/releases/latest/download/latest.json`, a small file that names the newest version and where to download it, with the user agent `baton/<version>`, and keeps the result in `~/.local/share/baton/update-check.json`. `baton update` downloads the same `latest.json`, then `baton-cli.tar.gz` from the release it names, and, when that version pins another Node.js, that build and its `SHASUMS256.txt` from nodejs.org. None of these requests carries an account, ID, settings or task data; GitHub and nodejs.org see only what they see of any download, such as your IP address.
- `baton update --auto-check off` stops the background check; the setting is kept in `~/.local/share/baton/updates.json`, and with it off `baton` contacts GitHub only when you run `baton update`.
- baton sends no telemetry.
- Agent pages open as background windows that stay behind your apps, so the agent never takes focus from the app you are typing in; `baton space <id> show` brings Chrome forward when you need it. A Dock, Spotlight or Finder open of Chrome goes to your own Chrome, not the agent's. If the agent's Chrome comes forward by itself, the app you were in gets the front back; a click on an agent window, also in Mission Control, brings the agent's Chrome forward.

## Numbers

Sizes were measured on 2026-12-03 from a build of `scripts/build-cli.sh` at baton 0.2.0 and an install of it with `install.sh` into a scratch HOME. The memory and `baton run` rows were measured on 2026-12-02 on a Mac with an Apple M4 and 16 GB of memory, macOS 27.0.1 and Google Chrome 158.0.8127.107. 1 MB = 1024 × 1024 bytes.

| What | Size |
|---|---|
| `baton-cli.tar.gz`, the download | 3.2 MB |
| `~/.local/share/baton` after install | 121.9 MB |
| ↳ Node.js 22.23.2 (`node/22.23.2`, the binary and its license) | 107.8 MB |
| ↳ baton with its two dependencies (`playwright-core`, `ws`) | 14.0 MB |

| What | Result |
|---|---|
| The agent Chrome at rest, no pages open | 423 to 471 MB of memory once settled (RSS summed over its processes, 11 readings 10 s apart from about 50 s to 2.5 min after `baton start`; the two readings before that were 682 MB) |
| One `baton run` call, browser already running | 492 ms median, 443 to 541 ms over 7 calls (open a task space, `goto("about:blank")`, read `document.readyState`, finish the space) |
| What the overlay costs a `baton run` (2026-12-03, measured on the still frame the edge light replaced) | The overlay alone, step tag included: about 6 ms more per click, which is not significant (rank-sum p = 0.08). Twenty clicks on a page of 20 buttons took 4950 ms median without it and 5071 ms with it (20 runs each, ranges 4584 to 5383 and 4744 to 6122 ms); the script above 802 and 683 ms (28 runs each, ranges 575 to 1515 and 498 to 1289 ms). With the cursor on, the twenty clicks took 5377 ms (5066 to 6453), about 20 ms more per click for the pointer's glide and ring |

RSS counts memory shared between processes once in each process, so the memory row overstates what Chrome takes from the system, and it grows with every page an agent opens. The `baton run` time is Baton's own overhead per call: starting Node, connecting to Chrome, opening and closing a background window. A real page adds its own load time.

How they were measured:

- Sizes: `stat -f %z` on `baton-cli.tar.gz` packed from `build/baton` as publish-public packs it, and `du -sk ~/.local/share/baton ~/.local/share/baton/node ~/.local/share/baton/versions`.
- The agent Chrome: `BATON_HOME=<empty dir> BATON_PORT=<free port> baton start`, then `baton status --json` every 10 s, reading `browser.rssMB`, which sums the RSS of every process on that profile.
- `baton run`: seven runs of this script against the running browser, each timed from start to exit:

  ```js
  const task = await taskSpace("measure a run");
  const page = task.page("p1");
  await page.goto("about:blank");
  console.log(await page.evaluate(() => document.readyState));
  await task.finish({ keep: [] });
  ```
- The overlay: `test/e2e/overlay-bench.js` against one agent Chrome, in four rounds that each start with a different side: a checkout without the overlay (its listener stopped first), this one, and this one with `baton overlay --cursor on`. Each side runs the script above 7 times and the 20-click script 5 times per round, after one run that is not counted, and counts a run that exits non-zero or prints the wrong result as an error (there were none). The load average was 6.1 to 9.8 on 10 cores, with another agent's Chrome running, so the script above varied by a few hundred ms either way. These numbers are for an overlay that held still while the agent worked. A frame or an orb that moved all the time made each click about 15 ms slower in the same measurement (Playwright's wait for a stable element, 2 per click, took 25 to 30 ms instead of 18), because Playwright waits for animation frames before it clicks. The edge light now moves the whole time the agent drives, by choice: it swells toward each step's element and glides between them, drawing about 20 frames a second once settled, so expect that cost; it has not been measured again. The step tag moves to its element before each action starts and holds still during it.

## Develop

To work on baton from a checkout, with Node 22.23 or later, run `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install` (two dependencies, `playwright-core` and `ws`, no browser download) and call `node bin/baton.js` with a throwaway `BATON_HOME` and `BATON_PORT`, so it does not share your installed baton's browser. `baton update` refuses to run from a checkout; use git.

```bash
scripts/build-cli.sh   # → build/baton (the package baton-cli.tar.gz holds), build/Baton.mcpb, build/Baton.plugin
npm test               # every test
```

To release, set the version in `package.json` with `npm version <x> --no-git-tag-version` (it updates `package-lock.json` too). To move to another Node.js, set `nodeRuntime.version` in `package.json`, `nodeRuntime.sha256` to the SHA-256 that `https://nodejs.org/dist/v<version>/SHASUMS256.txt` lists for `node-v<version>-darwin-arm64.tar.gz`, and `nodeRuntime.windowsSha256` to the one it lists for `node-v<version>-win-x64.zip`. Build with `scripts/build-cli.sh` on the commit you tag, pack `build/baton` as `baton-cli.tar.gz` with `baton/` at the top of the archive, and sign it with the updater key whose public half is `updater.pub` (and `UPDATER_PUB` in `install.sh` and `$UpdaterPub` in `install.ps1`, which the tests keep equal): a minisign signature over the archive with `file:baton-cli.tar.gz` and `version:<version>` in its trusted comment, saved base64-encoded as `baton-cli.tar.gz.sig`. Write `latest.json` with the version and a `cli` object holding the signature and the archive's URL under `releases/download/v<version>/`. Then attach the five files. The same `baton-cli.tar.gz` and `latest.json` serve macOS and Windows, because the archive holds no Node.js: each system's installer and `baton update` fetch the Node.js build for that system.

```bash
gh release create v0.4.0 baton-cli.tar.gz baton-cli.tar.gz.sig latest.json build/Baton.mcpb build/Baton.plugin --title "Baton 0.4.0"
```

A release without `latest.json` leaves every installed baton on the version it has, and an archive signed with another key is refused by every installed baton.

## License

MIT. See [LICENSE](LICENSE). Node.js, which the install downloads from nodejs.org, is under its own license, kept in `~/.local/share/baton/node/<version>/LICENSE`.
