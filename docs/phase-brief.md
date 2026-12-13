# Tilth phase brief (2026-12-13)

Written from `docs/handoffs/Tilth-handoff-2.md`, the phase table in `CLAUDE.md` section 4, and a read-only audit of the code at commit `31c7cc4`. `CLAUDE.md` is still the source of truth; this file says where the work stands and what is left.

## Where it stands

- Current phase: **P1 (renderer), not closed.** P2 has not started. The spec says no phase starts before the one before it meets its done-when.
- Passing on `main`: `npm run typecheck`, `check:sprites`, `check:world`, `check:camera`, `npm run build`. `dist/index.html` has no inline style or script.
- Not run yet: the full `npm run check`, which adds `cargo clippy` and `cargo test`. No Rust has changed, but section 4 needs it to pass before P1 closes.
- The owner has not looked at the round 2 look, the P1 app, the ecosystem pass or the shell prototype. Screenshots are in `docs/shots/`.

## P1 audit (code read only, nothing run)

| # | Item | Status | Note |
|---|---|---|---|
| 1 | Renderer in `src/render`, flags `?fps ?grow ?yaw ?zoom ?hour`, drag, wheel, intro, Replay | Done | |
| 2 | Sky: sun by day, moon and stars at night, glyph ramp, tint, real clock every 15 s, `?hour` | Done | |
| 3 | Sway on leaves, petals, bell stems | Done | |
| 4 | Pause button: 44 px, focusable, shows state; reduced motion starts paused with a visible note; `tilth.motion` | Done | Button border is about 2.5:1 on black, under 3:1 |
| 5 | 30 fps cap; paused draws only on input, resize or sky refresh; hidden draws nothing | Done | |
| 6 | Usable from 760x520 at DPR 1, 1.25 and 2 | Partly | Code handles size and DPR; not checked on screen |
| 7 | One mesh builder (`buildMesh`), camera target and bounds in `camera.ts` | Done | |
| 8 | World wired in: `plotsInRect`, lazy meshes, bounded cache, culling, detail levels | Done | |
| 9 | `?seed=`, seed stored once, `?points=` | Done | |
| 10 | Click vs drag, glide about 0.7 s, clamp to the world, Home, arrow keys | Partly | A click goes to the drawn thing under the pointer (flower head, tree crown), not the ground point the handoff asked for |
| 11 | Ripple 600 ms in the raster; reduced motion: no ripple, instant move | Done | |
| 12 | Island rim gap; island bell and rose touching first-ring flowers | Handled in code | Ground tucks under the rim; crowded flowers are dropped. Confirm by eye |
| 13 | Strict TypeScript, no `Math.random`, no `any`, no inline style | Done | |

## P1: what has to be done

1. **Run it and measure.** At 1100x720 with `?points=0`, `600`, `15000` and `100000`: frame time at or under 33 ms, memory flat while panning a large garden, glide and ripple look right. Check 760x520 at DPR 1, 1.25 and 2. Take fresh screenshots: the `eco-*` shots may be older than the last edits to `garden.ts` and `world.ts`.
2. **Fix what the audit found.**
   - `src/render/terrain.ts:146`: the 4 ms build budget is checked only before a build, so one full-detail plot can overrun it. A fast pan or a Home jump at 15000+ points can drop frames.
   - `src/render/terrain.ts:142`: a cached finer mesh is never reused, so a second coarse mesh gets built for the same plot.
   - `src/main.ts:257`: decide what a click targets (the drawn thing or the ground), then make the code and the spec agree.
   - `src/main.ts:279`: the 5 px drag slack is dropped, so rotation lags a little at the start of a drag.
   - `src/styles.css:13`: raise `--edge` so the button border reaches 3:1 on black.
3. **Owner reviews the look**: round 2 and the ecosystem pass, in the app or in `docs/shots/r2-*` and `eco-*`. His last feedback was "too many flowers, more trees, a more diverse ecosystem".
4. **Apply the spec edits** once the look is approved. Drafts are in `docs/drafts/` (`CLAUDE.proposed.md`, `CHANGELOG.proposed.md`). They cover 2.2, 2.9, a new world-growth section, 3, 3.4, the P1 row in 4, decision 37 (the garden grows outward without limit, seeded per garden) and decision 38 (click to glide, ripple), plus the P1 CHANGELOG note. Also record the amended decision 3: scenery trees and other life, while the study tree stays the only one that grows from study. The current P1 row still says "sprites with colour masks", which the new renderer does not use; the draft replaces that row.
5. **Run the full `npm run check`** (cargo needs free RAM) and write the CHANGELOG demo note.
6. **Independent review** of the whole P1 diff (`77206ba..HEAD`) by an agent that did not write it.

## P2 to P11 (not started)

| # | Phase | Done when (spec section 4) | Notes |
|---|---|---|---|
| P2 | Data + manual sessions | Migrations; onboarding for subjects and sections; drag-sorting; Start/Stop focus; survives a restart | Replaces the P1 stopgaps: `tilth.seed` becomes `tree.seed` in SQLite, `tilth.motion` moves to the settings table, `assets/catalog/demo.json` goes. If the shell is approved, its sidebar and composer become the P2 screens |
| P3 | Tree + growth | `tree.ts` draws the same tree from seed and points; live growth in a session; leaves thin when a subject is neglected; multipliers; streaks; goals per weekday; tests for every rule | |
| P4 | Plants + animals | 24+ species, rarity rolls, Collection screen, animals with unlocks, on-screen cap and avoidance | |
| P5 | Detection + lock-in | Tracker, idle, allow/block/map rules UI, auto-sorting, Review inbox, lock-in overlay, blocked-attempt log; a test that finds no window-title text in the DB | Section 7 questions A and B apply here |
| P6 | Stats | `charts.ts` (bar, stacked, line, donut, heatmap, histogram, tiles); every view in 2.10; filters; CSV/JSON export | |
| P7 | Desktop presence + release | Tray, widget, autostart, hotkeys in Settings, notifications, trash, what's-new card, tour, NSIS installer | |
| P8 | macOS port | Universal build, menu bar, Screen Recording permission flow, `Cmd` hotkeys, notarization | Needs the MacBook and an Apple Developer account |
| P9 | Sync (later) | Owner picks the backend; schema is ready | |
| P10 | Visiting gardens (later) | Accounts, friends, read-only view of a friend's garden | |
| P11 | Public release (later) | Code signing, auto-updater, UI strings in one file, crash-report opt-in | |

## Open decisions for the owner

1. Approve the look (round 2 plus the ecosystem pass)?
2. Adopt the shell prototype in `design/shell/`? If yes, Grok's calm or Slack's density? It changes spec 2.8, 2.11, 2.12 and the P2 scope.
3. What should a click target: the drawn thing under the pointer, or the ground?
4. Spec section 7 questions A, B and C. Defaults apply until answered.
5. Mac checks need the MacBook (P8).

## Rules that still hold

- No phase starts before the previous one meets its done-when.
- Strict TypeScript. No `any` without a one-line reason. No new dependency without its reason in the commit message. Seeded randomness only, never `Math.random`.
- No inline `<style>`, `style=` or inline `<script>`: production CSP is `style-src 'self'`. Grep `dist/index.html` after each build.
- UI copy plain and short, no em dashes, no emoji. Single-width glyphs only. Never log or store raw window titles or URLs.
- Routing: Fable for design and the visual build, Opus for spec and tradeoff calls, Sonnet or Haiku for review, tests and mechanical edits.
- RAM is tight on the Windows PC: check free memory before running a browser, Tauri or cargo.
