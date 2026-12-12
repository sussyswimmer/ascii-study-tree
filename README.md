# Tilth

Tilth is a desktop app where a garden drawn in ASCII grows only while you study. One tree gains a branch for each subject, and rare plants and small animals appear around it.

## Run

```bash
npm install
npm run tauri dev   # run the app
npm run check       # typecheck, sprite check, TypeScript tests, clippy, cargo test
```

Needs Node 22.18 or newer, Rust (MSVC toolchain on Windows) and WebView2. `CLAUDE.md` holds the full spec, the build phases and the project rules.
