<p align="center">
  <img src="docs/baton.png" alt="Baton's window: a sidebar lists three agent task spaces, and the main view shows Claude clicking Download PDF on an invoice in a billing portal, with Running, Agent driving, Take over and Stop controls below the page" width="820">
</p>

<h1 align="center">Baton</h1>

<p align="center"><b>Let your coding agent use the sites you are signed in to, in your own Chrome, without handing it your browser.</b><br>
A macOS menu bar app and CLI that gives Claude Code, Codex, Cursor and Claude Desktop their own Google Chrome profile with only the sign-ins you choose. No browser build of its own, no cloud, no telemetry.<br>
<a href="https://github.com/GA-MO/baton/releases/latest/download/Baton.dmg">Download Baton.dmg</a> · <a href="#install">Install</a> · <a href="#use">Use</a> · <a href="#privacy">Privacy</a> · <a href="#numbers">Numbers</a> · <a href="docs/cli.md">Commands</a></p>

Your agent asks for a browser, Baton opens one. Each task gets its own *task space*: background Chrome windows on a separate profile that never take focus from the app you are typing in. Baton's window, shown above with demo data, lists the spaces and shows each page live with the agent's last click. When a site wants a password or a one-time code, the agent hands the page to you and waits. You can take any space over, give it back or stop it.

Under the hood the agent runs one JavaScript script per call (`baton run`), and task spaces, page labels and snapshot refs persist across calls. It drives the Google Chrome already in your `/Applications` and runs on macOS on Apple Silicon.

## What you get

| Feature | What it does |
|---|---|
| Your Chrome, a separate profile | Google's own Chrome, started on `~/Library/Application Support/Baton/user-data`. Your everyday profile stays untouched |
| Sign-ins you choose | Import cookies, history, bookmarks and IndexedDB for an allowlist of sites. Passwords, autofill and payment cards are never copied |
| Never steals focus | Agent pages open as background windows behind your apps. Only Show window brings them forward |
| A live view of every task | Baton's window lists the agents' task spaces, shows each page as the agent drives it, and keeps a log of every action. The menu bar shows how many task spaces are running |
| Hand-offs | The agent asks for help (`requestHelp()`) on a password, a code or a captcha. Baton notifies you, you do the step, the agent carries on |
| Take over, return, stop | Take a space from its agent, give it back or end it, from the window or with `baton space <id>` |
| Every agent | A skill for Claude Code, Codex and Cursor and an MCP server for Claude Desktop, set up from one window, plus a plugin you upload to Cowork |
| History search | Agents can search the history and bookmarks you imported, such as "the board I had open yesterday" |
| Self-contained | The app ships its own Node.js, so there is nothing else to install |

## Install

Requirements: macOS on Apple Silicon and Google Chrome in `/Applications`.

