# Tilth handoff 2 (written 2026-12-13, about 12:40, terminal closing)

This replaces nothing. The older handoff, `C:\Users\maxwe\Desktop\Tilth-handoff.md`, is still correct for part 1 and part 2 detail.

## Read in this order
1. This file.
2. `C:\Users\maxwe\tilth\CLAUDE.md`: the spec and source of truth. Section 4 has the phases and "done when". Section 6 has the decision log. Section 7 has the open questions.
3. `C:\Users\maxwe\Desktop\Tilth-handoff.md`: part 1 and part 2 detail, the machine rules, the file map.
4. Memory: `C:\Users\maxwe\.claude\projects\C--Users-maxwe\memory\tilth-ascii-garden.md` and `subagent-model-routing.md`. The Tilth note was last updated 03:26 and does NOT cover this session. Update it once you know the part 2 status.

## What the owner asked for last (not in the spec yet)
"A full app with a clean UI, on my MacBook and on my PC, that looks like Grok or a chat app like Slack."
He confirmed that "it" means Tilth.
A design prototype is in `C:\Users\maxwe\tilth\design\shell\`: a Slack-style sidebar (sections as groups, subjects as channels with colour dots and today's time), a message-style feed, and a Grok-style composer at the bottom that starts a session and becomes a timer bar while one runs. Mac and Windows chrome are switched by `?os=mac` or `?os=win`.
The owner has NOT chosen how far to lean toward Grok's calm vs Slack's density. He has NOT approved the shell.
If he approves it, the spec's dock (2.8, 2.11) and focus overlay (2.11) and the screen sketch (2.12) change. That needs his approval before any spec edit.

## Status when this was written
**Background agents were still running when I wrote this.** Closing the terminal may stop them. Their results are NOT known. Do not assume either finished. Check what is on disk.
- **P1 part 2** (world wiring into the renderer, click to glide, ripple, arrow-key pan, Home, spec and CHANGELOG edits). Its files appeared during the session: `src/world/world.ts` (12:31) and `src/render/terrain.ts` (11:58). NO spec edits for world growth are in CLAUDE.md yet. The done-when list is in the older handoff, "What the app port had to deliver" and "What to do next (part 2)". Treat part 2 as NOT DONE until you have checked every item yourself.
- **Design shell prototype.** `design/shell/shell.html`, `shell.css`, `shell.js` exist (12:31). `NOTES.md` (tokens, contrast table) is not confirmed. Screenshots exist in `proto-shots/s1-*.png` (garden-win, garden-mac, subject, inbox, stats, settings, focus-running, empty, collapsed, narrow). I have NOT reviewed them. Look at each one before trusting the prototype.
- **P1 part 1** (renderer port, sky, sway, pause, 30 fps cap, reduced motion). Code is in the tree. The feature checklist was never audited line by line. `proto-shots/p1-*.png` may not match the current code.
- **P2 has not started.** The spec says no phase starts before the previous one meets its done-when.

## Repo state
- `C:\Users\maxwe\tilth`, branch `main`, HEAD `77206ba`. **Nothing has been committed since 77206ba.** The owner has not said to commit. He was asked once and did not answer.
- Modified: `index.html`, `package.json`, `src/main.ts`, `src/render/sprite-rules.ts`, `src/styles.css`, `src/theme.ts`.
- Deleted: `proto.html`, `src/proto/*`, `src/render/{glyphs,grid,scene,sprites}.ts`.
- New and untracked: `src/render/{camera,garden,raster,sky,terrain}.ts`, `src/world/`, `scripts/check-world.ts`, `design/`.
- Ignored: `dist/`, `proto-shots/`, `node_modules/`.

## Checks at handoff (all exit 0)
`npm run typecheck`, `npm run check:world`, `npm run check:sprites`, `npm run build`. `dist/index.html` has no inline `<style>`, `style=` or inline script.
NOT run: full `npm run check`, `cargo clippy`, `cargo test`, `tauri build`. Skipped because RAM is low. No Rust has changed.
Rerun all four before you trust anything.

## First steps for the next agent
1. `cd C:\Users\maxwe\tilth` and `git status --short --branch`.
2. Look for the background agents' output files in the newest folders under `C:\Users\maxwe\AppData\Local\Temp\claude\`. These are full transcripts. Do not read them whole. Read only the final report near the end, or skip them and check the files directly.
3. Rerun the four checks above.
4. Check `curl -s -o /dev/null -w "%{http_code}" http://localhost:1420/`. It returned 200 at handoff. Use `localhost`, not `127.0.0.1`.
5. Review the part 2 work yourself against its done-when, then review `proto-shots/s1-*.png` with the Read tool.
6. Ask the owner the open decisions below before writing any shell code into `src/`.

## Open decisions for the owner
1. **Commit the uncommitted work?** The plan was three commits: round 2 look; world generator; app port and part 2. Use `git -c user.name=sussyswimmer -c user.email=<his Gmail, from the memory note>`. The spec says any new dependency needs its reason in the commit message. None has been added.
2. **Adopt the Grok or Slack shell?** Which lean: Grok's calm or Slack's density. Approving it changes spec sections 2.8, 2.11 and 2.12, and P2's scope.
3. **Did he look at round 2?** He had not as of 12:00. Show him `proto-shots/r2-final.png` and `r2-flowers.png` or the running app.
4. **Spec section 7 A, B, C** are still open. Defaults apply until he answers.
5. **Mac.** This PC cannot check the Mac look. Mac checks belong to phase P8 and need his MacBook.

## Rules
- Tilth is in phase P1. Do not start P2 until P1's done-when is met and checked.
- Routing: Fable for design and the visual build, Opus for spec and tradeoff calls, Sonnet or Haiku for bug review, tests and mechanical edits. Pass `model` and `effort` on every delegated call.
- Do not trust a subagent's report without rerunning its check yourself.
- Strict TypeScript. No `any` without a one-line reason. No new dependencies without a reason in the commit message. Preact is in the spec but is NOT installed.
- No `Math.random`. Randomness is seeded only.
- UI copy: plain and short, no em dashes, no emoji. Single-width glyphs only.
- No inline `<style>`, `style=` or inline `<script>`. Production CSP is `style-src 'self'`. Dev CSP allows inline, so it cannot catch a violation. Grep `dist/index.html` after each build.
- Never log or store raw window titles or URLs.
- Do not commit or push unless the owner asks.

## Machine notes
- RAM is tight. 2.5 GB free at handoff, out of 15.8 GB. Check `(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1MB` before any browser, Tauri or cargo run. Do not run `npm run check` or cargo while low.
- `python` is the Windows Store stub. Use `py -3`.
- Git Bash rewrites leading-slash arguments. Pass full URLs or set `MSYS_NO_PATHCONV=1`.
- Vite dev server is on port 1420. It was started by an earlier session (pid 27980). Do not stop it unless you started it. It answers on `localhost` only.
- The owner has a browser tab on `http://localhost:1420/`, which I opened earlier. It hot-reloads as files change.
- `npm run tauri dev` shows the old P0 line art. Do not judge the look from it.

## File map (Tilth)
- `src/main.ts`: entry point. Flags: `?fps ?grow ?yaw ?zoom ?hour`. Pause button, drag and wheel.
- `src/render/camera.ts`: `Rig`, with `zoomTo`, `turn`, `fit`, `aim`.
- `src/render/garden.ts`: `buildMesh(things)`, plus the island, tree, flowers and specks builders.
- `src/render/raster.ts`: `Raster`, with `render(cam, grow, time)` and `paint(ctx, ox, oy, sky)`.
- `src/render/sky.ts`: `buildSky(hour, ...)`, `isNight`.
- `src/render/terrain.ts`: new. Part 2 most likely. Read it before relying on it.
- `src/world/world.ts`: `plotAt`, `plotsInRect`, `plotCount`, `worldRadius`, `newSeed`, `SPECIES`.
- `scripts/check-sprites.ts`, `scripts/check-world.ts`: the check gates.
- `assets/catalog/demo.json`: placeholder data. Removed in P2.
- `design/shell/`: shell prototype. Not in the build.
- `proto-shots/`: screenshots, gitignored.
