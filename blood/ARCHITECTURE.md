# Tilth in Blood

Tilth rebuilt in [Blood](https://github.com/anomalyco/blood) 0.0.30: one native program, no web view, no Tauri, no IPC. The Tauri app in the rest of this repo is
untouched and stays the reference. `../CLAUDE.md` is the product spec; this file says how the Blood version is laid out and the rules for working on it.

## Layout

| Package | Holds | Comes from |
|---|---|---|
| `pkg/base` | hashes, seeded streams, vectors, hex colours, local time zones and dates | `world.ts`, `vec.ts`, `streak.rs` |
| `pkg/assets` | the catalogues, seeds and migrations as constants. `gen.blood` is written by `tools/embed` (`blood run embed.main` in this folder) | `../assets`, `../src-tauri/migrations` |
| `pkg/rules` | every rule that needs no clock, disk or window, and the data contract (`types.blood`) | `src/state/*`, `src/ui/*-rules.ts`, the pure Rust modules |
| `pkg/scene` | the garden as meshes and glyphs, filled into pixel buffers; the charts; the shared types (`types.blood`) | `src/render`, `src/world` |
| `pkg/store` | the garden on disk, on `bsqlite` | `db.rs`, `db_p5.rs`, `import.rs`, `backup.rs`, `seen.rs`, `stats.rs` |
| `pkg/desk` | what Blood's window package does not do: app in front, idle time, X11 hotkeys, tray, launch at login, notifications, list of apps | `tracker.rs`, `mac.rs`, `hotkeys.rs`, `tray.rs`, `notify.rs`, `apps.rs`, `desktop.rs` |
| `app` | the windows, the shell, the panels and the frame loop | `main.ts`, `src/ui`, `widget.tsx`, `overlay.ts`, `commands.rs` |
| `tools/vectors` | Node scripts that run the TypeScript modules and write golden vectors | |

There is one process, so each rule that had a TypeScript and a Rust twin exists once here, and the dev store is gone. Where the twins differ, Rust decides for the
store and TypeScript for what is on screen.

- One namespace per file: `pkg/rules/streak.blood` is `namespace rules.streak`, its tests are `streak_tests.blood` in the same namespace. Helpers are private to their
  namespace, so files never clash. Only `types.blood` files use the bare package namespace.
- Nothing in `rules` or `scene` needs an effect. Times come in as Unix ms and a `base.zone.Zone`.
- Meshes are drawn by streaming: `raster.begin(...)`, `raster.draw(mesh, showing)` for each, then `raster.paint(...)`. No list of borrowed meshes is kept.
- There are no globals: builders take `mut pal: scene.Palette`.
- The palette, the glyph masks and the pixel buffer belong to the app's garden; `scene` fills them and opens no window.

## Golden vectors

Code is held to the original, not to memory. A script `tools/vectors/<module>.ts` imports the real TypeScript module (Node runs `.ts` as it is), calls it over a spread of
inputs, edges included, and writes `pkg/<package>/vectors/<module>.json`. A Blood test reads that file (path relative to `blood/`, where tests run) and compares: whole numbers
and text exactly, floats to 1e-9 in maths and 1e-5 where the original stores f32. Keep each file under 200 KB: for a big mesh store its counts, a checksum of rounded values and a
few dozen sampled vertices. The shared fixtures in `../scripts/fixtures` and `../src-tauri/tests/fixtures` are read where they are. Port the intent of every check in
`../scripts/check-*.ts` and every Rust test of the module as well.

## Blood in practice (0.0.30)

Ask the tools first: `blood guide <topic>`, `blood map --sig 'ui.View.row*'`, `blood show SYM`. Sources to read and grep: `/home/user/anomalyco/blood` (`std/`, `pkg/`, `docs/guide/`,
`skills/blood/references/{errors,language,packages,traps}.md`), a little newer than 0.0.30.

- No imports: names are qualified. `let` can be reassigned. Parameters borrow; `mut x` and `move x` are written at the call too (a dot call supplies `mut` by itself).
- Return type, then `needs { }`, then `fails { }`. `f()?`, `f() ?? v`. `try { } catch { E { .. } => v, _ => ? }`.
- `.Some(x)` and `.None` in expressions; `if x is .Some(v) { }`; `let .Some(v) = x else { return }`.
- `for i in 0..n`, `for x in v`, `for x in mut v`. Maps: `m.for_each`, `keys_view`. `v[i]`, not `v.get(i)` (that clones and can fail). No `first`, `last` or `iter`.
- `let b: [u8] = text` reads a string's bytes. `for c: u32 in text.chars()`. `let t: view str = s[a..b]`. `std.text.trim`, `lower`, `split_*`.
- Numbers never convert by themselves: `.to_f64()`, `.to_u32()`. Overflow traps in release too; hashes need `@overflow(wrap)` or `wrapping_add`. `x.sin()`, `.sqrt()`, `.floor()`, `.hypot(y)`, `.pow(y)`, `std.f64.TAU`.
- `@derive(Copy, Eq, Show)` on plain values. No `@derive(Clone)`. Recursive types go through `Vec` or `Box`.
- Strings: `"$x (${e})"`, `"""` blocks, `r#"raw"#`. Comments are `//` and `///` only. No semicolons at line ends. `test`, `region`, `recur` are reserved.
- Parenthesise a closure in the header of `if`, `while`, `for` or `match`. Closures that are stored must capture nothing.
- JSON: `@derive(std.Json)` with `std.json.decode<T>(text)` and `encode`; `std.json.Value` keeps member order.
- Write text with `std.sys.Fs.write(path, std.bytes.of_str(text))?`. Print with `std.sys.Stdio.write_out`. Debug with `dbg(x)`.
- Numbers in lists and loops need a type on the first one: `[0.0f64, 1.0]`, `for i: i64 in 0..n`, `let x: f64 = 0.0`. `0..n` alone counts in u64. Integers have no `.min`, `.max` or `.clamp`: `std.num.min(a, b)`.
- `"${x}"` interpolates and `$$` is a dollar. `assert` takes no message; `std.test.assert_eq(label, got, want)` does. `??` binds looser than `==` and `<`: add parentheses.
- A list literal is a fixed array unless its place says `Vec<T>`. Struct updates put the base last: `.{ len: x, ..old }`. One statement a line. `move`, `match`, `region` are keywords, so no field or local has those names, and a local named `rules`, `base` or `scene` hides the package.
- A closure that captures cannot be kept in a `let`, only passed. Write a `priv fn` for the rest. A closure given to a `mut b` method cannot touch `b`.
- Loop elements are borrowed: `.clone()` before storing one. `s[a..b].clone()` is an owned `str`. `Vec.remove`, `pop` and `insert` can fail; `retain` cannot. `Map` has `insert` and `get_view`.
- `std.json.decode` fails with `std.json.Bad` and `std.Malformed`. JSON `null` is refused for an `f64`.
- Bounds and overflow trap in release too. Test odd and tiny sizes.
- A package may not `provide { std.sys.Host }`; only `main` may. Tests use `std.sys.MemFs`, `std.sys.Env.Fixed(map)` and a `priv layer Made: std.sys.Clock { ... }`.
- A test file shares its source's namespace, so a helper named like a function there is a duplicate. `blood test -k` matches the start of a test's name. A passing test is cached; `BLOOD_NO_VERDICT_CACHE=1` runs it again.
- `blood lint` and `blood map` load the whole workspace, so one file that does not parse stops them. `check` and `test` on a package's path need only that package and what it uses. If a neighbour's file is broken, wait and try again, or copy the packages you need to a scratch workspace.
- SQLite is `bsqlite`: no `WITH RECURSIVE`, `VACUUM INTO`, `ATTACH`, `json_group_*` or expression indexes.

### The window package (`ui`)

- A styled container does not stop the pointer: put `v.on_input` returning `.Take` after its closing brace, and let the wheel pass or a `v.scroll` inside stops scrolling.
- Borders take no room in the layout: add 1 to the paddings. Tab reaches only controls that are drawn; `app.kit.panel_reveal` scrolls to the focused one.
- `v.key` shortcuts work with a button focused, not with a field. `draw` must be pure. State changed outside a `Scene` is not redrawn in tests.
- CJK and Arabic letters need a system font that holds them.
- How to add a screen is written at the top of `app/gallery.blood`.

## Rules for everyone working here

- Write only your own files. Never change, move or delete anything outside `blood/`, nor another module's files; if a shared type is wrong, say so in your report (adding a field with a default is fine).
- Never run git. Never delete with a wildcard. Scratch work goes in a fresh `mktemp -d` folder.
- Set `BLOOD_JOBS=2`. Run `blood test <your path> -k <name>` and keep output short (`| tail -30`). Another module may be broken while its author works; that does not stop yours.
- Every ported module has tests against the original's output. Report what you ran and what it said. Never weaken a test to pass; a real difference from the original is reported.
- Comments say what the code is for, in plain short sentences. No em dashes, no emoji, no history ("ported from", "now uses"). Nothing personal in the code.
- A window title or an address never leaves the code that reads it: never stored, logged, or put in an error.
