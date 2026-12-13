# Tilth handoff (written 2026-12-13, mid-session)

Read this first, then `C:\Users\maxwe\tilth\CLAUDE.md` (the spec) and the memory note `C:\Users\maxwe\.claude\projects\C--Users-maxwe\memory\tilth-ascii-garden.md`.

## What Tilth is
Windows-first Tauri 2 + Vite + strict TypeScript desktop app. A garden drawn as dense, shaded, 3D ASCII on black grows while the owner studies. Repo: `C:\Users\maxwe\tilth`, branch `main`, HEAD `77206ba`, no git remote (it is NOT on GitHub; I searched the `sussyswimmer` account).

## Decisions the owner made (some are not in CLAUDE.md yet)
1. Black background, fine glyphs about 3x6 px, dense 3D look like `docs/reference/*.jpg`. In the spec already (decision 18, section 2.9).
2. NEW 2026-12-13, not in the spec yet: **a click glides the camera to the clicked ground point, with a ripple through the ASCII at the click.** Drag still rotates, wheel still zooms. I also planned arrow-key panning and a recentre control (my addition, for keyboard access). Reduced motion: no ripple, the view jumps instead of gliding.
3. NEW 2026-12-13, not in the spec yet: **the garden grows outward without limit.** New ground "plots" spread in rings around the one central tree. The tree stays the only tree (spec decision 3 unchanged). Each garden gets a random seed once (`newSeed()`, later `tree.seed` in SQLite), keeps it forever, and plot i depends only on (seed, i). So gardens differ between people, stay stable between launches, and growth never changes existing plots.
4. The owner moved on without looking at round 2 of the look (the dev server died of low RAM). Treat it as accepted, but he has not seen it.

## State of the repo right now (UNCOMMITTED, nothing is committed since 77206ba)
Round 2 of the look, the world generator and a half-finished app port are all in the working tree together.

