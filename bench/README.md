# bench

Baton against [agent-browser](https://github.com/vercel-labs/agent-browser) on the same pages, each tool written to its own guide. Run it before a release to see what got faster, slower or broken. It drives `node bin/baton.js` of a checkout, never the installed Baton or its Chrome on port 9333.

- `site.ts` serves the fixture pages on `FIXTURE_PORT` (default `TWIN_PORT`, then 4799) on `localhost`, and the cross-origin frame on the next port on `127.0.0.1`.
- `suite.ts` runs 61 scenarios, 5 times each (3 for real sites and slow ones), alternating which tool goes first. Each result holds the median time, calls, output tokens and the load average when the scenario started.
- `infra.ts` measures per-call overhead, 1, 3 and 6 form flows in parallel, Chrome memory idle and with 5 pages, cold start, and goto on three busy sites.
- `report.ts` prints the tables below from two labelled runs.

## Run

agent-browser 0.41.2 and the tokenizer install into this folder only (`node_modules/` is ignored; Baton itself gains no dependency). Bun runs the scripts.

```bash
cd bench && npm install
FIXTURE_PORT=4101 bun site.ts &            # the fixture server, until you stop it
./node_modules/.bin/agent-browser close --all
LABEL=after FIXTURE_PORT=4101 BATON_PORT=9444 bun suite.ts
LABEL=after FIXTURE_PORT=4101 BATON_PORT=9444 bun infra.ts
```

`ONLY=<regex>` runs the scenarios whose group or name matches, into `results/<label>-<regex>.json`. To compare two commits, run each label with `BATON_REPO=<checkout>` (its `node_modules` must resolve), then `bun report.ts before after`. Baton's scratch profile is `BATON_HOME` (default `.state/baton-home`); `infra.ts` stops its Chrome at the end. Stop the fixture server yourself.

`suite.ts` and `infra.ts` run `agent-browser close --all`, which closes every agent-browser session on the machine, so do not run them while you use agent-browser for something else.

Absolute times depend on the machine's load, so every result records the 1-minute load average; compare two labels only when they ran back to back.

## Results: 953baa2 against this branch (2026-11-09)

Apple Silicon Mac, Chrome 156, agent-browser 0.41.2. Other sessions kept the load average between 3 and 9 for the whole run, so the suite's absolute times are inflated for every column and differ between chunks that ran minutes apart. Each group ran before then after back to back. The numbers that decide are the alternating A/B runs below, where both checkouts take turns on the same Chrome in the same minute.

Alternating A/B (`baton run` wall, median, both checkouts on one scratch Chrome):

| call | 953baa2 | this branch | runs each, load |
|---|---|---|---|
| `run -e 1` | 310 ms | 210 ms | 15, 2.4 to 3.1 |
| goto + full snapshot, Thai page | 687 ms | 548 ms | 9, 7.4 to 8.9 |
| goto through a 302 → 302 chain | 784 ms | 624 ms | 9, 7.4 to 8.8 |
| goto + full snapshot, 5,000 rows | 1,519 ms | 1,517 ms | 7, about 6 |
| goto + full-page screenshot, 500 rows | 1,725 ms | 1,774 ms | 7, about 6.4 |

What changed, from the suite:

- A page whose only content is a cross-origin iframe: goto 5,036 ms, busy, to 192 ms, settled (0/5 to 5/5). vercel.com: 5,748 to 1,877 ms for open + snapshot; its goto settled in 852 ms against 5,002 ms busy.
- Click by ref on a covered or disabled button: 0/5 to 5/5, failing in 1.8 to 1.9 s per call (about 1.35 s on an idle machine) where it took 11 s and said nothing matched. `text=` on the covered button: 11.2 to 1.7 s.
- Hover menu, then a ref from before the hover: 0/5 to 5/5.
- 6 form flows in parallel: 17.9 to 7.0 s; 3 flows 10.0 to 3.4 s.
- Not changed: the Steps button (updates every 250 ms) still reads "step 1" right after the click (0/5 both), because a longer quiet window slows every other click; see docs/design/design.md. A click whose answer comes from a Web Worker no longer waits 5 s by accident (6,551 to 2,329 ms); the read still finds the answer because `innerText` waits for the text to appear.

`(gotoMs …)`, `(failMs …)` and `(clickMs …)` are the call's own time inside the script or the failing call's wall time; the other number is the whole scenario. Cells are pass count and median ms.

Suite: before at 953baa2, after at 92e44c7, 863e49d. Load average (1 min) 4.0 to 7.5 during before, 4.4 to 6.8 during after.

| scenario | agent-browser | Baton before | Baton after |
|---|---|---|---|
| async Quick: read right after click | 0/5 89 | 5/5 2,464 | 5/5 1,848 |
| async Quick: with the guide's explicit wait | 5/5 405 | 5/5 2,455 | 5/5 1,843 |
| async Slow: read right after click | 0/5 109 | 5/5 4,207 | 5/5 3,970 |
| async Slow: with the guide's explicit wait | 5/5 1,627 | 5/5 3,505 | 5/5 3,485 |
| async Fetch: read right after click | 0/5 137 | 5/5 2,586 | 5/5 2,827 |
| async Fetch: with the guide's explicit wait | 5/5 926 | 5/5 3,013 | 5/5 2,379 |
| async Steps: read right after click | 0/5 144 | 0/5 2,234 | 0/5 2,730 |
| async Steps: with the guide's explicit wait | 5/5 1,418 | 5/5 3,041 | 5/5 3,114 |
| async Very slow: read right after click | 0/3 83 | 3/3 7,912 | 3/3 8,189 |
| async Very slow: with the guide's explicit wait | 3/3 6,161 | 3/3 8,234 | 3/3 7,904 |
| button rendered 1.2 s after load, click by text at once | 0/5 78 | 5/5 2,431 | 5/5 1,972 |
| button rendered 1.2 s after load, guide: wait for it first | 5/5 1,245 | 5/5 2,233 | 5/5 2,231 |
| a Web Worker answers 0.8 s after the click: read right after | 0/5 91 | 5/5 6,551 | 5/5 2,329 |
| button 3000px below the fold | 5/5 95 | 5/5 1,488 | 5/5 1,473 |
| same-origin + cross-origin iframes via snapshot refs | 5/5 102 | 5/5 7,608 | 5/5 1,226 |
| click a button on a still page (receipt time) | 5/5 84 (clickMs 46) | 5/5 1,450 (clickMs 257) | 5/5 1,219 (clickMs 264) |
| open shadow DOM form | 0/5 25,158 | 5/5 1,284 | 5/5 1,195 |
| select + checkbox + radio | 5/5 125 | 5/5 2,392 | 5/5 1,882 |
| Thai text into input + contenteditable | 5/5 154 | 5/5 1,519 | 5/5 1,648 |
| SPA pushState route, then form on the new view | 5/5 162 | 5/5 2,590 | 5/5 1,822 |
| hover menu, then click the revealed item | 5/5 120 | 0/5 2,614 | 5/5 2,015 |
| HTML5 drag and drop | 5/5 190 | 5/5 1,110 | 5/5 1,019 |
| type then Enter submits | 5/5 115 | 5/5 2,278 | 5/5 1,641 |
| infinite scroll until 'Item 55' exists | 5/5 948 | 5/5 1,536 | 5/5 1,585 |
| <dialog> modal form | 5/5 245 | 5/5 3,057 | 5/5 2,838 |
| covered button, ref: refuses fast and names the cover | 5/5 104 (failMs 41) | 0/5 12,214 (failMs 10,977) | 5/5 2,950 (failMs 1,929) |
| covered button, text locator | 5/5 77 (failMs 33) | 5/5 12,425 (failMs 11,183) | 5/5 2,432 (failMs 1,720) |
| disabled button: refuses fast and says disabled | 5/5 99 (failMs 43) | 0/5 12,348 (failMs 11,199) | 5/5 2,791 (failMs 1,804) |
| two 'Delete' buttons: text locator must not pick one | 0/5 98 | 5/5 2,086 | 5/5 1,466 |
| upload a file | 5/5 132 | 5/5 1,477 | 5/5 1,361 |
| download a CSV | 5/5 150 | 5/5 3,345 | 5/5 2,094 |
| target=_blank popup: read the new tab | 5/5 237 | 5/5 3,467 | 5/5 2,560 |
| confirm() accept | 5/5 164 | 5/5 2,471 | 5/5 2,068 |
| prompt() with an answer | 5/5 121 | 5/5 2,930 | 5/5 1,556 |
| list re-rendered (same names): click with the old ref | 5/5 130 | 5/5 3,825 | 5/5 2,816 |
| goto a page whose only content is a same-origin iframe | 5/5 40 (gotoMs 40) | 5/5 505 (gotoMs 180) | 5/5 397 (gotoMs 180) |
| goto a page whose only content is a cross-origin iframe | 5/5 48 (gotoMs 48) | 0/5 5,364 (gotoMs 5,036) | 5/5 458 (gotoMs 192) |
| server takes 3 s to send HTML | 5/5 3,059 | 5/5 3,614 | 5/5 3,635 |
| 302 → 302 redirect chain | 5/5 41 | 5/5 497 | 5/5 406 |
| read console error, uncaught error, failed request | 0/5 393 | 5/5 893 | 5/5 904 |
| web vitals of a page | 5/5 3,102 | 5/5 569 | 5/5 486 |
| emulate iPhone, read layout width | 5/5 3,232 | 5/5 517 | 5/5 560 |
| full-page screenshot of a 500-row table | 5/5 684 | 5/5 1,345 | 5/5 2,033 |
| extract 5,000 rows as JSON (eval) | 5/5 203 | 5/5 635 | 5/5 638 |
| 5,000-row table: full-page snapshot | 5/5 2,556 | 5/5 1,597 | 5/5 2,189 |
| 500-row table: delta after adding a row | 5/5 173 | 5/5 812 | 5/5 711 |
| Thai article: full snapshot tokens | 5/5 86 | 5/5 529 | 5/5 716 |
| page frozen 20 s by a busy loop: next command on a new page | 1/1 20,257 | 1/1 21,397 | 1/1 21,792 |
| open + snapshot: example.com | 3/3 50 | 3/3 523 | 3/3 471 |
| open + snapshot: news.ycombinator.com | 3/3 314 | 3/3 1,168 | 3/3 1,134 |
| open + snapshot: github.com/vercel-labs/agent-browser | 3/3 466 | 3/3 977 | 3/3 1,288 |
| open + snapshot: en.wikipedia.org/wiki/Bangkok | 3/3 664 | 3/3 1,107 | 3/3 1,538 |
| open + snapshot: th.wikipedia.org/wiki/กรุงเทพมหานคร | 3/3 845 | 3/3 1,557 | 3/3 1,426 |
| open + snapshot: developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array | 3/3 497 | 3/3 2,206 | 3/3 2,111 |
| open + snapshot: www.npmjs.com/package/react | 3/3 278 | 3/3 814 | 3/3 1,147 |
| open + snapshot: vercel.com | 3/3 417 | 3/3 5,748 | 3/3 1,877 |
| open + snapshot: pantip.com | 3/3 616 | 3/3 1,921 | 3/3 1,572 |
| open + snapshot: www.apple.com/th | 3/3 407 | 3/3 921 | 3/3 1,169 |
| HN: open 'new', read the first story title | 3/3 760 | 3/3 1,358 | 3/3 1,731 |
| Wikipedia: search 'Chiang Mai' and land on the article | 3/3 625 | 3/3 1,573 | 3/3 1,553 |
| GitHub: open the Issues tab of a repo | 3/3 561 | 3/3 2,322 | 3/3 1,993 |

Infra: load average (1 min) 6.85 during before's overhead runs, 6.84 during after's.

| measure (median ms, MB) | before | after |
|---|---|---|
| overhead bunSpawnNoop | 3 | 1 |
| overhead batonNodeStartup | 51 | 19 |
| overhead batonHelp | 65 | 25 |
| overhead batonStatus | 163 | 65 |
| overhead batonRunEmpty | 1139 | 230 |
| overhead batonRunBindPage | 866 | 280 |
| overhead batonRunSnapshot | 1082 | 354 |
| overhead abGetUrl | 52 | 40 |
| overhead abSnapshot | 55 | 43 |
| parallel1:ab wall (slowest), ok, load | 3283 (3283), 1/1, 6.46 | 2742 (2742), 1/1, 6.84 |
| parallel1:baton wall (slowest), ok, load | 4291 (4290), 1/1, 7.62 | 1678 (1678), 1/1, 6.85 |
| parallel3:ab wall (slowest), ok, load | 4041 (4040), 3/3, 7.62 | 4062 (4061), 3/3, 6.85 |
| parallel3:baton wall (slowest), ok, load | 9962 (9961), 3/3, 8.44 | 3352 (3351), 3/3, 9.18 |
| parallel6:ab wall (slowest), ok, load | 4670 (4665), 6/6, 8.81 | 6163 (6159), 6/6, 10.61 |
| parallel6:baton wall (slowest), ok, load | 17870 (17869), 6/6, 9.28 | 7029 (7028), 6/6, 16.99 |
| memIdleMB ab / baton | 1516 / 936 | 1520 / 782 |
| mem5PagesMB ab / baton | 2182 / 2610 | 2594 / 2542 |
| coldStartMs ab / baton | 2475 / 1276 | 3354 / 1480 |
| goto https://vercel.com settled | {"ms":5002,"busy":"1 request still open"} | {"ms":852} |
| goto https://pantip.com settled | {"ms":210} | {"ms":470} |
| goto https://news.ycombinator.com settled | {"ms":156} | {"ms":158} |
