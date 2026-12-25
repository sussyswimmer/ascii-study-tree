# Tilth phase brief (2026-12-14, updated 2026-12-21)

Written from `docs/handoffs/Tilth-handoff-2.md`, the phase table in `CLAUDE.md` section 4, and a read-only audit of the code at commit `31c7cc4`. `CLAUDE.md` is still the source of truth; this file says where the work stands and what is left.

## Where it stands

- Current phase: **P8 (the macOS port)**, opened by the owner on 2026-12-24. The rules are in `CLAUDE.md` 2.8 ("How P8 puts Tilth on a Mac"). It is built, and GitHub's Mac installs and uses it on every push (CHANGELOG, "P8: Tilth on a Mac"). The owner has run an early build on a MacBook. Still owed: the owner's own try of the build with blocking in the browser, what only a real Mac shows (the CHANGELOG has the list), and an Apple Developer account for notarization. Closing P8 is the owner's word; P8b (garden cards) comes next.
- Also asked for by the owner and built the same day: Daylight (decision 49, since replaced by Night, decision 53), lucky visitors (decision 51), the 7 x 10 cell (decision 52), the opening, blocking in every browser (decision 50), the list of apps in Rules, and locking a session to a link with a small browser extension (decision 54). They were built in three chats and joined into one branch on 2026-12-25 (CHANGELOG, "Three branches made one"). Still owed on the link lock: anyone using it on their own Mac or on Windows.
- Earlier phase: **P7b (decorations), opened and closed 2026-12-24.** The rules are in `CLAUDE.md` 2.5. Built, tested on Linux and passed on GitHub's Windows machine (CHANGELOG, "P7b: decorations"). Still owed: decorations seen drawn on Windows.
- Earlier phase: **P7 (desktop presence and release), closed 2026-12-24.** Built and tested on Linux on 2026-12-23 (CHANGELOG, "P7: desktop presence and release"), after Fable's design pass (decision 41). On 2026-12-24 it ran on GitHub's Windows machine, installer included, with a real mouse and keyboard. Still owed on a real PC: display scaling, several monitors, the lock screen, notifications as they pop up, a real login.
- Earlier phase: **P6 (Stats), closed 2026-12-22** (CHANGELOG, "P6: stats"). Still owed: a run on the Windows PC.
- Earlier phase: **P5 (detection and lock-in), closed 2026-12-22** (CHANGELOG, "P5: detection and lock-in"). Still owed: the tracker and the overlay on the Windows PC, and the overlay on a second monitor.
- Earlier phase: **P4 (plants and animals), closed 2026-12-21** (CHANGELOG, "P4: plants and animals"). The look is Opus's first pass, for the Fable pass after Dec 23.
- Earlier phase: **P3 (tree and growth), closed 2026-12-21.** Every rule is tested in both stores, fuzzed between them with zero differences, and run in the real Tauri window (CHANGELOG, "P3: goals, streaks and multipliers").
- Earlier phase: **P2 (data and manual sessions), started 2026-12-21, closed the same day.** The owner closed P1 that day on the evidence of the 2026-12-20 acceptance audit (below). A run on the Windows PC is still owed and carries into P2.
- **P2's done-when has evidence (2026-12-21):** migrations, onboarding, drag-sorting, Start/Stop and surviving a restart were all run in the real Tauri window through SQLite (see the CHANGELOG's top entries). It waits for the owner to close it, a run on the Windows PC, and the Fable design pass on the shell (Fable was out until Dec 23, so the shell was built on Opus).
- Earlier: P1 was done on the Mac (commits `9e3600b` to `8142be3`, pushed 2026-12-14) and audited on 2026-12-20.
- Passing on `main`: `npm run typecheck`, `check:sprites`, `check:world`, `check:camera`, `npm run build`. `dist/index.html` has no inline style or script.
- The full `npm run check`, with `cargo clippy` and `cargo test`, passes on the Mac at `8142be3` (2026-12-14), and so does `npm run build`. Not yet rerun on the Windows PC.
- The owner approved the look on 2026-12-13 in the running app: he picked 6x12 px glyph cells with the glow at 0.35 ("this level is the best"), then asked for more kinds of flower at about equal sizes. That rework (eleven species) is built and reviewed; he has not yet said whether it is what he wanted. He has not looked at the shell prototype. Most screenshots in `docs/shots/` are older than both changes; `p1-6x12-*` show the current look.

## Update, 2026-12-19: the study tree

