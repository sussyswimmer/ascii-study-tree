# Changelog

## P3 Tree, renderer half (built before P2 at the owner's request)

Present:
- `src/render/tree.ts`: the study tree's skeleton from the garden's seed and each subject's points (spec 2.2). The trunk follows `min(10, 0.17 * sqrt(total points))` from a 0.45 sprout; each subject has one branch of `0.2 * sqrt(points)` that forks every 1.35 units, eases toward 8.5 past 6.5, and carries side branches and twigs. Pure, no I/O.
- Growth is continuous. Every random number is keyed by the seed, the subject's own key, the limb and the step, so a point of study only lengthens limbs and opens buds. Nothing moves, shrinks or disappears, a subject's branch does not depend on any other subject's points, and reordering subjects moves whole branches without reshaping them.
- A new garden's sprout carries a tuft of leaves that gives way as the first branch grows, so the first minutes of study never make the plant smaller.
- Leaves thin with neglect: density comes from a subject's last 7 days, falls after 1 and 2 idle days, and is bare twigs after 3. The wood never changes with it.
- `buildTree` in `src/render/garden.ts` skins the skeleton with bark, twigs and leaf clumps. Each limb draws from its own stream, so a rebuilt tree keeps its bark. The tree draws at most 7,000 leaves. Under that nothing is thinned; past it (about 16 subjects of 100 hours each) each subject with a branch may have an even share and a crown that asks for more is thinned to it, so a minute of study thins no other crown. The island, its flowers and its specks are vertex for vertex what they were.
- The app keeps the tree in parts (`TreeMeshes`: the trunk, one mesh per subject, the tuft) and rebuilds only those a tick changed. Once the trunk is full grown, in height and girth (about 73 hours in all), a point rebuilds the trunk and the studied subject alone: about 14 ms for 24 subjects of 100 hours each, against about 290 ms for the whole tree.
- Live growth: when points change the tree is rebuilt, the camera's framing follows its height, and the newest growth glints for 1.6 s once the tree has gained 0.13 units of wood. With motion paused the growth just appears.
- Branch labels (`src/render/labels.ts`, `raster.ts`): `[NAME]` above each subject's crown, written in the glyph grid in the subject's colour on a black plate. Labels keep off each other and the edges, hold still under the camera's drift, move smoothly as a crown grows and go when the tree fades out in the distance. Hovering shows the hours; a click keeps them showing until the Subject panel exists (P2). A visually hidden list gives screen readers the same names and hours.
- The tree now uses the garden's seed, so the tree and the land come from one seed.
- `scripts/check-tree.ts` (`npm run check:tree`, part of `npm run check`) asserts determinism, the growth curve, structure, continuity over single points, subject independence, layout for 1 to 30 subjects, edge cases, leaf density, newest growth, the mesh, the pinned island, the pinned tree of three seeds, label layout, speed, the tree in parts (joined, they are the whole mesh after every kind of change, and a point in an old garden rebuilds one subject) and the sprout. It runs in about 7 s. It was checked by sabotage: about 500 single-line changes to the tree, the labels and the mesh across four rounds, each caught except a few tuning changes that only the pinned shapes guard and three timing changes within the speed limits' slack.
- Dev flags: `?subjects=9`, `?leaf=0.1`, `?live=30`. `?points=` now also sets the tree's points, shared among the placeholder subjects.
- The goal rain (spec 2.9, `src/render/rain.ts`): a light rain of `'` for about 14 s, built up and died away, drops falling straight down at 24 to 36 rows a second in front of the garden and behind the labels. Pure and seeded, so each shower falls the same way every time; drops only come in at the top. Pause motion and reduced motion stop it. `?rain` starts a shower on opening until P2 knows the day's goal. `scripts/check-rain.ts` (`npm run check:rain`, part of `npm run check`) asserts it, and was checked by sabotage: drops appearing mid-air and drops falling too fast each fail it.
- `src/render/vec.ts` holds the vector helpers the meshes and the tree share. `assets/catalog/demo.json` keeps only the placeholder subjects.

Demo: `npm run dev`, then open `/?points=600&live=30` and watch the first branch grow, fork and glint; `/?rain` shows the goal rain; `/?points=60000&subjects=9` shows an old tree with nine subjects; `/?leaf=0.08` shows a neglected one.

Verified in Chromium on Linux (2026-12-19): the full `npm run check` passes. At 1100x720 with `?points=600&live=40` a frame's work averages 9 to 10 ms (worst 12) at 30 fps while the tree is rebuilt twice a second. The shape of 24 subjects at 100 hours each takes about 1 ms and the placeholder tree's mesh about 32 ms. Not yet run on the Windows PC or in the Tauri window.

Still owed by P3, waiting for P2: real points from sessions, leaf density from real days, multipliers, streaks, goals per weekday, and starting the rain when the day's goal is hit.

Known limits:
- The tree's growth is capped (spec decision 39, a default). Past about 40 hours in one subject it shows a change only every 10 hours or so, and past a few hundred hours none. Spec section 7 question D asks the owner whether to keep the cap.
- While the trunk still grows (under about 73 hours in all) a tick moves most branches' feet, so most of the tree is rebuilt: about 35 ms for four subjects, about one frame once a minute.
- The island's placeholder flowers stand taller than a young tree, so a tree under about 2 hours is hidden behind them from the home view.
- Subject colours repeat after eight subjects until the colour picker exists (P2).
- With many subjects on a small window some labels are left out; the most studied are kept.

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
