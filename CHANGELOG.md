# Changelog

## Lucky visitors: rules and preview

Asked for by the owner on 2026-12-24 (spec 2.14, decision 39). The rules and the look are here; real study time is not, because sessions (P2), plants and the Collection (P4) do not exist yet.

Present:
- `assets/catalog/visitors.json`: gold hare at 2 h (luck x2), silver fox at 3 h (x3), white stag at 4 h (x4), each for 3 plants or 24 hours. The Rust and the TypeScript side both read it.
- `src-tauri/src/growth.rs` (pure, 10 tests): the length of a stretch with breaks of up to 10 minutes allowed, which visitor comes and how long it stays, the rarity weights, and rarity and species rolls fixed by the session id. Luck can only keep a roll or better it, never lifts the limit of 2 epics a week and never gives a legendary. Nothing in the app calls it yet.
- `src/render/garden.ts`: the three animals as meshes on the lawn in front of the trunk. Each springs up on its own clock (`Mesh.grow`). The other meshes are unchanged.
- `src/main.ts`: `?run=118` stands in for the focused minutes of a stretch and ticks on in real time. It shows the progress bar, the arrival with a ripple and an announcement, and the luck. Without the flag nothing of this shows.

Try it: `?run=119.9` for the hare, `?run=179.9` for the fox, `?run=239.9` for the stag.

Verified on Linux in headless Chromium (2026-12-24): the full `npm run check` and `npm run build` pass; live arrivals of all three, reduced motion, Pause, Replay, a hidden window and 760x520 behave. A frame's work stays between 5 and 6 ms on the island. Not run on Windows or in the Tauri window.

Known limits:
- From the home view the hare reads as a gold figure with tall ears and only becomes plainly a hare closer in. The front row of flowers hides the animals' feet, and from behind the tree the trunk hides the animal.
- The visitors stand still apart from a sway. Roaming comes with the other animals in P4.

## P1 Renderer