- At the owner's request the renderer half of P3 was built ahead of P2, on the branch `claude/brave-tesla-z2vmk1`: `src/render/tree.ts` (a growth-continuous tree from seed and points), its mesh, the glint on new growth, branch labels with hours, and `npm run check:tree`. `CLAUDE.md` section 4 records the exception. Details are in `CHANGELOG.md`.
- It runs on placeholder subjects and the `?points=`, `?subjects=`, `?leaf=` and `?live=` flags. P3 still owes real points, leaf density from real days, multipliers, streaks and goals, all of which wait for P2.
- New questions for the owner are in `CLAUDE.md` section 7 (D: the tree's size and pace; E: the island's placeholder flowers hide a young tree).
- Nothing else below has changed: P1 still waits for the owner to close it, and P2 has not started.

## Update, 2026-12-20: tree in parts, goal rain, P1 acceptance audit

- The tree is kept as separate meshes and a growth tick rebuilds only what changed: about 14 ms against 290 ms in an old garden. The goal rain (spec 2.9) is built, with `npm run check:rain`, and starts from `?rain` until P2 knows the day's goal.
- **P1 now has evidence for closing.** Every clause of its done-when was checked by measurement, in Chromium and, for the first time, in the real Tauri window (WebKitGTK on Linux under Xvfb). No blocker. Sixteen confirmed minor defects were fixed. Three rounds of re-measurement followed, and the bugs they found in the fixes themselves (a resize never applied while motion ran, frames not restarting after the window was hidden) were fixed before commit. Details and numbers are in `CHANGELOG.md` under "P1 acceptance audit".
- One visible change to the approved look: on a Retina or 200% display the glyph ramp's three faintest steps were `_.:`, where `_` was a one-row sliver that ruled dim surfaces with lines. They are now `` `'~ ``. At scales 1, 1.25 and 1.5 the change left the ramps as they were (each scale has its own). The owner can ask for the old steps back.
- Known limits, recorded in the CHANGELOG: WebKitGTK's CSS blur of the glow costs frames under software compositing (measure on the Mac in P8); `?live` grows the tree but not the land until P2; one plot build can run 13 to 24 ms when garbage collection lands in it.
- For the owner: close P1, which opens P2; run `npm run check` and the app on the Windows PC; answer spec 7.D (the tree's pace) and 7.E (island flowers hiding a young tree).

## P1 audit (code read only, nothing run)

| # | Item | Status | Note |
|---|---|---|---|
| 1 | Renderer in `src/render`, flags `?fps ?grow ?yaw ?zoom ?hour`, drag, wheel, intro, Replay | Done | |
| 2 | Sky: sun by day, moon and stars at night, glyph ramp, tint, real clock every 15 s, `?hour` | Done | |
| 3 | Sway on leaves, petals, bell stems | Done | |
| 4 | Pause button: 44 px, focusable, shows state; reduced motion starts paused with a visible note; `tilth.motion` | Done | Button border raised to 3.3:1 on black (Mac session) |
| 5 | 30 fps cap; paused draws only on input, resize or sky refresh; hidden draws nothing | Done | |
| 6 | Usable from 760x520 at DPR 1, 1.25 and 2 | Done | Checked again at 6x12 px cells in headless Chrome, 2026-12-14: 126x43 cells at DPR 1 and 2, 118x43 at 1.25 |
| 7 | One mesh builder (`buildMesh`), camera target and bounds in `camera.ts` | Done | |
| 8 | World wired in: `plotsInRect`, lazy meshes, bounded cache, culling, detail levels | Done | |
| 9 | `?seed=`, seed stored once, `?points=` | Done | |
| 10 | Click vs drag, glide about 0.7 s, clamp to the world, Home, arrow keys | Done, owner to confirm | A click goes to the drawn thing under the pointer (flower head, tree crown). The spec now says so as a default (decision 38). The handoff had asked for the ground point, so the owner has the last word. Drag slack fixed (Mac session) |
| 11 | Ripple 600 ms in the raster; reduced motion: no ripple, instant move | Done | |
| 12 | Island rim gap; island bell and rose touching first-ring flowers | Done | Ground tucks under the rim; crowded flowers are dropped. No gap seen at three angles (Mac session) |
| 13 | Strict TypeScript, no `Math.random`, no `any`, no inline style | Done | |

## P1: what has to be done

Mac sessions, 2026-12-13 and 2026-12-14 (Chrome on macOS, dev server; committed as `9e3600b` to `8142be3`): items 1 to 6 are done on the Mac. Details below each item. What is left is under "Open decisions for the owner".

1. **Run it and measure.** Done on the Mac at 1100x720, seed 7, at the approved 6x12 px cells (183x60 cells), 2026-12-14:
   - Home view, average work per frame: `?points=0` 6 ms, `600` 10 ms, `15000` 12.5 ms, `100000` 12.5 ms (worst 13.7). All at 30 fps, slowest frame 34 ms. At the first 3x6 px cells (366x120) the same views cost 6.2, 12.1, 17.1 and 17.1 ms.
   - Scripted pan across a `100000` garden (96 key steps, about 150 units): 13 to 16.4 ms average work, worst 19.8 ms, steady 30 fps. Plot lookup and builds take 1.4 to 2.7 ms, worst 5.9. Heap stays between 71 and 93 MB with the mesh cache full at 400,000 vertices.
   - 760x520 renders at DPR 1 (126x43 cells), 1.25 (118x43, 8x15 px cells) and 2 (126x43, 12x24 px cells), checked in headless Chrome. The current look is in `docs/shots/p1-6x12-*`.
   - Glide, ripple, Home and drag were driven by script and behave. Still to do: the same numbers on the Windows PC in the Tauri window, where WebView2 and the CPU differ.
2. **Fix what the audit found.**
   - Done: `src/render/terrain.ts`: a build starts only when its learned cost fits in what is left of the 4 ms budget; the first build of a frame always may, so one slow build cannot lock a detail out. Before this, a pan at 100000 points spent about 11 ms a frame building.
   - Done: `src/render/terrain.ts`: while the wanted detail waits, a mesh already built at another detail stands in (nearest first, coarser on a tie), and only then is bare ground built.
   - Settled as a default: `src/main.ts` `travelTo` targets the drawn thing under the pointer, and the spec (2.9, 3.4, decision 38) and the CHANGELOG now say the same. The owner can still ask for the ground point instead.
   - Done: `src/main.ts`: a drag turns by the whole way since the last turn, so the 5 px click slack is no longer lost.
   - Done: `src/styles.css`: `--edge` is `#5a5f6c` (3.3:1 on black). A pressed button uses the new `--press` (the old `#4a4f5c`) so its text keeps 4.9:1.
   - Found and fixed: `src/main.ts` `resize`: cell size came from `devicePixelRatio` while the canvas came from the device-pixel box. A window that reports 1 over a 2x backing store got four times the cells. The reported ratio now wins only while the canvas agrees with it within 5%.
   - Added: the `?fps` readout shows pick time (plot lookup and builds), average and worst.
3. **Owner reviews the look**: done 2026-12-13 in the running app. He chose 6x12 px cells and a glow of 0.35 (`CELL` and `GLOW` in `src/theme.ts`) and called that level the best. He then asked for "more variety of flowers" at "more like equal sized flowers". Built the same evening: eleven species (poppy, cosmos, iris, cornflower, foxglove and allium added), each sized by how wide its head looks. Still to hear: whether the flower rework is what he wanted.
4. **Apply the spec edits**: done 2026-12-14 (commit `50944d7`). `CLAUDE.md` and `CHANGELOG.md` now carry the drafts, which were first brought up to date with the code: 6x12 cells, eleven flower species, the ecosystem in 2.13, decision 3 amended for scenery trees, decision 38 with the click target as a default, `check:camera`, the `?cell` and `?glow` flags, and the 2026-12-14 numbers. They cover 2.2, 2.9, the new section 2.13, 3, 3.4, the P1 row in 4 and decisions 3, 18, 37 and 38. The copies in `docs/drafts/` were deleted on 2026-12-20 at the owner's word; the live files had moved past them. Spec 7 question C asks about the paper theme at night; decision 18 retired that theme, so the question no longer applies.
5. **Full `npm run check`**: passes on the Mac (Rust 1.95) on 2026-12-14 with every change in place, clippy and cargo test included. `npm run build` passes and `dist/index.html` has no inline style or script. The CHANGELOG note has the Mac numbers. Rerun on the Windows PC.
6. **Independent review** of the whole P1 diff (`77206ba..HEAD` plus the Mac fixes): done on the Mac, 2026-12-13, by three Sonnet agents (render pipeline and input; `garden.ts`; world and terrain). None had written the code.
   - World and terrain: no defects. Plot lookup matched brute force at tile and ring edges for many seeds, up to 1e10 points.
   - Meshes: one defect, fixed. `raster.ts` rebuilt its whole colour table each time a new plot added a colour ramp (about 4 to 10 ms). It now builds only the new entries; checked bit-identical over 54,144 entries. The palette saturates near 530 ramps, far under the 5461 the 16-bit sample index allows.
   - Pipeline: no high or medium findings. Fixed: growth and ripple age clamp at 0, since the frame time can trail the click time by a few ms. Left as is: the 30 fps cap gives 25 fps on 50 Hz and 75 Hz displays (it is a cap, not a target), and the 7 s intro keeps counting while the window is hidden.
   - Noted, not changed: `garden.ts` keeps a module-level `overhang` list that only `flowers()` writes but plot builds read; building plots before the island changed nothing in four seeds. The `check:world` speed test (median under 5 ms) depends on the machine.
   - Item 12 of the audit (island rim) was checked by eye at three angles on the Mac: no gap between the island and the first ring.
   - Flower rework, reviewed 2026-12-14 by one Sonnet agent that had not written it: no high or medium findings. Meshes are finite and deterministic, no species is missing from a table, and no new species costs more triangles than the old worst (lily 704 at full plot detail, cornflower 428). Against commit `26cb9d1`, over 32,000 plots and 8 seeds, plot places, ground, country, trees and small things are unchanged. Flowers are redrawn (kind, place and size), which costs nothing while no garden is stored. Acted on: `check:world` now pins the land of three seeds by hash, so a later change that moves an existing garden fails the check, and two comments in `world.ts` were corrected. Left as is: at plot detail the toothed petals of cosmos and cornflower read as a plain notch, smaller than a cell; in woodland foxgloves are nearly as common as bluebells (971 to 1081 over 6 seeds), which keeps the variety he asked for.

## P2 to P11 (not started)

| # | Phase | Done when (spec section 4) | Notes |
|---|---|---|---|
| P2 | Data + manual sessions | Migrations; onboarding for subjects and sections; drag-sorting; Start/Stop focus; survives a restart | Replaces the P1 stopgaps: `tilth.seed` becomes `tree.seed` in SQLite, `tilth.motion` moves to the settings table, `assets/catalog/demo.json` goes. If the shell is approved, its sidebar and composer become the P2 screens |
| P3 | Tree + growth | `tree.ts` draws the same tree from seed and points; live growth in a session; leaves thin when a subject is neglected; multipliers; streaks; goals per weekday; tests for every rule | Renderer half built 2026-12-19 (see the update above). Left: real points, leaf density from real days, multipliers, streaks, goals |
| P4 | Plants + animals | 24+ species, rarity rolls, Collection screen, animals with unlocks, on-screen cap and avoidance | |
| P5 | Detection + lock-in | Tracker, idle, allow/block/map rules UI, auto-sorting, Review inbox, lock-in overlay, blocked-attempt log; a test that finds no window-title text in the DB | Section 7 questions A and B apply here |
| P6 | Stats | `charts.ts` (bar, stacked, line, donut, heatmap, histogram, tiles); every view in 2.10; filters; CSV/JSON export | |
| P7 | Desktop presence + release | Tray, widget, autostart, hotkeys in Settings, notifications, trash, what's-new card, tour, NSIS installer | |
| P8 | macOS port | Universal build, menu bar, window-titles permission flow (Accessibility), `Cmd` hotkeys, notarization | Needs the MacBook and an Apple Developer account |
| P9 | Sync (later) | Owner picks the backend; schema is ready | |
| P10 | Visiting gardens (later) | Accounts, friends, read-only view of a friend's garden | |
| P11 | Public release (later) | Code signing, auto-updater, UI strings in one file, crash-report opt-in | |

## Open decisions for the owner

1. The look is approved (6x12 cells, glow 0.35). Is the flower rework what you wanted: eleven kinds at about equal sizes? See the app or `docs/shots/p1-6x12-*`.
2. Adopt the shell prototype in `design/shell/`? If yes, Grok's calm or Slack's density? It changes spec 2.8, 2.11, 2.12 and the P2 scope.
3. A click goes to the drawn thing under the pointer, now the default in the spec. Keep that, or go to the ground behind it?
4. Spec section 7 questions A and B. Defaults apply until answered. C no longer applies (it was about the paper theme).
5. Mac checks need the MacBook (P8).
6. Pull `main` on the Windows PC, then run `npm run check` and the app there. The Mac work is committed and pushed.

## Rules that still hold

- No phase starts before the previous one meets its done-when.
- Strict TypeScript. No `any` without a one-line reason. No new dependency without its reason in the commit message. Seeded randomness only, never `Math.random`.
- No inline `<style>`, `style=` or inline `<script>`: production CSP is `style-src 'self'`. Grep `dist/index.html` after each build.
- UI copy plain and short, no em dashes, no emoji. Single-width glyphs only. Never log or store raw window titles or URLs.
- Routing: Fable for design and the visual build, Opus for spec and tradeoff calls, Sonnet or Haiku for review, tests and mechanical edits.
- RAM is tight on the Windows PC: check free memory before running a browser, Tauri or cargo.
