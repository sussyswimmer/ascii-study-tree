# Tilth in Blood

Tilth rebuilt in [Blood](https://github.com/anomalyco/blood) 0.0.30: one native program, no web view, no Tauri, no IPC. The Tauri app in the rest of this repo is
untouched and stays the reference. `../CLAUDE.md` is the product spec; this file says how the Blood version is laid out and the rules for working on it.

## Layout

| Package | Holds | Comes from |
|---|---|---|
| `pkg/base` | hashes, seeded streams, vectors, hex colours, local time zones and dates, the tests' yardstick | `world.ts`, `vec.ts`, `streak.rs`, `yardstick.ts` |
| `pkg/assets` | the catalogues, seeds and migrations as constants. `gen.blood` is written by `tools/embed` (`blood run embed.main` in this folder) | `../assets`, `../src-tauri/migrations` |
| `pkg/rules` | every rule that needs no clock, disk or window, and the data contract (`types.blood`) | `src/state/*`, `src/ui/*-rules.ts`, the pure Rust modules |
| `pkg/scene` | the garden as meshes and glyphs, filled into pixel buffers; the charts; the shared types (`types.blood`) | `src/render`, `src/world` |
| `pkg/store` | the garden on disk, on `bsqlite` | `db.rs`, `db_p5.rs`, `import.rs`, `backup.rs`, `seen.rs`, `stats.rs` |
| `pkg/desk` | what Blood's window package does not do: app in front, idle time, X11 hotkeys, tray, launch at login, notifications, list of apps | `tracker.rs`, `mac.rs`, `hotkeys.rs`, `tray.rs`, `notify.rs`, `apps.rs`, `desktop.rs` |
| `app` | the windows, the shell, the panels and the frame loop | `main.ts`, `src/ui`, `widget.tsx`, `overlay.ts`, `commands.rs` |
| `tools/vectors` | Node scripts that run the TypeScript modules and write golden vectors | |
| `packaging` | what makes the Windows installer, the Mac disk image and the Linux archive, and what tries them on GitHub | |

There is one process, so each rule that had a TypeScript and a Rust twin exists once here, and the dev store is gone. Where the twins differ, Rust decides for the
store and TypeScript for what is on screen.

- One namespace per file: `pkg/rules/streak.blood` is `namespace rules.streak`, its tests are `streak_tests.blood` in the same namespace. Helpers are private to their
  namespace, so files never clash. Only `types.blood` files use the bare package namespace.
- Nothing in `rules` or `scene` needs an effect, but for `raster.share_all` and `raster.share_paint`, which ask for `std.tasks.Tasks`. Times come in as Unix ms and a `base.zone.Zone`.
- Meshes are drawn by streaming: `raster.begin(...)`, `raster.draw(mesh, showing)` for each, then `raster.paint(...)`. The app's window shares a
  frame over up to four cores instead: `raster.share_all(hands, pal, pieces)` takes the same meshes as a list and `raster.share_paint(hands, ...)` paints them. Each hand
  draws a run of the meshes into samples of its own, and the samples are laid together in the meshes' order, so the picture is the same to the pixel
  (`raster_hands_tests.blood`). `app/garden_draw.blood` has both ways over one body of code.
- There are no globals: builders take `mut pal: scene.Palette`.
- The palette, the glyph masks and the pixel buffer belong to the app's garden; `scene` fills them and opens no window.

## Golden vectors

Code is held to the original, not to memory. A script `tools/vectors/<module>.ts` imports the real TypeScript module (Node runs `.ts` as it is), calls it over a spread of
inputs, edges included, and writes `pkg/<package>/vectors/<module>.json`. A Blood test reads that file (path relative to `blood/`, where tests run) and compares: whole numbers
and text exactly, floats to 1e-9 in maths and 1e-5 where the original stores f32. Keep each file under 200 KB: for a big mesh store its counts, a checksum of rounded values and a
few dozen sampled vertices. The shared fixtures in `../scripts/fixtures` and `../src-tauri/tests/fixtures` are read where they are. Port the intent of every check in
`../scripts/check-*.ts` and every Rust test of the module as well.

## Blood in practice (0.0.30)

Ask the tools first: `blood guide <topic>`, `blood map --sig 'ui.View.row*'`, `blood show SYM`. Sources to read and grep: a clone of github.com/anomalyco/blood (`std/`, `pkg/`, `docs/guide/`,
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
- A `const` cannot be a slice (`const X: [i64] = [..]`): write a `fn` that gives a `Vec`. `try` on a call that cannot fail is an error, and `strip_prefix` fails when the prefix is not there: `(try t.strip_prefix("a")).ok()`.
- A parameter without `move` cannot be given away, whole or in part: write `move p: T`, or `.clone()` what is kept. To take a list out of a struct, `std.mem.take(mut s.events)`.
- Counting down in `0..n` goes below zero in u64 and traps: `i.to_i64() - 119`, not `(i - 119).to_i64()`.
- Loop elements are borrowed: `.clone()` before storing one. `s[a..b].clone()` is an owned `str`. `Vec.remove`, `pop` and `insert` can fail; `retain` cannot. `Map` has `insert` and `get_view`.
- `std.json.decode` fails with `std.json.Bad` and `std.Malformed`. JSON `null` is refused for an `f64`.
- Bounds and overflow trap in release too. Test odd and tiny sizes.
- A package may not `provide { std.sys.Host }`; only `main` may. Tests use `std.sys.MemFs`, `std.sys.Env.Fixed(map)` and a `priv layer Made: std.sys.Clock { ... }`.
- A test file shares its source's namespace, so a helper named like a function there is a duplicate. `blood test -k` matches the start of a test's name. A passing test is cached; `BLOOD_NO_VERDICT_CACHE=1` runs it again.
- A limit in milliseconds is multiplied by `base.yardstick.slowness_now()`, because the machines that run the tests differ and are shared. `std.perf.now_ns()` reads the clock.
- A socket's file needs a short name (103 letters on a Mac), so a test that makes one does it in a folder under `/tmp`.
- The tests run on Linux, macOS and Windows in CI. A path joined with `std.path.host_flavor()` has `\` on Windows, so a test builds the path it wants the same way, and what differs by system is an argument (`mac: bool`), not a look at `std.os.target()` inside the function under test.
- `blood lint` and `blood map` load the whole workspace, so one file that does not parse stops them. `check` and `test` on a package's path need only that package and what it uses. If a neighbour's file is broken, wait and try again, or copy the packages you need to a scratch workspace.
- SQLite is `bsqlite`: no `WITH RECURSIVE`, `VACUUM INTO`, `ATTACH`, `json_group_*` or expression indexes.

### The window package (`ui`)

- A styled container does not stop the pointer: put `v.on_input` returning `.Take` after its closing brace, and let the wheel pass or a `v.scroll` inside stops scrolling.
- Borders take no room in the layout: add 1 to the paddings. Tab reaches only controls that are drawn; `app.kit.panel_reveal` scrolls to the focused one.
- `v.key` shortcuts work with a button focused, not with a field. `draw` must be pure. State changed outside a `Scene` is not redrawn in tests.
- Names can be in any script, and Tilth's typefaces hold Latin, Greek and Cyrillic alone. Anything a person typed is written with `app.faces.write`, `write_box` or `write_name`
  and measured with `app.faces.width`, in a style from `app.faces.styled` or `of`. On Linux that takes an installed typeface of the name's script, since ui writes a run in one
  typeface, and a name in several scripts is a row of runs (`app.order.parted`), broken at the `room` it is given; Windows and a Mac find theirs by themselves. `app.order` puts a name with Arabic or Hebrew in the order ui needs. Without a typeface for a script its letters are boxes.
- The garden and the charts are pixels of Tilth's own, so there `desk.words` has the system draw a run into a mask, and `scene.ink` lays it into its cells by its measured size.
- How a screen is written is shown by `app/gallery.blood`, and how it asks for things by the next section.

## The screens and the loop (`app`)

`app/main.blood` only hands things on. Each screen is a file of its own with a namespace of its own (`app.inbox`, `app.rulebook`, `app.composer` ...) and holds its state in the one field of `State` that has its name. A screen has:

- `State` with `State.new()`, and `Msg`, its own messages. `app.Msg` wraps them in the variant with its name.
- `draw(s: app.State, mut v)`, and `draw_over` for what lies over everything else (menus, dialogs). Drawing is pure.
- `on(mut s, m, mut cmds)` with its own messages, `opened(mut s, mut cmds)` when its card opens, `answer(mut s, tag, a, mut cmds)` with what came of what it asked for, `news(mut s, n, mut cmds)` with what happened of its own accord.

A screen may read all of `app.State` and write only its own field, and the few shared ones its text names (`panel`). It reads and changes nothing outside the window: it calls `s.ask(.Inbox, "plant", .Resolve { ... })` and the answer comes to its `answer` with the same tag, as `.Good(Got)` or `.Bad(words)`, words ready to be shown. All that can be asked for, and all the news, is in `app/seam.blood`.

`app/work.blood` is the one place that holds the store, the tracker, the link lock and the desktop. `app/loop.blood` runs it between the turns of the window loop: it takes the asks, does each, puts the garden as it then stands into the state, hands back the answers, then tells the news. So by the time an answer arrives, `s.read` (the garden as the store reads it) and the rest of the state are up to date. Nothing that takes long may happen there, because the window waits for it.
Its parts: `keeper.blood` is the open garden and the clock that drives a session without the tracker, `work_garden.blood` the asks about it, `work_track.blood` the look every 5 s, `work_desk.blood` all that is about windows and the system, and `slow.blood` the thread for the list of apps, a file for Downloads, an import and a recovery. The file dialog is the system's on Windows and a Mac (`pkg/desk`), which says when it is closed; on Linux it is a program of the desktop's, and that thread waits for it. The garden goes to that thread and back with the job, so nobody else can touch it meanwhile.

### The sample

`app/sample.blood` is a made-up garden that answers every ask as the store would, in memory. It is how a screen is built and looked at, and its data never mixes with a real garden.

- To look: `tilth --sample --open=stats` (`inbox`, `stats`, `collection`, `rules`, `settings`, `subject`). `--sample=session`, `tracked`, `visitor`, `link`, `lockin`, `new`, `recovery`, `recovery-busy`, `recovery-newer`, `mac` and `met` show a moment of its own. `--still` pauses motion. In a session a minute of study goes by every 5 s.
- To try it on a garden of your own: `--data=<folder>` keeps the garden, its backups and its lock in that folder, `--clock-step=<minutes a second>` makes time run, and `--do=<file>` carries out asks, one a line, and prints each answer and every piece of news (the lines it knows are in `app/script.blood`).
- To test: `let (s, w) = app.sample.stage(.Inbox)` gives a state with the sample in it and that card open and answered, at noon on 23 December 2026, UTC. Send a message with `app.on(mut s, .Inbox(..), mut cmds)`, then `w.settle(mut s)` answers what was asked for and tells the news.
- It is shared. Add to it if a screen needs more; do not change what is there, because other screens' tests read it.

Tests draw a screen with `ui.Scene` as `app/main_tests.blood` does, send it messages, look at `s.take_asks()`, and give it answers made by hand.

## The store

`pkg/store` opens the garden's file and holds every rule that touches it. `types.blood` has `store.Store`, `schema.blood` opens and migrates, `rows.blood`, `days.blood`, `live.blood` and `settings.blood` are what the commands are built from, `read.blood` gives the garden.

- A command is `pub fn name(mut s: store.Store, .., now: i64) -> T needs { std.sys.Fs } fails { rules.names.Refused }`. The time is always passed in, and a local day is `s.zone.day(now)`.
- A function whose name ends in `_tx` writes and belongs inside a transaction. Transactions do not nest, so only the command opens one:

```blood
pub fn rename(mut s: store.Store, id: str, name: str, now: i64) needs { std.sys.Fs } fails { rules.names.Refused } {
    let clean = rules.names.clean_name(name)?
    s.write(|mut w: store.Store| {
        if !store.rows.section_is_live(mut w, id)? { fail store.refused(store.GONE_SECTION) }
        w.run("UPDATE sections SET name = ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1", [store.text(id), store.text(clean), store.int(now), store.text(w.device_id)])?
        w.tell(.Edited)
    })?
}
```

- The closure ends each call with `?`, and so does `write` itself. When it fails, the rows, `s.memory` (the open session) and the events told inside it are all as they were.
- Read with `s.rows(sql, params)?`, then `rows.text(i, 0)?`, `int`, `flag`, `opt_text`, `opt_int`; `s.number` gives one number and `s.present` says whether a row is there. Values go in with `store.text`, `int`, `flag`, `opt_text`, `opt_int`, never inside the SQL.
- There is one error type, `rules.names.Refused { message }`, and its message is the sentence the user sees: `fail store.refused(store.BUSY)`. The sentences used in more than one file are constants in `types.blood`.
- News for the app is `s.tell(event)`; the app takes it with `store.take_events(mut s)`. After a credit call `store.live.tell_credited(mut s, done)`, and after a change to the inbox `store.rows.inbox_changed(mut s, before)`.
- The open session in memory is `s.memory.live`. Begin with `store.live.pick_up(mut s)?`, which makes sure of it after a restart. To change it, take it with `take_live` and put it back.
- A test opens a garden with `let s = store.schema.open_in_memory(base.zone.Zone.utc(), T0)?` and then `defer store.Store.close(move s)`, inside `provide { std.sys.Host }`. `s.set_zone(base.zone.Zone.fixed(19800))` moves it, and `s.next_ids = ["a", "b"]` names the next ids, which fixes what a session plants.

## Rules for everyone working here

- Write only your own files. Never change, move or delete anything outside `blood/`, nor another module's files; if a shared type is wrong, say so in your report (adding a field with a default is fine).
- Never run git. Never delete with a wildcard. Scratch work goes in a fresh `mktemp -d` folder.
- Set `BLOOD_JOBS=2`. Run `blood test <your path> -k <name>` and keep output short (`| tail -30`). Another module may be broken while its author works; that does not stop yours.
- Every ported module has tests against the original's output. Report what you ran and what it said. Never weaken a test to pass; a real difference from the original is reported.
- Comments say what the code is for, in plain short sentences. No em dashes, no emoji, no history ("ported from", "now uses"). Nothing personal in the code.
- A window title or an address never leaves the code that reads it: never stored, logged, or put in an error.