Present:
- Dense shaded 3D ASCII on black (spec 2.9, 3.4). The P0 glyph-grid renderer (`src/render/grid.ts`, `glyphs.ts`, `sprites.ts`, `scene.ts`), the Paper theme, `proto.html` and `src/proto/` are gone.
- `src/render/garden.ts` builds triangle meshes for the island, the placeholder tree, the island's flowers, floating specks and each ground plot with its scenery trees, small things and flowers. There are eleven flower species, sized so their heads look about alike. Every vertex carries its colour tone, growth timing, baked shade and sway.
- `src/render/raster.ts`: software triangle rasteriser with a 2 x 2 sample depth buffer per cell, a key lamp that turns with the camera, screen-space shadows and rims, haze and a far fade to black. A 12-step glyph ramp is picked from JetBrains Mono by measured ink coverage, and every glyph takes its own colour. Cells are 6 x 12 CSS px, rounded to whole device pixels (the canvas's own backing size is believed when the window reports a pixel ratio it does not match), with a blurred, tinted glow layer behind, drawn at about a third strength.
- `src/render/sky.ts`: the sky fills empty cells from the real clock. Sun from 06:00 to 18:00, a shaded moon and stars at night, rebuilt every 15 s and when the window comes back.
- Sway: leaves and flowers move on a shared wind wave, phased by place so neighbours move together. The garden grows in over 7 s on opening, with a **Replay growth** button.
- **Pause motion** button (remembered between runs) and the OS reduced-motion setting: no sway, drift, intro, glide or ripple, and frames are drawn only when something changes. Frames are capped at 30 fps and stop while the window is hidden.
- World growth (`src/world/world.ts`, spec 2.13): one ground plot per 4 points in seeded rings around the tree, with no cap. The land is seeded country in regions (woodland, glade, scrub, meadow, clearing, rocky) with five kinds of scenery tree, eleven kinds of small thing, four landmarks and drifts of flowers. Plot `i` depends only on the garden's seed and `i`, so growth only adds plots. The seed is drawn once and kept in `localStorage` until `tree.seed` exists.
- `src/render/terrain.ts`: draws only the plots in view, at three levels of detail by distance, with a bounded mesh and tile cache and a per-frame build budget. A build starts only when its learned cost fits the budget; meanwhile a mesh already built at another detail stands in.
- `src/render/camera.ts` and `src/main.ts`: click glides the camera to what is drawn under the pointer with a ripple through the glyphs; drag turns; the wheel zooms; arrow keys pan and `Home` or **Back to the tree** recentres. With motion paused the view jumps and there is no ripple.
- `scripts/check-world.ts` (`npm run check:world`, part of `npm run check`) asserts determinism, append-only growth, a pinned land per seed, seed variety, culling against brute force, the growth curve, lookup speed, flower bounds, unbroken ground, the land's edge and the ecosystem. `scripts/check-camera.ts` (`npm run check:camera`) asserts that a pan and its opposite cancel, a glide ends on its goal and the travel limit holds.
- Dev flags in the address: `?fps`, `?grow`, `?yaw`, `?zoom`, `?hour`, `?points`, `?seed`, `?cell`, `?glow`.

Verified on macOS in Chrome (2026-12-14): the full `npm run check` passes, clippy and cargo test included. At 1100x720 (183 x 60 cells) a frame's work averages 6 ms with `?points=0`, 10 ms at 600 and 12 to 13 ms at 15000 and 100000, all at 30 fps. A scripted pan across a 100000-point garden holds 30 fps at 13 to 16 ms (worst 20 ms), with the heap between 71 and 93 MB. 760x520 renders at DPR 1, 1.25 and 2. Not yet measured on the Windows PC or in the Tauri window.

Notes for later phases:
- The point total comes from the `?points=` flag (default 0, the island alone) until P2 and P3 supply real points.
- The `localStorage` keys `tilth.seed` and `tilth.motion` move to `tree.seed` and the settings table in P2. The tree still takes its subjects and seed from `assets/catalog/demo.json`; in P2 the tree and the world should share `tree.seed`.
- `assets/sprites/` is no longer drawn. `check:sprites` keeps it valid until P4 decides whether species and animals are sprites or meshes.
- The goal rain (spec 2.9) is not built yet.

## P0 Scaffold

Present:
- Tauri 2 + Vite + TypeScript scaffold (window config: Tilth, 1100x720, min 760x520, centred).
- `scripts/gen-banners.py` generates `assets/banners/tilth.txt` (pyfiglet, dev-time only).
- `scripts/check-sprites.ts` validates widths, charset and colour masks (`npm run check:sprites`).
- `npm run check` runs typecheck, check:sprites, clippy and cargo test.
- Glyph-grid renderer: `src/render/grid.ts` (layered cell grid with a dirty-cell compositor), `src/render/glyphs.ts` (glyph atlas cache) and `src/render/sprites.ts` (sprite loader with colour masks, palettes in `assets/catalog/palettes.json`).
- Sprites for plants, animals and the sun and moon under `assets/sprites/`.
- Static Paper scene in `src/render/scene.ts`: header, sky with the sun or moon for the time of day, ground, a placeholder tree with one branch per subject and its label, base plants, one animal and the dock. All placeholder values (subjects, streak, plants, animal) come from `assets/catalog/demo.json`.
- The sun and moon keep a clear cell margin: no wood or leaf is drawn over them.
- JetBrains Mono is bundled in `assets/fonts/` (OFL licence included).
- `assets/seeds.json` placeholder (empty lists).

Verified: the Tauri window opened on Windows 11 and showed the scene at 1100x720.

Notes for later phases:
- The placeholder tree in `scene.ts` is replaced by `tree.ts` in P3. `tree.ts` must build the tree from seed and points only, independent of window size.
- `assets/catalog/demo.json` is removed in P2, when real subjects exist.