Run this in Terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/GA-MO/baton/main/install.sh | bash
```

[`install.sh`](install.sh) downloads the latest `Baton.dmg`, quits Baton if it is running, copies Baton to `/Applications`, clears its quarantine flag and opens it. Then it runs the app's own `baton setup --cli` for the coding agents it finds (Claude Code, Codex, Cursor), adds `~/.local/bin` to your PATH in `~/.zprofile` if a new terminal would not find `baton`, and ends with `baton agents` and `baton status`. It leaves Claude Desktop alone and never imports sign-ins or reads your Chrome profile. If a step fails, it stops and says which step and what to do next. Run it again to update; once Baton is current, it changes nothing.

Baton 0.2.0 and later update themselves. When a newer version is on GitHub, the menu bar popover and the tray icon's menu show "Baton <version> is available" with Update; Baton downloads it, checks its signature, installs it and reopens as the new version. Baton 0.1.0 has no updater, so if you have 0.1.0, run the command above once more. After that, updates come from the app.

When Baton has never imported your sign-ins, three steps are left for you in the onboarding window: choose the Chrome profile, choose the sites, and import. They decide which of your accounts an agent can reach, so Baton leaves them to you. The window's last step, Agents, checks Claude Desktop when it finds it. Keep it checked to connect Claude Desktop the recommended way, or uncheck it if you don't use Claude Desktop or will install its extension instead; [Claude Desktop, chat](#claude-desktop-chat) has both ways, and you use one.

### Install with your agent

Paste this prompt into Claude Code, Codex or Cursor:

```text
Install Baton on this Mac by running this command once:
curl -fsSL https://raw.githubusercontent.com/GA-MO/baton/main/install.sh | bash
It succeeded only if its output has a line that starts "Baton is installed".
If not, stop and show me its output; do not try another way. If
your sandbox blocks it, ask me to approve running that same command outside the
sandbox. Do not run baton import and do not read my Chrome profile. When it
finishes, show me the baton agents and baton status output it printed, and tell
me what it says is left for me in Baton's onboarding window and why. If it
added ~/.local/bin to my PATH, tell me to open a new terminal and restart you.
```

### Install by hand

1. Download [`Baton.dmg`](https://github.com/GA-MO/baton/releases/latest/download/Baton.dmg) from the latest release, open it and drag Baton to Applications.
2. Baton has no Developer ID signature and is not notarized, so macOS blocks a downloaded copy. Clear the quarantine flag once:

   ```bash
   xattr -dr com.apple.quarantine /Applications/Baton.app
   ```

3. Open Baton from Applications, not from the disk image: setup links your agents to the copy of Baton that is running, and the disk image's copy goes away when you eject it. Baton lives in the menu bar. The first time, its onboarding window opens and takes you through four steps:
   - **Chrome profile.** Choose the Chrome profile to copy sign-ins from.
   - **Sites.** Choose which sites the agent may use. Banking, email, password manager and payment sites start out excluded.
   - **Import.** Baton copies those sites' sign-ins into its own profile. If macOS keeps Chrome's data private, the window shows how to give Baton Full Disk Access.
   - **Agents.** Check the agents to set up, then choose Install.

The Agents step runs the app's own `baton setup --cli`. That links the app's `skill/` into the skills directory of every agent you check (Claude Code, Codex, Cursor) as `skills/baton`, and writes `~/.local/bin/baton`, a small script that runs the app's Node on the app's `bin/baton.js`. `baton agents` shows which agents have the skill. Running setup again changes nothing, and setup never replaces a file or link it did not create; it reports a conflict instead. To run it again later, open Baton's window and choose Agents → Set up agents….

The `baton` command lands in `~/.local/bin`, which a stock macOS shell does not search. If Terminal or your agent answers `command not found: baton`, add it to your PATH, then open a new terminal and restart your agent:

```bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zprofile
```

Without a Developer ID signature macOS refuses the app's own notifications, so Baton posts them through AppleScript and they appear under Script Editor.

### Claude Desktop, chat

Claude Desktop's chat has no shell, so it uses Baton through `baton mcp`, an MCP server with three tools: `run` (one script, the same API as `baton run`), `wait` and `help`. Scripts from Claude Desktop see only the Baton API, and every file they save stays in `~/Library/Application Support/Baton/files`. Choose one of these, not both:

- **From Baton (recommended).** Check Claude Desktop in the Agents step, or run `baton setup --agents claude-desktop`. This adds a `baton` server to `~/Library/Application Support/Claude/claude_desktop_config.json`, keeps everything else in that file, and backs the file up once to `claude_desktop_config.json.baton-backup`. Then quit Claude Desktop (⌘Q) and open it again.
- **As an extension.** Download [`Baton.mcpb`](https://github.com/GA-MO/baton/releases/latest/download/Baton.mcpb). In Claude Desktop, open Settings → Extensions, choose to install an extension, and pick `Baton.mcpb`. The extension only starts the server inside `/Applications/Baton.app`, so install Baton.app first.

To check, ask Claude in a new chat to use Baton's help tool. `baton agents` shows Claude Desktop as installed, with "(extension)" for the extension.

### Cowork

Cowork's shell runs in a virtual machine, so it cannot use the skill. Download [`Baton.plugin`](https://github.com/GA-MO/baton/releases/latest/download/Baton.plugin) and upload it in Cowork → Customize. It holds the same `baton mcp` server, started from `/Applications/Baton.app`, and the Baton guide as a skill. Whether Cowork starts a plugin's server on your Mac, where it can reach the agent Chrome, is not yet confirmed; see "Open questions" in [`docs/design/design.md`](docs/design/design.md).

The Desktop app's Code tab is Claude Code and uses the skill above.

### Import your sign-ins from Terminal (you run this, not the agent)

The onboarding window does the import for you. To repeat it, or to script it, run the import in your own Terminal. Agent sandboxes cannot read your Chrome profile, and the import must not run while the agent browser is open.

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
| Cookies | `Cookies` | Cookies whose host is an allowed domain or a subdomain of one. Values stay encrypted. |
| History | `History` | Visited URLs on allowed sites (http and https only), their visits, and searches made on those sites. |
| Bookmarks | `Bookmarks` | Bookmarks to allowed sites, and the folders that hold them. |
| Icons and top sites | `Favicons`, `Top Sites` | Entries for allowed pages. |
| IndexedDB | `IndexedDB/` | The databases of allowed origins. Many web apps keep their offline data here. |

What is never imported: saved passwords (`Login Data`, `Login Data For Account`), autofill, addresses and payment cards (`Web Data`), Local Storage and Session Storage, downloads, extensions, and Chrome sync data. In a copied database, any table `baton` has no rule for is emptied, so a table that a later Chrome version adds cannot carry other sites' data. Deleted rows are also removed from the file's free space.

The import also writes a copy of the imported history and bookmarks to `BATON_HOME/imported/`. Agents search it with `history.search()` and `bookmarks.search()` in `baton run` scripts, for example to find "the board I had open yesterday". Your browsing history is personal data. An agent that can search it can also repeat it in a chat or send it to a site. With `--all`, that is the history of every site you visited, so prefer `--only`, and use `--except` for sites whose URLs you would not show the agent.

## Use

Ask your agent in plain words and name Baton, for example:

> Use Baton to open billing.example.com, download every November invoice as a PDF, and tell me the total.

> With Baton, open the pull requests on git.example.org/acme/web that were opened this week and summarize them by label.

> Use Baton to renew the staging domain at registrar.example.net. I'll enter the code when it asks.

The agent reads the skill, opens a task space and drives the page. You watch it in Baton's window. When it reaches a sign-in code, it asks for help, Baton notifies you, and the agent continues once you have entered the code.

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
- The tool makes no network calls of its own. It talks only to Chrome's debugging port on 127.0.0.1.
- The app makes one network request of its own, the update check. When it opens and once a day, it downloads `https://github.com/GA-MO/baton/releases/latest/download/latest.json`, a small file that names the newest version and where to download it. The request is a plain HTTPS GET with the user agent `tauri-plugin-updater/<version>`; it carries no account, ID, settings or task data, and GitHub sees only what it sees of any download, such as your IP address. When there is a newer version and you choose Update, Baton downloads `Baton.app.tar.gz` from the same release and installs it only if its signature matches the public key built into the app.
- To turn the check off, open Settings and set Check for updates automatically to Off. Baton then contacts GitHub only when you choose Check now or Update. The setting is kept in `~/Library/Application Support/com.sbpdigital.baton/updates.json`.
- The app sends no telemetry. Its pages allow only their own files (`default-src 'self'`); the update check is made by the app itself, not by its pages.
- Agent pages open as background windows that stay behind your apps, so the agent never takes focus from the app you are typing in; you watch them in Baton, and Show window brings Chrome forward when you need it. A Dock, Spotlight or Finder open of Chrome goes to your own Chrome, not the agent's. If the agent's Chrome comes forward by itself, the app you were in gets the front back; a click on an agent window, also in Mission Control, brings the agent's Chrome forward.

