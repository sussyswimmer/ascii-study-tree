# Changelog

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