| Piece | Status |
|---|---|
| Round 2 look (triangle-mesh software rasteriser, 3x6 cells, glyph ramp by ink coverage, island base, tree, 5 flower species) | Done. Was in `proto.html` + `src/proto/`. Verified by me: typecheck and check:sprites exit 0, screenshots read. A backup copy is in `C:\Users\maxwe\AppData\Local\Temp\claude\s\627932920412\scratchpad\round2-backup\` (temp folder, may be cleared). |
| World generator `src/world/world.ts` + `scripts/check-world.ts` + `npm run check:world` | Done and verified by me (rerun: check:world, typecheck, check:sprites all exit 0, no Math.random). |
| App port (Fable agent `a6fea3cbd73186fd1`, started this session) | **UNFINISHED, status unknown.** When I last looked it had deleted `proto.html`, `src/proto/*`, `src/render/{glyphs,grid,scene,sprites}.ts` and created `src/render/{camera,garden,raster,sky}.ts`, and edited `index.html`, `src/main.ts`, `src/styles.css`, `src/theme.ts`, `src/render/sprite-rules.ts`. It also has a Vite dev server running on port 1420 (node pid 27980) that it started. If the session is closed it will be killed mid-edit, so **assume the tree may not typecheck or build**. First action: `npm run typecheck`, then `npm run build`, then compare against the checklist below. |

World generator API (`src/world/world.ts`): `newSeed()`, `POINTS_PER_PLOT = 4`, `plotCount(points)` (includes the island, so it is `1 + floor(points/4)`), `worldRadius(points)` (smooth easing value, NOT an exact edge), `plotAt(seed, index)` (O(1)), `plotsInRect(seed, points, minX, minZ, maxX, maxZ)` (cost scales with the rect, about 3 ms for a 60 x 40 rect at 1e6 points). `Plot` has `x z radius outline[32] height tint flowers[] tufts`. `FlowerSpec` has species, x, z, scale, tall, yaw, lean, nod, hue, variant (palette = variant % count), reach. Plot 0 is the prototype island (radius 5.3, 260 tufts, no flowers). Radius: 600 points about 18 units, 15000 points about 90 units.

Known risks the generator agent flagged, only visible on screen: small gaps between the island rim and the first ring of ground; the island's hanging bell (reaches about 7.5) and one rose (about 6) may touch the first ring's flowers (they start near 5.4).

## What the app port (part 1) had to deliver
1. Round 2 renderer moved into `src/render/`, driven by `index.html` + `src/main.ts`; `proto.html` and `src/proto/` removed; flags `?fps ?grow ?yaw ?zoom ?hour` kept; drag, wheel, grow-then-bloom intro, Replay kept.
2. Unused P0 files deleted, but `npm run check:sprites` must still pass and `assets/` stays untouched.
3. Production CSP is `style-src 'self'`: no inline `<style>` or `style=` in index.html; all CSS in `src/styles.css`. Dev CSP allows inline, so dev cannot catch a violation: grep dist/index.html after `npm run build`.
4. Sky: black background, shaded sun by day, moon and stars at night, drawn through the glyph ramp, slight warm/cool tint, follows the real clock (refresh about 15 s), `?hour=` overrides.
5. Sway on leaves, petals, bell stems.
6. Pause-motion button (at least 44 px, keyboard focusable, text shows state). OS reduced-motion starts it paused and disables the button with a visible reason. Choice kept in localStorage `tilth.motion` (stopgap until the P2 settings table).
7. 30 fps cap while animating; paused renders only on input, resize or the 15 s sky refresh; hidden renders nothing.
8. Usable from 760x520 up, at device pixel ratio 1, 1.25 and 2.
9. Mesh building behind one function taking a list of things to draw; camera target and bounds in one small module (`camera.ts`), so part 2 can add the world.
Done-when evidence it was asked for: typecheck + check:sprites exit 0, `npm run build` exit 0 with no inline style/script, screenshots in `proto-shots/` (`p1-day`, `p1-night`, `p1-mid`, `p1-paused`, `p1-small`), work-per-frame in ms, a done/partly/not-done line per item.

## What to do next (part 2, Fable, high effort)
1. Finish or verify part 1 (above). Do not start part 2 until `typecheck` and `build` pass.
2. Wire `src/world` into the renderer: pick the plots in view with `plotsInRect`, build ground and flower meshes per plot lazily, cache them (bounded LRU), cull and use level of detail so frame cost depends on what is visible, not on the garden size. Far plots as plain ground, flowers only near the camera target. Test at points = 0, 600, 15000 and 100000; keep at most 33 ms per frame at 1100x720 and bounded memory while panning across a huge garden. Seed source for now: `?seed=` flag, else localStorage random once (stopgap for `tree.seed` in P2). `?points=` flag to simulate growth.
3. Click: tell a click from a drag (small movement and short time), pick the ground point under the pointer (ray against the ground plane), glide there with a damped spring about 0.7 s, clamp to the grown world, plus a Home/recentre control. Arrow keys pan. Ripple: an expanding ring for about 600 ms that brightens and shifts glyph ramp levels in the cells near the ring (do it in the raster resolve step). Reduced motion: no ripple, instant move.
4. Spec edits in `CLAUDE.md`: 2.2 (world growth), 2.9 (click and ripple), a new section on world growth and travel, 3 (architecture tree), 3.4 (renderer rewrite, remove the "being replaced" note), 4 (P1 row and done-when), decision log #37 (garden grows outward without limit, seeded per garden) and #38 (click to glide, ripple). Add a `CHANGELOG.md` entry for P1.
5. A separate reviewer agent (Sonnet, read-only) checks the part 2 diff. Do not let the builder approve its own work.

## Verify yourself before believing any agent report
`npm run typecheck`, `npm run check:sprites`, `npm run check:world` (all light). `npm run build` (light). Read the screenshots with the Read tool. Do NOT run `npm run check` fully or `cargo clippy/test` while RAM is low (see below); no Rust changed so far.

## Machine and process rules
- RAM is tight: it was 0.7 GB free of 15.8 GB with Chrome using about 5 GB, and Claude Code killed the Vite server for it. At last check 8.4 GB was free. Check `(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1MB` before launching Chrome or Tauri; one browser at a time; close it after.
- Start your own Vite (`npm run dev`, port 1420) and stop it by process id when done. Never stop processes you did not start. Pid 27980 on port 1420 was started by the port agent.
- `python` is the Store stub: use `py -3`. Git Bash rewrites leading-slash arguments: pass full URLs or set `MSYS_NO_PATHCONV=1`.
- Do not commit or push unless the owner asks. I asked about committing round 2 and he did not answer. When he does say yes: commit in separate steps (round 2 look; world generator; app port and part 2), with `git -c user.name=sussyswimmer -c user.email=<his gmail, see the memory note>`. The spec says to explain any new dependency in the commit message; none were added.
- Model routing (his rule since 2026-11-16): Fable for design and the visual build, Opus for spec and tradeoff calls, Sonnet or Haiku for bug review, tests and mechanical edits. Pass `model` and `effort` on every delegated call.
- Rules for code: strict TypeScript, no `any` without a one-line reason, no new dependencies, comments explain the why in one line, UI copy plain with no em dashes and no emoji, single-width glyphs only, seeded randomness only, subject names and densities from `assets/catalog/demo.json`, never log or store raw window titles.
- Do not start a later phase before the earlier one meets its done-when (spec section 4). P2 (data and manual sessions) is next after P1.

## Open questions for the owner
- Commit the work so far? (asked, unanswered)
- Spec section 7 A, B, C are still open; defaults apply.
- He has not looked at the round 2 look. Show him `proto-shots/r2-final.png` and `r2-flowers.png`, or the app once part 1 works.
- The Tauri window (`npm run tauri dev`) showed the OLD paper line art when I started it this session; it will only show the new look once the port is finished.