## Numbers

All numbers were measured on 2026-12-02 on a Mac with an Apple M4 and 16 GB of memory, macOS 27.0.1 and Google Chrome 158.0.8127.107, from a build of `app/scripts/make-dmg.sh` with the same app sources as v0.1.0. 1 MB = 1024 × 1024 bytes, 1 kB = 1024 bytes.

| What | Size |
|---|---|
| `Baton.dmg`, the download | 40.9 MB |
| `Baton.app` on disk after install | 127.2 MB |
| ↳ Node.js 22.23.2, bundled | 107.7 MB |
| ↳ the `baton` CLI with its two dependencies (`playwright-core`, `ws`) | 14.0 MB |
| ↳ the app shell (Tauri) | 4.5 MB |
| `Baton.mcpb`, the Claude Desktop extension | 129 kB |
| `Baton.plugin`, the Cowork plugin | 12.4 kB |

| What | Result |
|---|---|
| Baton.app at rest in the menu bar, no window open | 165 to 195 MB of memory (RSS of the app and its three WebKit processes, three readings 10 s apart, starting 84 s after launch) |
| The agent Chrome at rest, no pages open | 423 to 471 MB of memory once settled (RSS summed over its processes, 11 readings 10 s apart from about 50 s to 2.5 min after `baton start`; the two readings before that were 682 MB) |
| One `baton run` call, browser already running | 492 ms median, 443 to 541 ms over 7 calls (open a task space, `goto("about:blank")`, read `document.readyState`, finish the space) |

RSS counts memory shared between processes once in each process, so both memory rows overstate what the apps take from the system. The agent Chrome's memory grows with every page an agent opens. The `baton run` time is Baton's own overhead per call: starting Node, connecting to Chrome, opening and closing a background window. A real page adds its own load time.

How they were measured:

- Sizes: `stat -f %z app/build/Baton.dmg app/build/Baton.mcpb app/build/Baton.plugin`, and `du -sk app/build/Baton.app app/build/Baton.app/Contents/Resources/node app/build/Baton.app/Contents/Resources/baton app/build/Baton.app/Contents/MacOS/baton`.
- Baton.app at rest: launched with an empty `BATON_HOME`, its onboarding window closed, then three readings of `ps -axo pid=,etime=,rss=,comm=` summing the app's process and the `com.apple.WebKit` processes that started with it.
- The agent Chrome: `BATON_HOME=<empty dir> BATON_PORT=<free port> baton start`, then `baton status --json` every 10 s, reading `browser.rssMB`, which sums the RSS of every process on that profile.
- `baton run`: seven runs of this script against the running browser, each timed from start to exit:

  ```js
  const task = await taskSpace("measure a run");
  const page = task.page("p1");
  await page.goto("about:blank");
  console.log(await page.evaluate(() => document.readyState));
  await task.finish({ keep: [] });
  ```

## Develop

Build the app with Rust (`~/.cargo/bin/cargo`), Xcode command line tools and Node 22:

```bash
app/scripts/build-app.sh   # → app/build/Baton.app (downloads and SHA-256-checks Node.js once)
app/scripts/make-dmg.sh    # → app/build/Baton.dmg, drag-to-Applications, plus Baton.mcpb and Baton.plugin
app/scripts/make-claude-packages.sh   # → only app/build/Baton.mcpb and app/build/Baton.plugin
```

`build-app.sh` signs with a local certificate so that macOS keeps Baton's Full Disk Access across rebuilds. Create it once with `app/scripts/make-signing-cert.sh`. [docs/signing.md](docs/signing.md) explains why and how to sign with another identity.

Baton (`app/`) is a thin shell over `baton`: it runs its own copy of `baton` with `--json` and shows the result. The UI is dark only. Its fonts, Geist and IBM Plex Sans Thai, ship inside the app under the SIL Open Font License; the licenses are in `Baton.app/Contents/Resources/licenses/`. Colors, type, spacing and motion are tokens in `app/ui/tokens.css`. The JSON the app reads is in [docs/design/app-contract.md](docs/design/app-contract.md).

To work on the UI without a real Chrome profile, run the app against `app/dev/fake-baton.js`, which prints the same JSON shapes:

```bash
BATON_CLI=$PWD/app/dev/fake-baton.js app/build/Baton.app/Contents/MacOS/baton
```

Add `BATON_DEV_OPEN_WINDOW=space=7` (or `section=sites`, `agents`, `settings`) to open the main window at launch. The flags the fake reads are listed at the top of `fake-baton.js`. `app/dev/readme-hero.sh` takes the picture at the top of this page the same way, from the made-up spaces in `app/dev/readme-hero.json`.

To work on the CLI from a checkout, with Node 22.23 or later, run `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install` (two dependencies, `playwright-core` and `ws`, no browser download) and call `node bin/baton.js` with a throwaway `BATON_HOME` and `BATON_PORT`, so it does not share the installed app's browser.

Tests:

```bash
npm test                     # baton
npm --prefix app test        # Baton's view logic
node app/dev/mutate.js       # injects defects into Baton's view logic and checks that the tests catch each one
```

To release, build with `app/scripts/make-dmg.sh` on the commit you tag, then make the update that installed apps download. Pack `app/build/Baton.app` as `Baton.app.tar.gz` with `Baton.app/` at the top of the archive. Sign it with the updater key whose public half is `plugins.updater.pubkey` in `app/src-tauri/tauri.conf.json`: a minisign signature over the archive, as `tauri signer sign` writes it, with `version:<version>` in its trusted comment, saved base64-encoded as `Baton.app.tar.gz.sig`. Write `latest.json` with the version, the signature and the archive's URL under `releases/download/v<version>/`, for the platform `darwin-aarch64`. Then attach all six files:

```bash
gh release create v0.2.0 app/build/Baton.dmg app/build/Baton.mcpb app/build/Baton.plugin Baton.app.tar.gz Baton.app.tar.gz.sig latest.json --title "Baton 0.2.0"
```

A release without `latest.json` leaves every installed Baton on the version it has, and an archive signed with another key is refused by every installed Baton.

Before a release, set the same version in `package.json` (the CLI and the Claude packages), `VERSION` in `app/scripts/build-app.sh` (the app bundle), `app/package.json`, `app/src-tauri/tauri.conf.json` and `app/src-tauri/Cargo.toml`. `npm version <x> --no-git-tag-version` updates `package.json` and `package-lock.json` together, and the next build updates `app/src-tauri/Cargo.lock`.

## License

MIT. See [LICENSE](LICENSE). The fonts inside the app are under the SIL Open Font License and Node.js under its own license; both are in `Baton.app/Contents/Resources/licenses/`.
