# CLAUDE.md: Tilth (ASCII study garden)

Working name: **Tilth**. A desktop app where a garden, drawn entirely in ASCII and box-drawing characters, grows only while you study. At its centre is one tree that slowly grows outward minute by minute; each subject you study is a branch. Rare coloured plants appear around its base and small animals roam nearby. Windows first, macOS second, one codebase. Built for anyone: users type in their own subjects. Public release later.

Inspiration: "Kudos Garden" (a Claude artifact). Kudos Garden plants a flower for every thank-you on a floating island. Tilth borrows these ideas from it: visible growth as the reward, rare flowers that are capped, a review list before imported items are planted, a "what's new" card when you come back, a short tour, pause motion, CSV export and a "recently removed" trash.

Decisions marked `[LOCKED]` came from the owner. Decisions marked `[DEFAULT]` stand until changed. Section 7 lists the few questions still open.

---

## 0. Setup (run once, in this repo)

```bash
# 1. Install the ASCII art skill for Claude Code
npx -y skills add infinition/LaRuche --skill ascii-art --agent claude-code

# 2. Scaffold Tauri 2 + Vite + TypeScript (vanilla-ts template)
npm create tauri-app@latest tilth -- --template vanilla-ts --manager npm
```

Windows prerequisites: Rust via rustup (MSVC toolchain), Node 22.18+ (the `.ts` scripts run on Node's built-in type stripping), Visual Studio Build Tools with "Desktop development with C++", WebView2 (already on Windows 11).
macOS prerequisites: Xcode Command Line Tools, Rust, Node 22.18+.

### How to use the ascii-art skill here
The skill is a toolkit for terminal and CLI banners. It is not a sprite engine. Use it for exactly three things:
1. **Banners**: generate the TILTH title and section headers with `pyfiglet` at build time (`scripts/gen-banners.py`), and commit the output as `.txt` assets. No Python at runtime.
2. **Charset rules**: single-width characters only. Box drawing (`┌ ┐ └ ┘ │ ─ ╭ ╮ ╰ ╯`), blocks (`░ ▒ ▓ █ ▄ ▀`) and shapes (`● ○ ◆ ◇ ★ ☆`) are allowed. **No emoji and no CJK** in the art, because double-width characters break alignment.
3. **Width discipline**: every line of a sprite has the same width, and banners are at most 60 columns. `npm run check:sprites` enforces this.
Ignore the skill's advice about `toilet` and ANSI colour. In Tilth, colour comes from the renderer's colour masks, never from escape codes.

---

## 1. Stack `[LOCKED]`

| Layer | Choice | Why |
|---|---|---|
| Shell | **Tauri 2** | One codebase for Windows and macOS, ~10 MB installers, Rust for OS hooks |
| UI | Vite + TypeScript (strict) + Preact for panels | Light. The garden and the charts are a custom canvas; panels are plain components |
| Renderer | Custom 2D canvas drawing a monospace glyph grid | A DOM `<pre>` cannot animate thousands of cells smoothly |
| Fonts | JetBrains Mono for the garden and the charts, IBM Plex Sans for the interface's running words (both OFL, bundled) | Full box-drawing and block coverage; a plain hand beside it in the panels, with Vietnamese |
| Storage | SQLite via `rusqlite` (feature `bundled`) in the app data dir, sync-ready schema | Local-first, works offline, and sync can be added later |
| OS tracking | `active-win-pos-rs` (active window app and title), `user-idle` (idle seconds; on a Mac `mac.rs` asks CoreGraphics, because the crate hears other users' sessions too); on Linux, `xcb` (already in the build through `active-win-pos-rs`) reads an X11 window's `WM_NAME` when the crate gives no title | Works on both platforms |
| Plugins | `tauri-plugin-autostart` (on Windows its own crate `auto-launch` is called directly, for this user only), `-notification`, `-global-shortcut`, `-window-state`, `-single-instance` (added in P2); tray via Tauri's `tray-icon` feature | Lets the app live in the tray and on the desktop; one copy runs at a time, so two can't share the database (on Linux the plugin needs D-Bus, so an OS lock on `tilth.lock` in the app data folder backs it up) |
| Browser link (2.16) | `tokio`, a direct dependency since the link lock and already in the build through Tauri | Reads and writes the unix socket or named pipe to the browser's side at the same time, which std cannot do on Windows |

Check current crate and plugin versions before adding them. Do not add any other dependency without saying why in the commit message. Do not add a chart library: charts are drawn in ASCII by `render/charts.ts`.

Rejected: Electron (installers over 150 MB and heavy at idle), separate WinUI and SwiftUI apps (two codebases), a terminal TUI (cannot live on the desktop or in the tray).

---

## 2. Product spec

### 2.1 Core loop
1. The user studies, either by pressing **Start focus** (a manual session) or with the tracker detecting study apps (an auto session).
2. While a session is **focused**, the tree grows: the trunk gains height and the branch for the session's subject gains length and leaves. A new cell of growth appears every few focused minutes, so the growth is visible while you study.
3. When a session ends and passes the minimum length, a **base plant** is planted around the foot of the tree. Its rarity and colour come from how well the session went.
4. Auto-detected sessions wait in a **Review inbox**. Nothing auto-detected grows the tree until the user confirms it.

### 2.2 The tree `[LOCKED: slow outward growth]`
- One central tree for the whole garden.
- **Trunk** height and thickness scale with total focused time: `height = min(H_max, a * sqrt(total_points))`. `[DEFAULT]` `a` is 0.17 and `H_max` is 10 units, reached near 58 total hours. Thickness is 0.08 of the height, up to 0.9. A new garden shows a sprout 0.45 high with one tuft of leaves. The tuft gives way as the first branch grows and is gone about 50 minutes into one subject, so the first minutes of study never make the plant smaller.
- **One branch per subject**, coloured with that subject's colour. Branches leave the trunk at heights set by the subject's order, alternating left and right; later subjects sit higher, and a lone subject's branch is the crown. Branch length is `b * sqrt(subject_points)`, and the branch forks every `k` cells. `[DEFAULT]` `b` is 0.2 and `k` is 1.35 units. Past 6.5 units (about 18 hours in one subject) a branch eases toward 8.5 and never passes it; its side branches grow to 2.5 and their twigs to 1.2, so a subject has at most 13 limbs.
- **Leaves** sit in clumps at branch tips, drawn through the glyph ramp like everything else (2.9). How dense they are depends on that subject's last 7 days of study: full at 2 hours or more in the week, thinner after 1 and 2 idle days. A subject left alone for 3 days or more thins to bare twigs. Nothing ever dies, and leaves come back once you study that subject again. Leaf density never changes the wood.
- The growth is **procedural and deterministic**: the same seed and the same points always draw the same tree. Store `tree.seed` and recompute the shape from points. Never store the drawing itself.
- The growth is **continuous**: every limb's line is fixed by the seed and the subject's own key, never by the subject's order or by another subject's points. A point of study only lengthens limbs and opens new buds; no limb moves, shrinks or disappears, and reordering subjects moves whole branches without reshaping them. `npm run check:tree` asserts this, and pins the shape of three seeds so a change to the tree has to be meant.
- The newest growth flashes once (a short highlight) when it appears: the limb that grew most in the studied subject, and any new limb, light up for 1.6 s each time the tree has gained 0.13 units of wood. With motion paused there is no flash.
- **The garden grows outward without limit.** Around the tree, new ground "plots" spread in rings, one plot for every 4 growth points, with no cap (2.13). Each plot is a piece of seeded country: turf and grass with trees, bushes, rocks and, now and then, a drift of flowers (2.13). The study tree stays the only tree that grows from study (decision 3).
- Each garden draws a random seed once, when it is made, and keeps it (`tree.seed` from P2; until then a `localStorage` key). Plot `i` depends only on the seed and `i`, so growth only ever adds plots: no plot already shown ever changes, and the same seed and points always give the same world.
- The camera opens framed on the island and the tree (fitted to the window's height, or its width when the window is narrow), with the island's front edge just above the composer and so every plant on it in sight, and drifts slowly from side to side. Glyph cells keep their size at every zoom: the view never shrinks to fit the world. Once the world is bigger than the window, the user travels across it (2.9), and the land fades out to black in the distance.
- Labels above each subject's crown show the subject name (`[ECON]`), written in the glyph grid in the subject's colour. They keep off each other and off the window's edges, a subject with no points has no label yet, and far from the tree the labels dim and go as the tree fades out. A label moves smoothly as its crown grows; it never leaps from one side of the crown to the other. Hovering shows hours; clicking opens the Subject panel (P2; until then a click keeps the hours showing). The same names and hours are in a list for screen readers.

### 2.3 Base plants and rarity `[LOCKED: variety, colour]`
Every completed session plants one plant around the base, chosen from a catalogue of at least 24 species, each with its own sprite and colour palette.

| Rarity | Examples | How to get one |
|---|---|---|
| Common | daisy, clover, tulip, grass tuft, mushroom | Any session of 10 minutes or more |
| Uncommon | bluebell, lavender, fern, sunflower | Better odds with an unbroken run of 25+ min |
| Rare | moonflower, fire lily, crystal fern, glow cap | Better odds with 60+ min unbroken |
| Epic | starbloom, aurora orchid, ember rose | Chance with 90+ min unbroken; at most 2 a week |
| Legendary | phoenix lily, glasswing sapling, comet vine | Only from milestones: a 30-day streak, or 100 and 250 total hours |

- Rarity is rolled from a weighted table that depends on the session. The roll is seeded by the session id, so it can be reproduced.
- The first time you get a species, it's announced and added to a **Collection** screen (an ASCII herbarium) where species you haven't found yet show as `???`.
- Plants are placed in slots around the base and arranged so they never cover the trunk.
- A lucky visitor makes rare, epic and undiscovered species likelier while it is here (2.15).
- How P4 plants `[DEFAULT, 2026-12-21]`:
  - **The catalogue** is `assets/catalog/species.json`, 24 species in catalogue order:
    - Common: daisy, clover, tulip, grass tuft, mushroom, buttercup.
    - Uncommon: bluebell, lavender, fern, sunflower, poppy, foxglove.
    - Rare: moonflower, fire lily, crystal fern, glow cap, frost iris.
    - Epic: starbloom, aurora orchid, ember rose, tide lotus.
    - Legendary: phoenix lily, glasswing sapling, comet vine.
    - Each species has an id, a name, a rarity and a weight among its rarity (1 unless changed).
  - **What plants**: a session plants one plant when it is planted (10 counted minutes or more): at Stop, or when the next launch closes it. Auto sessions (P5) plant when they are confirmed in the Review inbox. A discarded session plants nothing.
  - **The odds** come from the session's longest unbroken run. Until P5 that is the whole of a manual session's credited time.

    | Longest run | Common | Uncommon | Rare | Epic |
    |---|---|---|---|---|
    | under 25 min | 85% | 15% | 0 | 0 |
    | 25 to 59 min | 62% | 30% | 8% | 0 |
    | 60 to 89 min | 45% | 37% | 18% | 0 |
    | 90 min or more | 35% | 35% | 22% | 8% |

  - **At most 2 epics a week**, Monday to Sunday by the local date the plant was planted. A third epic roll that week plants a rare instead.
  - **The roll** is seeded by the session id, so it can be reproduced. `h` is the session id's UTF-8 bytes hashed with FNV-1a 32. The rarity comes from `hash32(h, 1) / 2^32` laid on the table's percentages in the order common, uncommon, rare, epic. The species comes from `hash32(h, 2) / 2^32` laid on the weights of that rarity's species, in catalogue order. `hash32` is the one in `world.ts`. Rust and the dev store give the same plant for the same session.
  - **Legendaries come only from milestones**, one species for each:
    - a streak of 30 days (the best streak reaching 30): phoenix lily;
    - 100 total hours: glasswing sapling;
    - 250 total hours: comet vine.

    A milestone reached and not yet planted is owed. The next planted session plants the first owed legendary, in that order, in place of its roll. Usually that is the session that reached the milestone. Nothing else is stored.
  - **Total hours**, for milestones and animals, is the counted focused time: the sum of `daily.focused_s`.
  - **A plant's slot** is the number of plants the garden had before it (0, 1, 2 and on), and is never reused. The renderer turns a slot into a place.
  - **Where a slot stands** (as built, `plants.ts`): the island's first 48 slots lie on a golden-angle spiral from 1.9 out from the trunk, at least 0.8 apart, clear of the lane between the opening camera and the trunk (so a young tree shows) and of the island's rim. Past the island, plants stand in beds of 19 (a middle and two rings, 0.9 apart), filled in slot order and spread on a spiral of their own with open turf between them. A place depends on its slot alone, so adding a plant never moves another. Heights rise with rarity (common 0.35 to 0.62 units, legendary 0.9 to 1.15). Rare, epic and legendary plants carry 4, 8 and 13 sparks in their own colours, close over the head. `[DEFAULT]`
  - **A species is found** the first time it is planted. That writes an `unlocks` row (`species`, its id), and Stop reports the plant with `isNew`, so it can be announced.
  - **Gardens from before P4**: sessions planted before P4 get their plants the first time P4 opens the garden, in the order they ended. They follow the same roll and the epic cap, but owe no legendaries.

### 2.4 Animals `[LOCKED: alive but not cluttered]`
- Animals roam around the tree. **At most 3 are on screen at once by default**, and the user can set this from 0 to 5.
- They unlock with total hours: snail at 1h, butterfly at 5h, rabbit at 10h, bird at 20h (it perches on branches), cat at 40h, fox at 75h, owl at 100h (night only).
- Behaviour: move slowly, stop often, sometimes sit under the tree. They never cover branch labels or the newest growth, and they run off when a session ends (a small celebration).
- They follow pause motion and the OS reduced-motion setting: when motion is paused, animals sit still.
- Lucky visitors (2.15) are not unlocked by hours. One counts toward the on-screen cap and takes the first place in it; with the cap at 0 it is not drawn, and its luck still works.
- How P4 shows plants `[DEFAULT, 2026-12-21]`:
  - **Collection** (rail and sidebar, after Garden): "Collection  <found> of 24", then one list per rarity, common to legendary, each with its own found count. A found species shows its name, how many are planted and the local date it was found. One not yet found shows only `???` (read out as "Not found yet"), and an unfound legendary says how to earn it: "A 30-day streak", "100 hours", "250 hours".
  - **Notes** under the top line, one at a time for 4.5 s each and read out as each shows: "Planted a clover.", or for the first of a species "New species: Moonflower. Rare." (from Stop or `tilth://planted`, once per plant); "A snail has come to the garden." for an animal unlocked since the last read of the garden (never on the first read; several at once make one note); and the goal's note. At most 3 wait; a plant's note goes straight after the one showing. A session the next launch closes plants without a note (the what's-new card, P7, will tell of it).
  - **Settings** has a Garden section: "Animals on screen", 0 to 5, with - and + steppers, a "Pause motion" switch and "Replay growth".
- How P4 unlocks animals `[DEFAULT, 2026-12-21]`: an animal unlocks the first time the total hours (2.3) reach its mark, in the same transaction as the credit that reached it. The unlock writes an `unlocks` row (`animal`, its id). The setting `animals.max` holds the on-screen cap, 0 to 5 (default 3). Decorations (2.5) came in P7b.
- How the animals behave, as built (`animals.ts`) `[DEFAULT, 2026-12-21]`:
  - **Choice**: the animals out are the unlocked ones, ranked by a hash of the garden's seed, up to the cap and in catalogue order. The owl only at night (18:00 to 06:00).
  - **Roaming**: each animal walks a chain of legs (move, then rest), each planned from the seed, its id and the leg's number, so the same garden and time give the same places at any frame rate. On the ground they keep inside the island, off the trunk and off every plant. They rest away from the branch labels, the newest growth and the floating composer.
  - **Perching**: the bird and the owl perch near a limb's outer end, on the bare wood just short of its pad of leaves, and only where the last drawn frame shows open air where they would sit. Before the first frame no perch counts. In a fully leafed tree few perches are open, so they are mostly on the ground and in the air.
  - **Size**: from afar an animal is drawn larger, so its longest side spans at least 7 rows, up to 3 times its size. Close up it is its own size. Only the drawing grows, never where it goes.
  - **Celebration**: when a session ends, the animals run a short way out from the trunk and come back.
  - **Pause**: with motion paused they stand still exactly where they are. An animal placed before the first frame was drawn is placed once more, with sight of the perches, in the first frames after opening.
  - **Marks** `[DEFAULT, 2026-12-23]`, so each can be named from the opening camera: snail with a gold coiled shell on a grey body, butterfly blue with a pale body, rabbit cream with pink ears and a white scut, bird red with a crest and black mask, cat a blue-grey tabby with a white bib, fox orange with a white-tipped brush carried up, owl tan with a pale face.

### 2.5 Growth rules
- 1 growth point = 1 focused minute.
- Multipliers: x1.25 during an unbroken run of 25+ min, x1.1 on a streak day. The combined multiplier never goes above x1.5. `[DEFAULT]`
- Luck (2.15) changes which plants come. It never changes growth points.
- A session counts only if it has at least 10 focused minutes. `[DEFAULT]`
- How P2 credits a manual session, until the tracker (P5) can tell focused time from idle `[DEFAULT, 2026-12-21]`:
  - Wall-clock time counts as focused. A gap between ticks of more than 2 minutes (the machine slept, the clock jumped) counts as 2 minutes at most and ends the unbroken run (3.5), and a clock set back counts nothing.
  - Nothing is credited before 10 focused minutes. At minute 10 the session gets 10 points at once, then 1 a minute. Points are never taken back.
  - A subject's points and the tree's total change together, in one transaction. The total never drops: deleting or archiving a subject leaves its wood on the trunk. Merging moves the points to the other subject.
  - At most one session is open. If the app quits during a session, the next launch closes it where its credited time ended: planted if it reached 10 minutes, discarded otherwise. Only one copy of the app runs at a time.
  - A subject's week (`minutes7d`, for leaf density) counts planted sessions, and the open manual one once it has passed 10 minutes. A detected session adds nothing until it is planted.
  - Names of sections and subjects are trimmed and hold 1 to 40 characters (Unicode scalar values) in any script. Control characters are refused, and so is a name with nothing visible in it.
  - A new subject takes the pigment that the fewest live subjects use.
- How P3 adds multipliers, goals and streaks `[DEFAULT, 2026-12-21]`:
  - **Days** are local calendar dates (`YYYY-MM-DD`). A credited minute belongs to the day on which it is credited. The 10 minutes a session is credited at once at minute 10 belong to that day too. The `daily` row for a day keeps its focused seconds (from counted sessions only, so an open session adds nothing to the day before its minute 10), the goal it had and whether it is a streak day. Every past day from the first day with counted time gets a row as soon as the app sees it has passed (and before any goal is changed), so it keeps the goal it had.
  - **Goals**: settings `goal.1` (Monday) to `goal.7` (Sunday), in whole minutes from 0 to 1440. The defaults are 120 Monday to Friday and 60 on Saturday and Sunday. A day's row keeps the goal it had, so changing a goal changes today and later days and never rewrites the past. A goal of 0 makes a rest day.
  - **A streak day** is a day whose focused time reaches its goal (above 0). Reaching it sends `tilth://goal` once that day, and the goal rain falls (none while motion is paused).
  - **The streak** counts streak days back from today. Today counts once it is a streak day, and until then it does not break the streak. A rest day neither counts nor breaks it. A missed past day breaks it, unless a freeze covers it: one a week (Monday to Sunday). A freeze is used up automatically on the first missed day of that week when there is a streak of at least 1 to save, and it keeps the streak without adding to it. A day the freeze covered that later becomes a streak day (an inbox session planted after it) gives the freeze back to its week. The best streak is the longest such run in the history.
  - **Multipliers**, for each credited minute of a session:
    - x1.25 from the 26th minute of an unbroken run. A manual session the wall clock drives is one unbroken run, but for the machine's sleep.
    - x1.1 once that day's goal is already met before the minute starts. The day's time before a minute counts other sessions and this session's own earlier minutes on that day, the ones in the 10 credited at once included: with a 2-minute goal on a fresh day, minutes 3 to 10 of the first session get x1.1.
    - Combined they never pass x1.5.
    - Points are worked out in thousandths, and a session's points are the whole part of its sum, so nothing rounds twice. The 10 minutes credited at once at minute 10 are weighed one by one, in order.
  - **Leaves** use each subject's real minutes for each of the last 7 days (the `leafDensity` rule of 2.2), each minute on the day it was credited, as in `daily` (kept per session and day in `session_days`, migration 003).
- Focus pauses when the user has been idle (no keyboard or mouse) for over 2 minutes, or when a blocklisted app or site is in front. Pausing never removes points. `[DEFAULT]`
- **Daily goal can be set separately for each weekday** in Settings (default 2h Monday to Friday, 1h on weekends). Hitting the goal makes it a streak day, and you get one streak freeze per week. `[LOCKED]`
- Milestones at every 10 total hours, from 10 to 250, unlock a decoration (bench, pond, lantern, fence) or an animal.
- How P7b builds decorations `[DEFAULT, 2026-12-24]`:
  - **The catalogue** is `assets/catalog/decorations.json`, in the order they are earned. The rabbit (10 h), bird (20 h), cat (40 h) and owl (100 h) take four of the marks. The others are: bench 30 h, lantern 50 h, fence 60 h, pond 70 h, birdbath 80 h, beehive 90 h, and from 110 h to 250 h one more lantern every 10 hours, until 16 stand around the garden. 250 h is also the last legendary's mark (2.3); nothing is earned by hours after it.
  - **Earning one** works as an animal does (2.4): the credit that brings the total hours to its mark writes its `unlocks` row (`decor`, its id) in the same transaction, once, and it is never taken back. A garden that already has the hours gets its decorations when it is next opened, at that time.
  - **Where it stands** depends on the garden's seed and its own id alone, so nothing ever moves when another is earned, a plant is planted or the land grows. No decoration touches the trunk, a plant's slot (island or bed), another decoration, or the land's scenery trees and larger things. None hides a young tree from the opening camera: whatever stands in the lane before the trunk lies flat.
  - **How it looks**: 3D meshes through the glyph renderer (decision 41), built from the `look` in the catalogue. They are quieter than earned plants of rare rarity and up, and never taller than a small part of the tree. A lantern glows from 18:00 to 06:00. A new one grows in and glints as a new plant does; with motion paused it simply appears.
  - **Animals** walk round decorations and never rest on them.
  - **Notes**: "New in the garden: a bench." Several at once make one note. The what's-new card lists them the same way. The Stats screen's Garden view lists the decorations beside the animals: here, or the hours they come at, the 16 lanterns as one line.
  - Tilth has no switch for them and no way to move them.
- How the decorations look and stand, as built `[DEFAULT, 2026-12-24]`:
  - **The belt**: the plants fill the island, so all but the pond stand on the land just past its rim, no further out than 7.45. The pond (1.8 by 0.86) lies in the turf before the trunk's foot, where a root may cross its far shore.
  - **Who stands where**, seen from the opening camera: the bench on one flank, the birdbath and the beehive on the other, a low post-and-rail fence round the back, and the 16 lanterns in a horseshoe outside it, filled from its two ends toward the back, left and right in turn. No lantern stands within 55 degrees of straight ahead, so none is before the plants.
  - **In a crowded garden** each takes the nearest clear place of its own. Where there is none, soft low growth (ferns, tall grass, wild flowers) may brush it; a tree or anything solid never does. About one garden in 280 brings a lantern forward along its own side. The fence leaves gaps where scenery stands and is 5 to 18 panels long.
  - **No place asks the camera**: the whole catalogue is laid out in its own order from the seed, whatever is earned, so a change to the view moves nothing. `check:decor` pins three gardens' places.
  - **Light**: dull wood, iron, stone and straw, dimmer than rare plants. At night only the lamps are lit; they throw no light on the ground. The sky is worked out every 15 s, so lamps change up to 15 s after 18:00 and 06:00. The bench, the birdbath and the beehive are cut out of the grass by a halo, as animals are.
  - **In Stats** the lanterns read "3 of 16, next at 130h", then "all 16 here".

### 2.6 Subjects and sections `[LOCKED: user-defined, sortable]`
- On first launch there are **no preset subjects**. Onboarding asks "What are you studying for?" and the user types their own subjects (free text, with a colour picked automatically and editable).
- Optional starter templates the user can apply or skip: IB, AP, A-Levels, SAT/ACT, University, Languages.
- Subjects belong to **sections** that the user creates (e.g. "IB", "SAT", "Hobbies"). Sections and the subjects inside them can be reordered by dragging. Each subject's place in the order sets where its branch sits on the trunk.
- Subjects can be renamed, recoloured, merged and archived. An archived subject's branch stays on the tree but stops growing.

### 2.7 Detection and lock-in
- Every 5 s the tracker samples the foreground app name, the window title and the idle seconds.
- Each sample is classed as `STUDY` (on the allowlist), `DISTRACT` (on the blocklist) or `NEUTRAL`.
- Allowlist seeds, all editable: **Google Docs, RevisionDojo, Google (Search, Classroom, Slides, Sheets)**. `[LOCKED]` Users add their own.
- Blocklist seeds: YouTube, Instagram, Discord (the app and its website), Reddit, X, Steam, game executables. `[DEFAULT]`
- YouTube counts as STUDY only when the video title matches a subject keyword rule. `[DEFAULT]`
- **Auto-sorting**: keyword rules on the window title map a session to a subject (e.g. `Mandarin|HSK` maps to Chinese B). If nothing matches, the session goes to "Unsorted" and the user sorts it in the Review inbox. Rules are edited per subject. `[LOCKED]`
- **Lock-in mode** `[DEFAULT, on during manual sessions]`: when a blocklisted app or site comes to the front during a session, Tilth puts an always-on-top ASCII overlay over it ("Your tree is waiting", the time left in the session, and buttons for **Back to work** and **Allow 5 min**). Every time this happens it is logged as a **blocked attempt** against that rule, so the Stats screen can show what was blocked. In a session locked to a link (2.16) the link decides what counts, not the rules.
- Browsers are detected from window titles, because every browser puts the page's title in its window's title. On a Mac that takes the Accessibility permission (2.8). Rules go by titles, never by addresses. The browser extension of the link lock (2.16) knows the exact page, for that lock alone; rules on exact URLs stay v2.
- **Privacy**: raw window titles and URLs are never stored. Only the id of the matched rule and the classification are kept. No telemetry.
- How P5 detects `[DEFAULT, 2026-12-21]` (decisions 43 and 44):
  - **Rules** (`rules` table; migration 005 adds `flag` and `sort`): a rule has a kind (`allow`, `block`, `map`), what it matches (`app` or `title`), a pattern, a label, a subject (map rules only) and enabled.
    - An allow rule may be flagged `manual`: it counts only in a manual session (Google Search, decision 43).
    - A block rule may be flagged `mapped`: it counts as study when a map rule matches the same title (YouTube, 2.7).
  - **Patterns**: alternatives separated by `|`, each trimmed and matched as a case-insensitive substring (Unicode lowercase) of the app name or the window title. Empty alternatives are ignored, and a pattern with none never matches. No regular expressions. The app name is the foreground process's executable name, lowercase, without its extension.
    - In a title rule, an alternative that begins with a dash and a space names a site ("- YouTube"). Spaced hyphens, en dashes and em dashes are then alike, and it also matches the site's own home page: the title's first part, up to the next spaced dash or bar, without a leading counter ("(3) ") or Edge's "and 3 more pages", is exactly the name. So "YouTube" and "(3) YouTube - Google Chrome" match, and "YouTube essay plan - Google Docs" does not. Nor does a search for the bare name, or a Google page or Wikipedia article called it ("youtube - Google Search"). A counter behind a Safari profile's name and its em dash is seen through too ("Personal — (3) YouTube").
    - A title alternative that begins with a slash and a space ("/ X") matches only where the page's title ends: after it may come only what a browser adds (its name, Chromium's words for a tab, Edge's "and 3 more pages" in any language, one profile's name). So "Home / X - Google Chrome" matches and "1 / x - Google Search" does not.
  - **Seeds** come from `assets/seeds.json`, inserted once (setting `rules.seeded`). A seed the user deletes never comes back.
    - Allow: Google Docs, RevisionDojo, Google Classroom, Google Slides, Google Sheets, Google Search (`manual`).
    - Block: YouTube (`mapped`), Instagram, Discord (the app), Discord website (its page in a browser), Reddit (its posts too), X, Steam. Game executables are left to the user, because no list of them holds.
    - A garden seeded before Discord website and Reddit's posts (`rules.seeded` "1") gets the two once, at its next launch or import, and is then "2". A Reddit rule the user edited, turned off or deleted stays as it is, and Discord website is not added if the user turned off or deleted the Discord rule, or has had a title rule of their own for it.
  - **A sample is classed** (pure: `classify.rs` and its TypeScript twin), given the rules, the idle threshold and whether a manual session is open:
    1. Idle for the threshold or longer (setting `idle.s`, default 120, 30 to 1800) is IDLE.
    2. The first enabled map rule that matches, in rule order, names the sample's subject.
    3. A block rule that matches makes it DISTRACT, unless the rule is `mapped` and a map rule matched: then it is STUDY.
    4. Otherwise an allow rule that matches makes it STUDY. A `manual` allow rule counts only in a manual session.
    5. Anything else is NEUTRAL.
  - **Time**: the tracker samples every 5 s. A sample stands for the seconds since the one before, 10 at most; a session's first sample (and the first after the clock hands a session to samples) stands for none. A gap over 30 s (sleep, a locked screen) counts nothing and ends the run. A manual session that samples drove ends at its Stop, and never before its last run.
  - **A manual session**:
    - STUDY and NEUTRAL time is focused, IDLE time is idle and DISTRACT time is distracted. Its subject is the one chosen at Start.
    - An unbroken run is focused time with no IDLE or DISTRACT sample and no sleep gap in it.
    - Crediting keeps P2 and P3 (nothing before 10 focused minutes, then 10 at once, then whole minutes at each tick).
    - A credited minute gets x1.25 when the run it ends in has passed 25 minutes at its end.
    - Without the tracker (setting `tracker.on` off, or the system gives no window) a manual session falls back to P2's wall-clock time.
  - **Runs** are written as they happen: the row is updated at each 60 s save, so a crash keeps them. `longest_run_s` is the longest. A sleep that starts with no run open is kept as a run of no length ended by `sleep`.
  - **Auto sessions** (`source = 'auto'`), with the tracker on and no session open:
    - A STUDY sample opens one, and each later STUDY sample adds to its focused time. Idle and distracted time are kept too.
    - It closes after 5 minutes with no STUDY sample, ending at the last one. Starting a manual session closes it at once, and a launch closes one left open the same way.
    - Its subject is the map subject with the most STUDY seconds (on a tie, the one seen first), or none ("Unsorted").
    - On closing: 10 focused minutes or more go to the Review inbox (`status = 'inbox'`); less is discarded. It credits nothing until it is planted.
  - **The Review inbox** (`resolve_inbox`):
    - **Plant** needs a live subject. It credits the session's focused minutes then, in time order, on the days they happened (from its runs). It applies the run bonus, and the goal bonus against what `daily` already holds for that day plus the session's earlier minutes. Then it plants a base plant (planted now) and says so with `tilth://planted`. A past day it lifts to its goal becomes a streak day; the goal event is for today only.
    - **Reassign** changes the subject and keeps it in the inbox.
    - **Split** at a time inside it makes two sessions: runs are cut at that time, and idle and distracted time are shared in proportion to each part's length. A part under 10 focused minutes is discarded.
    - **Discard** drops it.
  - **Lock-in** (setting `lockin.on`, default on; manual sessions only, decision 44):
    - A DISTRACT sample in a manual session shows the overlay and writes a `blocks` row for that appearance.
    - **Back to work** (`back`) hides it. If the same rule is still in front 10 s later, it shows again as a new appearance.
    - **Allow 5 min** (`allow5`) keeps that rule from bringing the overlay for 5 minutes. Its time still counts as distracted. It ends at the next Start.
    - With no button pressed, it closes itself as `ignored` when a STUDY or NEUTRAL sample comes, or the session ends (Stop, or the next launch closing it). An IDLE sample stands for the DISTRACT one before it: the overlay stays up while nobody touches the keyboard, and comes back when the 5 minutes are over. While it shows, a DISTRACT sample of another rule starts nothing new.
    - While it shows, its window is looked at once a second: it follows the blocked app to another monitor, and is opened again if something closed it.
    - The overlay never takes focus from an allowlisted app. Since the timer is free (decision 29), "the time left" reads as what is left of today's goal.
  - **Privacy**: the title never leaves the tracker's thread. Events carry only the class, the rule id and the subject id. A test feeds titles with a marker string through the whole engine and finds the marker nowhere in the database file or its journal.
- How P5 shows detection `[DEFAULT, 2026-12-21]`:
  - **Rail and sidebar**: Inbox (with a count badge, "9+" past 9, read as "Inbox, N to review") and Rules (after Collection).
  - **Rules panel**:
    - Detection: Tracking on or off (`tracker.on`; "Not available on this computer" until the tracker reads a window and idle time), Idle after (`idle.s`, - and + in 30 s steps, or typed as m:ss, 0:30 to 30:00), Lock-in during sessions you start (`lockin.on`), and Minimum session 10 minutes (read only).
    - Try a title: runs the pure classifier on text typed into the panel, as a title or an app name, in or out of a session you start, and says Study, Distracting or Neutral, which rule did it and which subject it sorts to. The text stays on the screen and is never saved or sent. While titles cannot be read, an answer that a rule on titles gives adds that such rules match nothing for now.
      - With App chosen it is a list of the apps on this computer: type to narrow, small slips forgiven ("googl ehcorme" finds Google Chrome), and an app that is not listed can still be typed.
      - A Neutral says why: no rule names the app, or the one that does is turned off or counts only in a session you start. An app not found here is said so, with the one that may have been meant. A browser gets a line that sites are told apart by their window titles (`assets/browsers.json`). An app's name typed as a title offers "Try the app Google Chrome".
      - The list of apps is read when a field needs it, holds no window title, and is never stored or sent.
    - Blocklist status: one line at the head of the Blocklist says whether blocking works as things stand: "Blocking works in sessions you start.", or the one nearest reason it does not (Tracking off, tracking not available on this computer, Lock-in off, no rule, every rule off, or window titles that cannot be read, where only apps are blocked). Where the titles are the cause, **Go to Window titles** brings the "Window titles" row into sight, lit, with focus on its button. Where macOS lets the user pick single apps (27.3 and later) it adds that sites are blocked only in browsers macOS lets Tilth read. With Lock-in off it says what still pauses focus: these rules, only those on apps where titles cannot be read, or none.
    - Allowlist and Blocklist: each rule shows its name, App or Title, its words as chips, and its flag in words ("Only in sessions you start", "Study when the title matches a subject"). A rule can be turned on or off, edited, deleted (to Recently removed) and moved by its grip or Alt+Up and Alt+Down. A pattern of bars alone is refused ("Type at least one word."). The words of an App rule are picked from the same list of apps, which adds the app's key and fills an empty name. A word that no app here matches holds the first save back; saved again, it is kept. A word that stands for an app here also matches any app whose name holds it ("dia" is in Obsidian); the form names up to four of those ("Also matches Obsidian.").
  - **Subject panel**: the subject's keyword (map) rules, "Titles with any of these words count for this subject", as chips. Each can be turned off, edited as words separated by commas, or deleted. A new one is a title rule named after the subject; words the subject already has are left out.
  - **Review inbox**:
    - Each session shows its subject (or Unsorted), when it ran ("Today 14:05 to 15:10") and its focused minutes. Plant asks for a subject when it has none or its subject is archived; Reassign picks a subject; Discard asks first.
    - Split picks a whole minute strictly inside the session and shows both parts' focused minutes first. The inbox list carries each session's runs, and the preview cuts them with the store's own rule, so it says exactly what Split will do. A part under 10 minutes is marked as discarded.
    - Empty: "Nothing to review."
  - **Onboarding**: after the subjects step, "Which apps count as study?" lists the allow seeds as checkboxes, then "Which ones pull you away?" the block seeds. Unchecking one turns its rule off. The step can be skipped. Each step says where it stands ("Step 1 of 2"); the way on is Next, and Done on the last.
  - **Composer**:
    - On a Mac that does not let Tilth read window titles, with Tracking and Lock-in on and a blocklist rule on titles that is on, a quiet slip over the composer says "Sites cannot be blocked yet." ("Sites are no longer blocked." when the permission was lost), before Start and while a session you start runs. **Fix in Rules** opens Rules at the "Window titles" row with focus on it; a second button puts the line away until Tilth starts again. It is read out once a launch, and waits while the list of subjects, the "Tracking" line, a result or the tour has the place. It never shows where titles can be read (every Windows and Linux computer), or where Tracking or Lock-in was switched off.
    - In a manual session the timer bar shows the state (Focused, Idle, Distracted; none while the clock drives it), focused time that stands still and dims while not focused, and a bar of focused (`━` in the subject's colour), idle (`┄`) and distracted (`╳`) cells. The bar has as many cells as its room holds, 8 to 20, so no part is ever cut off; its idle and distracted minutes stand under it when they fit whole.
    - In an auto session the composer stays the picker, with a quiet line "Tracking <subject or Unsorted>  <m> min". Start still works and closes the auto session.
  - **The overlay** (`overlay.html`, a second page): "Your tree is waiting", "<rule label> is on the blocklist", what is left of today's goal ("1:12 left of today's goal" or "Today's goal is met"), and Back to work and Allow 5 min. Always on top over the work area, never focused when it shows.
  - **Recently removed** in Settings lists deleted rules too ("Economics rule: macro, micro").

### 2.8 Desktop presence
- Main window: the full garden, a slim icon rail on the left and a composer floating at the bottom (the shell, 2.11). `[LOCKED 2026-12-21]`
- Mini widget: a small always-on-top window (toggled on or off) showing the tree's current growth tip and the timer. `[DEFAULT]`
- Tray icon (menu bar on macOS) with the live timer in its tooltip and Start/Stop, Open and Quit. `[DEFAULT]`
- Launches at login, minimized to the tray. `[DEFAULT]`
- **Every hotkey can be changed in Settings** (Start/Stop focus, Open garden, Toggle widget). Defaults: `Ctrl+Alt+G` on Windows and `Cmd+Opt+G` on macOS. Conflicts are caught and shown. `[LOCKED]`
- Notifications: plant added, goal reached, streak at risk at 20:00, each one toggled separately, with quiet hours. `[DEFAULT]`
- How P7 puts Tilth on the desktop `[DEFAULT, 2026-12-23]` (rules for the build; "as built" notes follow when it closes):
  - **Closing and quitting**: closing the main window hides it to the tray and the tracker, the timer and the hotkeys go on. The first time, a notification says "Tilth is still running in the tray." The setting `close.tray` (default on) can be turned off, and then closing quits. If no tray icon could be made, closing always quits. **Quit** in the tray menu ends the app as before (the last tick is saved, and the next launch closes the session). A second launch, Open garden and a notification's click bring the window back. While the window is hidden, no frame is drawn, whatever the web view says about its visibility.
  - **Tray**: the tooltip reads "Tilth: Economics 0:42" in a session and "Tilth: 1:12 of 2:00 today" outside one. The menu has that same line (disabled, because Linux shows no tooltip), Start <subject> or Stop, Open garden, Show widget (checked while it shows) and Quit. The icon carries a mark while a manual session runs. A left click opens the garden (Windows; on Linux and macOS a click opens the menu). The text is refreshed on every tick, sample and change, and once a minute at least.
  - **Start from the tray or a hotkey** starts what the composer would (`Garden.startSubjectId`, below). With none, it opens the garden with the composer focused.
  - **Hotkeys** (settings `hotkey.toggle`, `hotkey.open`, `hotkey.widget`, `hotkey.link`): Start/Stop focus is `Ctrl+Alt+G` (`Cmd+Opt+G` on macOS). Open garden and Toggle widget start unset, so Tilth takes one combination from other apps and not three. Unlock the link is `Ctrl+Alt+Shift+U` (`Cmd+Opt+Shift+U` on macOS), and Tilth holds it only while a session is locked to a link (2.16). A hotkey needs a letter, digit, function key or named key with at least one of Ctrl, Alt or Cmd/Win (a function key may stand alone). It is stored as text ("Ctrl+Alt+G"), empty for unset. Settings records it: press the button, press the keys, Escape cancels, and Clear unsets it. It is registered before it is saved: one that another action has, or that the system refuses, is not saved, the old one keeps working, and the row says "Toggle widget already uses it." or "Another app is using it." One refused at launch stays saved, and its row says so. The composer shows the Start/Stop hotkey.
  - **Launch at login** (the system's own entry is the truth, and no setting copies it): it starts with `--hidden`, which leaves the window hidden and the tray icon up. Onboarding's last step asks, with the box ticked. Nothing is registered before that step is confirmed, and a debug build never registers itself. Gardens from before P7 find it off, in Settings.
  - **Widget** (setting `widget.on`, default off; window `widget`, page `widget.html`): 240 x 200 CSS px, no frame, always on top, out of the taskbar, never focused when it shows. It draws the study tree alone through the same renderer, framed on the newest growth of the subject being studied (else of the subject studied last), at 10 frames a second at most, and still when motion is paused. Under it, the subject, the timer or today's time against the goal, and Start or Stop. It can be dragged by its picture, opens the garden from a button, and closes from its own button. Its place is kept, and one that is off every screen goes back to the lower right corner. In a session locked to a link it always shows, with **Stop focus** in its top right corner in place of those two buttons (2.16).
  - **Window places**: the main window's size, place and maximized state are kept; whether it was hidden is not.
  - **Notifications** (settings `notify.plant`, `notify.goal`, `notify.streak`, default on; `notify.quiet`, `HH:MM-HH:MM` or empty for none, default `22:00-08:00`):
    - Plant and goal are sent only while the main window is hidden or not in front, because otherwise the garden says it itself. "Planted a clover.", "New species: Moonflower. Rare.", "Today's goal is met."
    - A lucky visitor's coming (2.15) is sent in the same way, by the plant switch: "A gold hare has come. Luck x2 for 3 plants."
    - Streak at risk: once a day, from 20:00 local, when the streak is at least 1, today has a goal and it is not met: "1:12 left today to keep your 6-day streak." With a freeze left it adds "Your weekly freeze will cover a miss." A launch after 20:00 sends it then.
    - In quiet hours nothing is sent, and nothing is saved up for later.
    - No notification names an app, a site or a window title.
- How P7's desktop half works, as built `[DEFAULT, 2026-12-23]`:
  - **Every Start agrees**: with none picked, the composer, the tray, the hotkey and the widget start `Garden.startSubjectId`: the subject of the tracked session under way, else that of the last manual session (one under 10 minutes too), else the subject studied last. Only a live subject counts. With none, the garden opens with the composer focused. While a tracked session is Unsorted, or its subject is archived, the widget opens the garden instead, because it starts only what it names.
  - **The tray in a tracked session** reads "Tilth: Economics 0:42" (or Unsorted), its menu still offers Start, and its icon has no mark. The icons are Tilth's mark `\|/` in green on black; the tray's adds an amber dot in a manual session.
  - **Recording a hotkey**: Tilth lets go of its own hotkeys while it records. The keys are saved when the main key, or a modifier held with it, is released (a Mac sends no release for a key under Cmd, and on X11 key repeat would fire a hotkey saved on the press). Escape, Tab, a click elsewhere or the window losing focus cancels. A combination another program holds never reaches Tilth, so the row says another app may be using it when the window loses the keyboard, or when two modifiers or more come and go with no key. Refused at launch, a row keeps its reason with **Try again**.
  - **The composer's hotkey** stands before Start, and before Stop while the bar loses nothing by it. It is left out when unset, not working, or short of room.
  - **Where the system cannot**: launch at login needs an installed Tilth (a debug build cannot), close to tray needs a tray icon, and each switch is then off with a note that says so. Onboarding leaves out its login step.
  - **Quiet hours** are a switch and two times, typed as 22, 8:30 or 10pm. Off saves an empty setting, so the times come back only while Tilth stays open. The note at the first close waits for a close outside quiet hours.
  - **The widget** shows the watched subject's branch tip (4.2 units of the tree at most) with the other branches at 0.4 of their light, and under it a 36-cell bar, the name, the time and Start or Stop. Leaves sway only while study goes on, so at rest it draws nothing. It reads the garden on every event, `tilth://edited` included, and once a minute. A read that fails is tried again; a shut garden says so and offers Open garden.
  - **On Windows** (2026-12-24):
    - AltGr is Ctrl and Alt together there, so a Ctrl+Alt hotkey that types a character on one of the user's keyboard layouts is refused, the default included: on a Hungarian or Czech keyboard the row says "On this keyboard it types ]." and Start/Stop focus has no hotkey until the user picks one.
    - Launch at login is written for this user only, run as administrator or not, and an upgrade keeps it.
    - A minimized window tells its page it is out of sight, so nothing is drawn and the garden does not count as seen. One closed or quit while minimized is still remembered as maximized.
    - The window is fitted into the screen's free part before it first shows, so the composer is never behind the taskbar (a laptop at 150 % has less room than the window's 1100 x 720).
    - The tray icon's first tooltip is "Tilth" alone, because Windows 11 has screen readers say an icon's first tooltip before its current one.
    - A click on a notification opens the garden only while the notification is on screen, not later from Notification Center: the plugin hears no more of it.
  - **A start with `--hidden`** sends no event until the window is first shown, so the page asks the window itself, and draws nothing and marks nothing seen until it is up. When the garden cannot be opened, the window shows in spite of `--hidden`, because nothing is tracked until its recovery page is answered.

- How P8 puts Tilth on a Mac `[DEFAULT, 2026-12-24]` (rules for the build; "as built" notes follow when it closes). Everything above holds, with these differences:
  - **Menu bar and Dock**: the tray icon stands in the menu bar, drawn in one colour so macOS can tint it for a light or dark bar, with a dot while a manual session runs. A click opens the menu. The Dock icon shows while the garden's window is open, and goes when it is closed to the menu bar or started with `--hidden`; clicking a running Tilth in the Dock, Finder or Launchpad brings the window back. On a Mac every text says "menu bar" where Windows says "tray".
  - **The app's own menu** has the usual entries (About, Settings, Hide, Quit, Edit, Window). `Cmd+,` opens Settings, `Cmd+W` closes the window as its red button does, and `Cmd+Q` quits as the menu's Quit does. Closing a window in full screen leaves full screen first, so no black screen stays behind.
  - **Hotkeys**: Start/Stop focus is `Cmd+Opt+G`. A letter or digit with Option alone, or Option and Shift, is refused ("On this keyboard it types ©."), because that is how a Mac types those characters.
  - **Window titles** need macOS's Accessibility permission, the one permission Tilth asks for (decision 50). With it the app in front says its own window's title, so it works for every app and browser. Where Screen Recording was given to an earlier Tilth, that is enough. `Garden.tracker.titles` is `on` (always, on Windows and Linux), `off` (never given) or `lost` (given before, not now: macOS can forget it when an unsigned Tilth is updated).
    - Without it, rules on app names still work, manual sessions still count, and nothing else changes. Title rules match nothing, and the Blocklist and the composer say so (2.7).
    - It is asked for once, as onboarding's last step (a restart from it must not skip a step still to come), on a Mac where it is not on: what it is for, what this macOS calls it and that macOS says it lets an app control this computer, and that Tilth reads only the title of the window in front, keeps none, and never types, clicks or reads pages. **Open System Settings** (`ask_titles`: macOS's own prompt, else the pane) and **Not now**. After that the Rules panel's Detection section has a "Window titles" row that says On, or Off with the same button. The tracker looks every 5 s, so both say so by themselves within seconds of its being given. Once asked, both also offer **Restart Tilth** (`restart_app`), for a Mac where that does not happen, and say so when a session is open that it ends there.
    - The list is Accessibility up to macOS 26, Device Control and Data Access in 27.0 to 27.2, and System & App Protection Override from 27.3; Tilth asks macOS its version and says the one name. In 27.3 macOS may show no prompt: the user adds Tilth with the plus button and can pick just their browsers, each set to At Any Time. Tilth cannot tell which were picked, so the row that says On also says that it reads only theirs.
    - `lost` is told in one note a launch.
  - **Lock-in and the widget** never take the keyboard, stand over a full-screen app too, and answer the first click.
  - **The lock screen, the login window and the screen saver** count as no window. Tilth asks macOS not to slow it down in the background while the tracker is on or a session is open, so samples keep coming every 5 s; it does not keep the Mac awake.
  - **Launch at login** needs Tilth in a folder that stays: run from its disk image or from the place macOS moves a fresh download to, the switch is off with "Move Tilth to Applications first."
  - **The app** is one universal build (Apple silicon and Intel) in a disk image, for macOS 13 or later. Until P11's certificate it is signed ad hoc, so macOS blocks the first start and the user allows it in System Settings, Privacy & Security. With an Apple Developer account's keys in the GitHub job's secrets the same job signs and notarizes it.
- How P8 works, as built `[DEFAULT, 2026-12-24]`:
  - **The garden's window** has a black title bar on a light Mac too. Its place and size are kept in points, not pixels, so it comes back right on a screen of another scale. A Mac window has no maximized state: one that fills the screen is kept by its size and place, which Tilth writes itself, because the plugin leaves the size out. A window that hung over the screen's side comes back whole on it, which macOS does by itself.
  - **Closed to the menu bar**, Tilth hides for a moment to give the keyboard back, then leaves the Dock and is shown again as an app with no window but the widget, so VoiceOver can still read the widget.
  - **Launch at login** also asks macOS whether the user turned Tilth off in Login Items. Then the switch is off and says "Allow Tilth in System Settings, General, Login Items.", because only the user can turn it back on.
  - **The lock-in overlay** comes into sight once its page says its words are drawn (`lockin_drawn`), after 3 s at the latest, so it is never a black screen first. It follows an app that is sent to full screen under it, within a few seconds, and there it covers the page's window, not the browser's toolbar. It goes at the next look when Tilth's own window is in front.
  - **The title read** is that of the front app's main window, else of the one with the keyboard, so a video floating over the page (Picture in Picture) does not hide it. An app that does not answer in 0.8 s has no title from Accessibility that time. Chromium's title for screen readers also names the tab's group and the user's profile, and both are cut off in Chrome, Chromium and Brave before any rule sees them; in Edge and Comet a title that names a group is cut there. The group's phrase is known in English only. So a group called Economics does not make YouTube study. In Safari, Firefox and Edge a profile named after a subject still counts as that subject. A Mac that takes the permission away may still call Tilth trusted: before macOS 27.3, two refusals in a row count as off.
  - **Nothing is counted** while the display sleeps, or while another user's session is in front.
  - **Notifications** use macOS's older notification center and not the plugin, which holds a thread for each one. A click opens the garden, later from Notification Center too.
  - **In a Mac's web view** a click gives a button no focus, so the pages give it themselves (`webkit.ts`), and a pinch on the trackpad zooms the garden. The pages are built for Safari 16, the oldest that macOS 13 has.
  - **Restart Tilth** waits for the old copy to end before the new one starts, so the two never share the garden.
  - **Hotkeys** follow the keyboard layout there was when they were set: after a change of layout, set them again or restart Tilth.
  - The way macOS is told that the widget and the overlay never take the keyboard is a private call, and so is the check with tccd below, so this build could not go in the Mac App Store.
  - **A permission given while Tilth runs**: macOS keeps its old answer in a running program until System Settings announces a change, and at the first switch it announces about a second before the change is written down. So a no is also checked with tccd, which keeps the permissions (`TCCAccessCheckAuditToken`, looked up as Tilth runs). From macOS 27.3 that answer may be old too, and then Restart Tilth is the way. When the permission comes, the Window titles row goes dark and focus on a button that goes with it moves to the panel or the composer (`useFocusKept` in `bits.tsx`), because WebKit sends no focusout for a button taken away.

### 2.9 Look `[LOCKED: dense 3D ASCII on black, changed 2026-12-12]`
- `[DEFAULT, 2026-12-24]` The shell around the garden is **Night** (decisions 49 and 53). The owner found light green panels on a black garden looked machine-made. Panels, the sidebar, the rail, the composer, notes, cards, menus, the widget, the lock-in overlay and the recovery page are one opaque near-black with a barely warm cast (`#0e0d0b`), parted from the garden by a single hairline (`#3f3a32`): no shadows, glows, blur or tinted glass.
  - The shell has no hue of its own. Ink is bone white (`#ece5d6`) with two quieter steps (`#beb6a6`, `#a49c8d`), and a subject's own colour is the only strong colour: Start, Plant and the widget's Start take the colour of the subject they are about to start, with text in whichever of the badge inks stands 4.5 to 1 off it, and are bone with black text when there is none. A warm shade (`#e39a63`) is for time pulled away, always beside a word or a glyph of its own.
  - It is drawn in the garden's hand: corners of 2 and 3 px, hairline rules, left-aligned type, and what is picked shown in inverse video. JetBrains Mono names things and carries figures, times, counts and keys; IBM Plex Sans carries running words. Subject badges are the only circles.
  - All of it comes from `src/tokens.css`, one set of tokens, the same by day and by night. Every setting is one row: name and note on the left, control on the right. In a window under 600 px tall the nav's rows are 38 px instead of 44.
  - Text keeps 4.5 to 1 on every ground and state, control edges and marks 3 to 1. Charts are drawn on the panel's own ground in bone ink, with subjects in the colours their leaves have in the garden.
- A single theme on a **black background**; the window itself opens black, so no white shows before the first frame. The garden is dense, shaded, 3D ASCII like `docs/reference/bouquet-glow.jpg` and `docs/reference/lily-bouquet.jpg`: geometry is sampled into points, projected through a camera, lit, and drawn through a glyph ramp, with every glyph coloured on its own. Not sparse hand-placed line art.
- **Readable glyphs**, 7x10 CSS px per cell: large enough that each character can be seen, small enough that petals still read as shapes, and shaped as a letter is. `[DEFAULT, 2026-12-24]` The owner picked 6x12 on 2026-12-13, up from about 3x6, which looked too smooth to tell what the picture was made of, and on 2026-12-24 found it stretched upward: that cell squeezed every letter to two thirds of its width. This one has as many cells to a window and keeps the letters' own shape. The P0 Paper theme (off-white, ink text) is retired.
- The time of day shows only in the sky: sun by day, moon with stars at night, plus a slight warm or cool tint.
- Motion: the garden opens over about 4 s (3.4, the opening), leaves sway, animals roam, and a light rain of `'` falls when the daily goal is hit: about 14 s of pale drops, one cell in 140 at its height, falling straight down at 24 to 36 rows a second in front of the garden and behind the labels. There is a **Pause motion** switch in Settings, and the OS reduced-motion setting is respected.
- Moving around: clicking the ground, or anything drawn on it, glides the camera to that spot while a ring of brighter, heavier glyphs ripples out from it. Dragging turns the view; the mouse wheel zooms.
- `[DEFAULT, added for access]` The arrow keys pan the view. `Home` or the **Back to the tree** button glides back to the tree.
- With motion paused or reduced motion on, there is no ripple and the view jumps straight to where it was going.
- Sound is off by default.

### 2.10 Stats `[LOCKED: rich, many views]`
All charts are drawn in the ASCII style on the glyph grid (`render/charts.ts`), so they match the garden.

Chart types: bar, stacked bar, line, pie/donut (slices shaded with `░ ▒ ▓ █` plus the subject colour), calendar heatmap, histogram, and stat tiles.

Filters: date range (today, 7d, 30d, term, all, custom), section, subject, source (manual or auto).

| View | What it shows |
|---|---|
| Overview tiles | Total focused time, today against the goal, current and best streak, sessions, average session, focus ratio (focused divided by total session time) |
| Time by subject | Bars and a donut; most-studied subject and section |
| Trend | Line chart of daily focused minutes with a 7-day moving average; goal line |
| Lock-in | Longest unbroken run, histogram of run lengths, runs of 25+, 60+ and 90+ min |
| Blocked | Blocked attempts by rule and by day; the 5 most-blocked apps and sites; minutes reclaimed with "Back to work" against minutes given away with "Allow 5 min" |
| Rhythm | Heatmap of hour of day against weekday; best focus hours |
| Distraction | Idle and distracted minutes per session; worst time slots |
| Garden | Tree height, total branch length per subject, species collected by rarity, animals unlocked |
| Records | Longest session, best day, best week, longest streak |

Every chart can be exported as CSV, and the whole dataset can be exported as JSON.

- How P6 counts `[DEFAULT, 2026-12-22]`:
  - **What counts**: planted sessions, and the open manual one once it has 10 focused minutes. Sessions in the inbox and discarded ones are left out everywhere, their runs and blocked attempts too.
  - **Focused time per day** is what each session put on each local day (`session_days`; a session from before migration 003 is laid out from its start and split at midnight, as a subject's week is), so with no filter a day adds up to its `daily` row.
  - **A session** belongs to the local day it started on. That decides which range its session figures fall in: sessions, average session, focus ratio, runs, distraction, blocked attempts.
  - **Ranges** are whole local days, ends included: today; 7d and 30d (today and the 6 or 29 days before); term (from the date in the setting `stats.term` to today; until it is set, Term asks for the date); all (from the first day with counted time, or the day the first counted session started if that is earlier, to today); custom (two dates).
  - **Filters** join with "and": range, section (the one the subject is in now), subject, source. Changing the section clears a subject outside it. A deleted subject's time still counts, under its name with "(removed)"; after a merge the time is the other subject's.
  - **Not filtered**: the streaks, today against the goal, the Garden view (it shows the garden now) and the goal line, which hides while a section, subject or source is picked, because a goal is for the whole day. Records keep the section, subject and source, and always look at all time.
  - **Focus ratio** is focused time over focused, idle and distracted time.
  - **Trend**: one point a day up to 92 days, and past that one a week (Monday to Sunday), as that week's average minutes a day (a week the range cuts is averaged over the days the range holds). The 7-day average is the mean of a day and the 6 before it, reaching back before the range, but never before the first day with counted time. A calendar heatmap shows the same days.
  - **Run lengths** fall in bins of under 5, 5 to 9, 10 to 14, 15 to 24, 25 to 39, 40 to 59, 60 to 89 and 90 minutes or more. A run with no time in it is a mark, not a run, and is not counted.
  - **Reclaimed and given away** are measured alike. For each **Back to work**, reclaimed is the focused time in the 5 minutes after the press; for each **Allow 5 min**, given away is the 5 minutes after the press less the focused time in them. Both stop at the session's end. A moment that two presses of the same button both cover is counted once. Migration 006 keeps when the button was pressed (`blocks.responded_at`; an older row uses the time the overlay came up).
  - **Rhythm** lays runs on the local hours they ran through. Best hours are the 3 hours of the day with the most focused time.
  - **Distraction**: a session's idle and distracted time has no clock times of its own, so it is laid, in proportion to their length, on the stretches of the session outside its runs (before the first, between them, after the last). Time asleep is left out: a run that sleep ended says so, and a sleep that began while idle or distracted is kept as a run of no length ended by `sleep`, with a second one where the idle or distracted time after it starts. The worst slots are the 3 weekday hours that lose the most. Sessions the wall clock drove have none and are left out of this view.
  - **Records**: longest session (focused time), best day, best week (Monday to Sunday), longest streak. On a tie the earliest stands.
  - **Read order**: `get_stats` gives every past day a `daily` row as reading the garden would (its goal and the week's freeze worked out in memory, nothing written), so the streaks are right whichever is read first.
  - **Where it is worked out**: `stats.rs` only reads the rows (`get_stats`). All the counting is in one pure module, `state/stats-rules.ts`, so the app and the dev store cannot disagree and a filter answers without a trip to the database.
- How P6 shows stats `[DEFAULT, 2026-12-22]`:
  - **Stats** is on the rail and the sidebar between Inbox and Collection. It opens a wide panel over the garden, one view at a time. The range stands beside the panel's name, then one row of filters (section, subject, source), then the nine tabs; all of these stay put and only the view scrolls.
    - The panel is up to 840 px wide and as tall as its view, up to the space above the composer; past that the view scrolls under the filters and tabs. A chart with a height gives way first: its plot shrinks, down to 5 rows, so it shows whole with its axis and readout in a short window. With the sidebar pinned it narrows to stand beside it.
    - Tabs: Overview, Subjects, Trend, Lock-in, Blocked, Rhythm, Distraction, Garden, Records. Left and Right go round, Home and End go to the ends.
    - Range is a radio group (7 days at first). Its dates in words stand at the end of the filters' row, and are not shown on Garden and Records, which do not count by the range. Term shows a "Term started" field, saved to `stats.term` on Enter or on leaving the field, or at once when picked in the calendar; emptying it clears it. Custom starts from the range that was showing. An empty date reads "Not set".
    - The tab and filters are kept while the app runs, not saved. The panel rereads on opening and on changes, at most every 4 s.
  - **The views' forms** `[DEFAULT, 2026-12-23]`:
    - Overview is two groups of tiles with meters, the range's figures and then Goal and streak, which ignore the filters. One CSV button saves both.
    - The Subjects ring names at most five slices and folds the rest into one quiet grey one. With more than 6 subjects in 2 or more sections it shows sections instead.
    - Trend by day lights the columns of goal days, with the 7-day average as an ink line in front. By week, each week's average is a quiet ground and the line is a 13-week average, worked out from the days (the 91 days up to a week's last day, drawn once 28 are there). The 13-week average is not in the CSV.
    - Lock-in draws runs of 25 minutes or more solid and shorter ones woven and fainter. Distraction groups its sessions by day and reads its worst slots as "Worst hour", "Second" and "Third".
    - Quiet marks keep at least 3 to 1 on the ground, and each of the eight pigments 4.5 to 1, which `check:charts` holds.
  - **Charts** are drawn by `render/charts.ts` on a glyph grid of their own, 8 x 16 CSS px a cell so their text can be read, in JetBrains Mono, in bone ink on the panel's own ground. Subjects are drawn in the colours their leaves have, and shading (`░ ▒ ▓ █`) tells parts apart as well, so no chart leans on colour alone. Percentages are each rounded on their own, the same in a donut, its table and the bars beside it, so they may add up to 99 or 101. A calendar over more than one year gives the year. Distraction draws the latest 30 sessions that lost time and says so; its CSV has them all.
  - **Reading a value**: the pointer or the arrow keys pick a bar, point or cell, and a line under the chart says its value in words. Each chart also has its numbers as a real table for screen readers.
  - **Empty**: a view with nothing in its range says so in one line and draws no empty axes.
  - **Export**: each chart has **CSV** (UTF-8 with a byte order mark, so spreadsheets read every script), and the panel has **Export everything (JSON)**: every table, removed rows included, with the schema version. Files go to the Downloads folder and never overwrite one another, and the panel says where the file went. No window title is in them, because none is stored. Importing comes with Settings in P7.

### 2.11 Panels and screens
| Screen | Contents |
|---|---|
| Garden (home) | Tree, base plants, animals, sky, filling the window. On the left a slim rail: the mark, today's goal as a five-cell meter, icons (Garden, Inbox, Stats, Collection, Rules, Settings), and the sidebar's lists drawn slim: an arrow where each section starts and, per subject, a round badge: a disc in the subject's colour with its short name on it (two letters; one in scripts without case), in whichever of deep green, white or black stands 4.5 to 1 off the disc. Moving the pointer onto the rail, or dragging out from the window's left edge, opens the full sidebar out of the rail, over the garden: its icons, arrows and dots stand where the rail's icons, arrows and badges do, so the rail reads as widening. It holds today against its goal, the same entries with names, the sections with their subjects (colour dot, this week's minutes), drag to sort, and Add subject. It opens at the top of its lists or, when the pointer rests on one of the rail's subjects, scrolled as far as the rail's list. A section shut in the sidebar still shows its subjects on the rail. Moving off it closes it; a pin keeps it open. While a button is held down on the rail it stays in, so the click goes to the rail's button. With motion paused it opens and closes without sliding. It can also be opened from the keyboard, and Escape closes it. Layout from `design/shell`, calm by default |
| Composer | Floats at the bottom over the garden: "What are you studying?", which finds a subject as you type and offers to add a new one, the button that locks the session to a link (2.16), the hotkey, and Start. A chip at its left names the subject Start will start: the one picked, the one typed in full, or with nothing typed the one Start starts by itself (2.8, `startSubjectId`). Picking from the list fills the chip, clears the box and is said aloud; Backspace in the empty box lets the pick go. Until anything has been studied, "Nothing planted yet" and how to begin stand over the island. While a session runs it becomes the timer bar (2.11 Focus overlay), and keyboard focus stays on it |
| Focus overlay | The composer while a session runs: the state (Focused, Idle, Distracted) with a mark, the subject, a bar showing focused/idle/distracted time with its idle and distracted minutes under it, the live timer, Stop. In a session locked to a link, one line over it says how the lock stands and which keys unlock it (2.16) |
| Subject panel | Hours, branch length, leaf health, the last sessions, keyword rules |
| Review inbox | Auto-detected sessions: subject, start, focused minutes; Plant / Reassign / Split / Discard |
| Subjects | Sections and subjects, drag to sort, colour, rules, merge, archive |
| Rules | Allowlist, blocklist, idle threshold, minimum session length, lock-in mode |
| Stats | Section 2.10 |
| Collection | Species found and not yet found, grouped by rarity |
| Settings | Daily goal per weekday, hotkeys, motion, animal cap, widget, autostart, notifications, export/import, trash, account (later) |
| What's new card | Shown on opening after time away: "Econ branch grew 4 cells, new rare: moonflower" |
| Onboarding and tour | Enter subjects and sections, choose allowlist apps, a 4-step tour |

How P7 fills Settings and the first and returning visits `[DEFAULT, 2026-12-23]`:
- **What's new card**: it shows when the garden is opened (launch or from the tray) at least 4 hours after it was last seen, if something changed. "Last seen" is the last moment the main window was visible, kept with each subject's points then. It lists, at most 6 lines and then "and N more": each new plant (new species first), each branch that grew ("Economics branch grew 4 cells", by its drawn length at the opening camera, and by its minutes when that is under one cell), new animals, a freeze that was used or a streak that ended, and "3 sessions to review", which opens the inbox. A session the last launch closed is among them. One button, Close; Escape closes it. It never covers the tree and never shows on a first launch.
- **Tour**: 4 steps after onboarding: the tree and its branches, the composer, the rail and the sidebar, plants and the Review inbox. Next, Back and Skip; Escape skips. Each step points at the real thing on screen and is read out. The setting `tour.done` keeps it from coming back, and Settings has "Show the tour again". Gardens from before P7 are not shown it unasked.
- **Settings** gains, in this order after the ones it has: Hotkeys, Desktop (launch at login, widget, close to tray), Notifications and quiet hours, Your data (export, import), the tour, and Recently removed last.
- **Import** takes the file that Export everything makes. It replaces the garden; merging waits for sync (P9).
  - The panel first says what is in the file ("Exported 2026-12-22. 9 subjects, 214 sessions, 131 h.") and that it replaces the garden that is here, and asks.
  - It is refused while a session is open, when the file is not a Tilth export, when it comes from a newer version, or when any row breaks the schema. An export of an older schema is brought up by the same migrations. Nothing changes unless the whole file is good.
  - The garden that was here is saved first as a backup. This device keeps its own `device_id`, hotkeys and window places.
- **Backups**: once a day at launch, and before each migration and import, the database is copied to `backups` in the app data folder. The newest 7 daily ones are kept, and the last 3 of each other kind.
- **Recovery**: when the garden cannot be opened, the window shows why, in plain words, with Restore the backup from <date> (the newest one that opens), Start a new garden, and Quit. The file that would not open is renamed and kept, never deleted. When the file itself is not at fault (another program holds it, the disk is full, Tilth may not write there) no backup is offered and nothing is moved: the choices are Try again and Quit. A garden made by a newer version of Tilth is left alone, and the window says to update.
- As built `[DEFAULT, 2026-12-23]`:
  - **Settings** has an index of one word a section under its head. Its sections are Daily goal, Garden, Hotkeys, Desktop, Notifications, Your data, Tour and Recently removed. The arrow keys scroll it, not the garden.
  - **The what's-new card** takes focus only if it can show at once and nobody is typing. With no room beside the tree it waits, and a note says so. "Grew for 45m" is the subject's real minutes on the days since the garden was last seen, never more than its points, so it can say too much when the subject was also studied earlier that same day. A session the last launch closed shows its plant but no growth.
  - **The tour** is owed from the moment onboarding's first step is left (`tour.done` is "0") and is shown once onboarding is gone. Unset means a garden from before P7. It goes back to the tree as it starts, and during a session its second step tells of the session. A garden quit in the middle of onboarding is not asked the later steps again.
  - **Another garden** (an import, a recovery) takes this one's place with no reload. Settings stays open through an import and says how it went; every other panel, note and card goes. It is known by its seed, a lower total or the client's count of imports.
  - **Import** is also refused while a tracked session is open ("Wait for the tracked session to end."). Besides `device_id`, the hotkeys and the window places, this device keeps `widget.on`, `tour.done`, `close.told` and `notify.streak.day`. The imported garden is backed up at once, as that day's daily backup.
  - **Backups** are made at launch, and when a garden opens late through recovery, so a Tilth left running for weeks makes none between.
  - **Recovery** has three kinds (`get_recovery`): `damaged`, `busy` and `newer`. It can take 10 seconds or more, and shows that it is working. A new garden asks first. Afterwards a line says which garden is open.
- **Installer**: NSIS, for the current user, so it asks for no administrator. Uninstalling removes the launch-at-login entry and keeps the garden unless the user ticks the box to delete it. It is not signed until P11, so Windows SmartScreen will warn.

### 2.12 Screen sketch (the target feel)
The owner chose the shell on 2026-12-21 (decision 40): the sketch's dock is replaced by the rail, sidebar and composer of 2.11; the garden, labels and top line keep this feel.
```
 TILTH                     Sat 10:27   streak 6   1h12 / 2h00
   .        *                  )              *            .
                   &&&    &@&&                 &&&
       [ECON]    &&\&&&   &&|&&   &%&       [MATH AA]
                    \\  @&&\|/&&  &&/
                     \\___ \|/ __//        v
          [CHINESE B]   &&&\|/&&&             [SAT]
                           \|||/
                            |||
      ,   *     (\_/)       |||     _@_     *   ,
 ~~~~~|~~~|~~~~~(o.o)~~~~~~/|||\~~~~~|~~~~~~|~~~|~~~~~~~~~~~~~~
 [ Start focus ] [ Subjects ] [ Stats ] [ Collection ] [ Inbox 2 ]
```

### 2.13 World growth and travel
- **Plots**: 1 growth point is 1 focused minute (2.5), and every 4 points add one plot, so a new plot appears every 4 focused minutes. Plot 0 is the island the tree stands on; it is the same in every garden. A new garden (0 points) is the island alone.
- **Layout**: plot centres sit on a six-sided lattice, about 2.57 units apart (18/7), each nudged by the seed: up to 0.3 in the first ring, so it still tucks under the island, and up to 0.7 beyond. The first three rings lie under the island (radius 5.3), so plots start at ring 3, and ring `k` holds `6k` plots. Each ring starts filling at its own seeded place. The seed also turns and mirrors the lattice and sets the garden's character: how its country is laid out, which trees lead its woods, its mix of the eleven flower species (lily, daisy, tulip, bell, rose, poppy, cosmos, iris, cornflower, foxglove, allium), its colour shift and its flower size.
- **A plot**: a low mound of rolling turf with grass tufts. What grows on it follows the country it lies in, and country comes in regions: woodland, glade, scrub, meadow, clearing and rocky ground. Scenery trees (oak, pine, birch, willow, snag) stand thickest in woodland, with small things among them: bushes, berry bushes, ferns, tall grass, reeds, mushrooms, boulders, stones, logs, stumps and standing stones. From 13 units out, about one plot in 46 is a landmark: a giant old tree, a stone circle, a fairy ring of mushrooms or a great fallen log. Flowers are few. They come in drifts of one species on about one plot in six, and every species is sized so its head looks about as big as the others'. Nothing crosses its plot's reach, a neighbour's things or the island. Neighbouring plots overlap into one landmass, and the first ring tucks under the island's rim, so no bare gap shows. Near home the wild flowers sit back (decision 45): a drift on a plot whose centre lies within 14 units of the trunk is built smaller (no taller than 1.15, the tallest base plant, from foot to head) and at 0.62 of its light, easing back to its full look by 22 units, so no ring shows. The drifts keep their species, colours, places and flowers, so the earned base plants read as the garden's flowers. This changed the look of plots within 22 units once, on 2026-12-21; plot specs (`world.ts`) did not change.
- **Radius**: the land grows with the square root of the points. From `npm run check:world`: 0 points, radius 5.1; 60 points, 7.3; 600 points, 18.0; 6,000 points, 56.6; 15,000 points, 89.9; 100,000 points, 233.5 units. The rings are six-sided, so the middle of a side reaches 0.87 of the radius.
- **Travel limit**: the camera may travel to the edge of the land plus one lattice step (the ring being filled). The last 3 units are soft: a click past the edge lands just inside it.
- **Level of detail**: plots within 10 units of where the camera looks are built in full; out to 24 units they keep a quarter of their grass, and trees, small things and flowers become plain shapes; further out they are bare ground, with each tree a stem and one shape so the skyline holds. Past a fixed far distance the land thins out to black, so a frame draws a bounded area however big the world is.
- **Bounded cache**: plots are looked up in square tiles 16 units wide and their meshes are built the first time they show. At most 400,000 vertices of meshes and 160 tiles are kept, dropping the least recently shown first; what the current frame shows is never dropped. A frame spends about 4 ms at most on lookups and building (2 ms more for bare ground); the rest waits for later frames in a cheaper form. The first build of a frame may start without checking its expected cost, but only in the frame's first millisecond, so a slow build runs past the budget at most once a frame. With motion paused, once the view and the window have been still for a quarter of a second, a frame may spend 50 ms, so the finished garden shows within a few frames.
- **Cost follows the view**, not the size of the garden: `npm run check:world` asserts that finding the plots in a 60 x 40 area at a million points takes under 5 ms (median), a limit that stretches on a slower machine by what a yardstick takes there, as in `check:tree`.
- The point total is the garden's `tree.total_points` (P2), so the tree and the land grow together from real study. A new garden is the island and the sprout. The dev flags `?points=`, `?subjects=` and `?live=` still draw the placeholder subjects of `catalog/demo.json` instead, and `?live` grows the land too.

### 2.14 Garden cards (P8b)
Not built yet. A way to show a friend a garden before there are accounts (P10): a small file, sent by whatever the user likes. `[DEFAULT, 2026-12-24]`, to be worked out when P8b opens:
- **What a card holds**: what the garden is drawn from (its seed, total points, each branch's place, colour, points and leaf density, the plants with their slots, the animals and the decorations), a name the user types for the card, the day it was made and a version.
- **What it never holds**: sessions, times of day, rules, blocked sites, or anything about which apps were used. Subject names go in only if the user leaves "Show subject names" on, and total hours and the streak only if they turn them on.
- **Making one**: Settings, Your data, "Save a garden card". It shows what a friend will see first, then writes a new file in Downloads.
- **Opening one**: a friend chooses the file in Tilth and sees that garden, read only, in place of their own, with its name, its day and "Back to my garden". Their own session, timer and tracker go on meanwhile, and nothing of the card is kept unless they ask. The same garden is drawn as on the sender's screen.
- A card is a still of one day and does not follow the garden. It comes from another person, so a bad, huge or newer one is refused in plain words and changes nothing.

### 2.15 Lucky visitors `[LOCKED: a lucky animal after 2 hours in a row that boosts collection luck]`
The owner asked for this on 2026-12-24: study for more than 2 hours in a row and a lucky animal comes to the garden and boosts Collection luck. The numbers below are `[DEFAULT]` and live in `assets/catalog/visitors.json`.

| Study in a row | Visitor | Luck | Rare or better from a run of 90+ min (30% without) |
|---|---|---|---|
| 2 h | Gold hare | x2 | 46% |
| 3 h | Silver fox | x3 | 56% |
| 4 h | White stag | x4 | 63% |

- **A stretch** is the focused time of the sessions the user starts, run after run. It goes on across a Stop and a new Start, so changing subject keeps it.
  - A pause of up to 10 minutes keeps it (getting up for water costs nothing) and adds nothing to it. A longer one ends it, and the next starts from 0. A computer asleep is a pause, with the tracker or without.
  - A session stopped before its 10th minute adds nothing to it, and its minutes are no pause either.
  - When a blocked app ended the run before the pause, or leaving the page a session is locked to (2.16), only up to 1 minute keeps it.
  - Sessions the tracker noticed bring nobody, because nobody has confirmed them yet.
- **A visitor comes** at the moment the stretch reaches its mark. A session counts from its 10th focused minute, as it does for points, so a visitor that has come is never taken back. A second stretch can bring the same one again.
- **It stays** until 3 plants have been planted since it came, or for 24 hours. The session that brought it plants the first of them, so stopping right then loses nothing. A legendary comes from a milestone and not from the roll, so it uses up none.
- **One at a time**: the strongest one here lends its luck; between two alike, the one that came last.
- **Luck L** multiplies the rare and epic percents of the odds (2.3), then the weight of each species never planted before among its rarity's. The cuts are shares of the new totals. The draws are the session's own, so luck only ever keeps or betters a rarity, and with no visitor a roll is the same to the bit. It never lifts the limit of 2 epics a week, never brings a legendary, and never changes points. A run under 25 minutes still brings no rare; luck then only favours new species.
- **It stops at 4 hours.** Nothing past the stag rewards going on, and breaks are built in, so the best way to play it is also a sane way to study.
- **Nothing is stored**: a visit is worked out from the runs and plants already kept, so there is no table, no migration, and backups, exports and imports carry it as they are. A plant from before P4 is planted without luck.
- **What the page gets**: `Garden.visit` (`{ visitor, arrivedAt, leavesAt, plantsLeft, luck }` or null), `Garden.stretchS` (the stretch going on in focused seconds, with the same seconds of the open session as `openSession.focusedS`, whether or not the session counts yet), and `luck` on the plant that Stop and `tilth://planted` report (1 without a visitor).
- **Where it is worked out**: `visitors.rs` and its twin `state/visitor-rules.ts`, with the lucky roll in `plants.rs` and `plant-rules.ts`. Both halves are held to `scripts/fixtures/visitor-vectors.json`, which a separate program worked out from this section.
- How it shows, as built `[DEFAULT, 2026-12-24]`:
  - **The three** are meshes made as the animals are (`animals.ts`), from the `look` of each in the catalogue. Each is larger than the animals that live here (at least 14, 14 and 17 rows from afar, against 7), gives its own light, and stands on a low pool of it with a few motes drifting round. The hare hops; the fox and the stag walk.
  - **Coming**: with motion on, a visitor grows in at the island's edge with a glint and makes for the middle, and an animal near by turns to it with a hop. With motion paused, or when the garden is opened with one already here, it is simply there. It never rests behind the trunk, so a paused garden always shows it.
  - **The composer's line**: in a session the user started, a quiet slip over the timer bar says how far the next one is ("Gold hare in 48 min", with an eight-cell meter), and with one here "Gold hare here: luck x2, 3 plants left", then the next where both fit. With no session it shows only while one is here. It is a button that opens the Collection at its **Lucky visitors** part, gives way to the blocking cue, the link lock's line (2.16), the tour, a result and an error, and is never read out by itself.
  - **The Collection's part** lists the three, how long each takes and its luck, marks the one here with what it has left and when it goes, and says how it works in one sentence.
  - **Notes**: "A gold hare has come. Luck x2 for 3 plants.", "The gold hare has gone.", and for a plant luck had a hand in that is rare or better or new, "Lucky find: Moonflower. Rare." in place of the plain note. None on the first read of the garden.
  - `?visitor=gold-hare`, `silver-fox` or `white-stag` shows one without studying.

### 2.16 Link lock `[LOCKED: paste a link, get brought back, two ways out]`
Built on 2026-12-24 at the owner's word (decision 54). A session the user starts can be locked to one link: leave it, and Tilth brings you back. The details are `[DEFAULT, 2026-12-24]`:
- **Starting**: the link button beside the composer's question opens a slip with one field, "Paste a link", and the switch **Whole site**. Start then opens the link in the browser used last, or goes to the tab that has it, and the lock is on once the link shows. An address typed without `https://` is taken too. What is not a link starts nothing ("That is not a link."). Start from the tray, the widget or a hotkey never locks, and neither does a tracked session. A link that waited at the composer then stays there, and the line over the timer bar says "Not locked. Stop, then press Start here to lock it."
- **Setting up, once**: with no browser answering, the slip says how to add the extension. **Show the folder** writes the folder "Tilth link lock" into the app data folder, tells each browser of this user which program answers the extension, and shows the folder; the user turns on Developer mode on the browser's extensions page and drags it there. The slip changes by itself once the browser answers. If the browser goes while a link waits, **Remove the link** beside the steps lets a session start without it. Each launch puts the files and the browsers' notes right again, and a browser with older files is told once to take the new ones. On a Mac, Tilth has to be in Applications first. The uninstaller on Windows removes the notes.
- **Browsers**: Chrome, Edge, Brave and Chromium. Safari and Firefox cannot be locked. The extension is loaded by hand until it is in the Chrome Web Store (P11).
- **What counts as the link** (`extension/link.js`, the one place that says so):
  - The link's own page and every page below it on the same site. `http` and `https` are alike, and so are a site with `www.` and without. A link to a front page stands for the whole site.
  - What follows `#` never matters. What follows `?` matters only where it names the page: `v` on YouTube, and `id`, `page_id` and `docid` elsewhere.
  - A link to a Google Docs, Sheets, Slides or Drive file means that file, whatever tab, heading or view it shows. Every page of a Google Form is the form, and a Notion page goes by its id, because its title is in its address and may be what is being written. A `youtu.be` link means its video.
  - With Whole site, any page of the site counts, and of the sites under it.
- **In the browser** another tab, a new tab or window, another page or a closed tab is left at once. The tab goes back in its history first (forward, after the Back button), so what was typed in the page is still there, and is loaded afresh only if that is not the link. Other tabs stay open. A pop-up window the page itself opens, such as a sign-in, counts as the page. A page that leaves for the same place again and again, each time within 5 s of coming back, is taken to leave by itself: the fourth time the lock lets it go and waits, and it tries the link once more 3 minutes later.
- **In another app**: after 0.7 s Tilth brings the browser forward once. If another app is still in front 1.2 s later, the overlay covers it: "This session is locked to your link.", the keys that unlock it, and **Back to your link**. There is no Allow 5 min. Going on from there to a window of the browser that the extension cannot see, such as an incognito one, is brought back once more. This goes for every app, the allowlist too. Tilth's own windows are free to use, and a locked screen is no leaving. Windows lets no program take the front from behind, so there the overlay does most of the work.
- **A link that leads elsewhere**, such as to a sign-in, does not lock: "The link leads elsewhere. Sign in, or lock that page." The lock comes on once the link has shown for 3 s, or **Lock this page** makes the page in front the link.
- **Two ways out**:
  - **The hotkey** (Unlock the link, 2.8) lets go and the session goes on under the ordinary rules. The same keys lock it again. Three modifiers, so nobody unlocks by accident. No page offers a button for it. If the hotkey cannot be had, no session is locked and Tilth says why.
  - **Stop focus**, with Tilth's mark `\|/`, in the top right corner of the widget and of the overlay, ends the session and the lock. The widget shows for as long as the lock does, whatever its setting. Stop in the composer, the Start/Stop hotkey and the tray do the same.
- **What it says**: one line over the timer bar and one on the widget: locked and the keys, "Brought back 3 times.", "Unlocked.", waiting for the link, or "The browser closed. The lock comes back with it." There is room for one line there, so for as long as the lock lasts it stands in place of the lucky visitors' (2.15).
- **It never outlives its session**: the lock is over when the session is, however it ends, and when Tilth quits or crashes. When the browser closes, the session goes on and nothing is held until the browser is back. It does not touch the system's own keys, the lock screen or shutting down.
- **What counts as focused**: on the link the time is study, whatever the rules say of the page. So is a look past it that ends by itself within 0.7 s. After that, away from the link is distracted, and no blocked attempt is written. With Tracking off the clock counts everything, as in any session. Idle stays idle. While the link is waited for or unlocked, the ordinary rules hold. Times brought back within 2 s of each other count as one.
- **Privacy**: the link is in Tilth's memory and in the extension's, for as long as the session. It is never written down, logged or shown on a page again, and the extension never sends an address to Tilth: it says only whether the user is on the link. It talks to Tilth alone, through the browser's native messaging and a socket or pipe on this computer, with no network port. The extension may see the addresses of tabs and how a tab got there (`tabs`, `webNavigation`), and can neither read nor change a page. After a restart the link is pasted again.
- **How it is built**: the browser starts Tilth's own program as the extension's host (`nativehost.rs`), which passes messages to the running app and never opens the garden. Tilth cannot call the browser, so the extension tries every half minute and when tabs change, at most every 10 s: after Tilth starts, the browser can take that long to answer.

---

## 3. Architecture

```
tilth/
  CLAUDE.md
  .claude/skills/ascii-art/SKILL.md
  scripts/
    gen-banners.py          # pyfiglet -> assets/banners/*.txt
    check-sprites.ts        # width, charset and colour-mask validator (CI gate)
    yardstick.ts            # how much slower this machine is, which the checks' tight speed limits are multiplied by
    check-world.ts          # seeded world contract: determinism, append-only, pinned land, culling, growth curve, speed (CI gate)
    check-camera.ts         # camera contract: pan, glide, travel limit, the island, pond and plants above the composer (CI gate)
    check-tree.ts           # study tree contract: growth curve, continuity, independence, layout, leaves, pinned shapes, labels, the tree in parts, speed (CI gate)
    check-rain.ts           # goal rain contract: seeded, in at the top, straight down, light, over on time (CI gate)
    check-opening.ts        # the opening's contract: dark at the start, its story in order, the ordinary view and full growth at the end, no jumps, over on time, a skip from any moment, the greeting, no randomness (CI gate)
    check-plants.ts         # base plants: placement fixed by slot, spacing, trunk clearance, the lane, beds; 24 species build the same in any order, heights per rarity; the bed rebuilds only a new plant (CI gate)
    check-animals.ts        # animals: meshes, choice and cap, owl at night, determinism, paused stillness, roaming clear of trunk, plants, edge and avoided boxes, perches, size on screen, cost (CI gate)
    check-decor.ts          # decorations: catalogue, places fixed by seed and id and pinned, what each keeps clear of, all of them above the composer, day and night light, the bed (CI gate)
    check-visitors.ts       # lucky visitors: the catalogue, stretches, visits and lucky rolls against the shared vectors, what luck may do, and the dev store (CI gate)
    check-store.ts          # P2 crediting, P3 goals and streaks, P4 plants and unlocks, P5 rules, classes, samples, auto sessions, the inbox, lock-in and privacy, names, ids, tree order and the dev store against the contract (CI gate)
    fixtures/p4-vectors.json # FNV-1a and hash32 vectors and session draws, read by check:store and plants.rs's tests
    fixtures/visitor-vectors.json # stretches, visits and lucky rolls, read by check:visitors, visitors.rs's and plants.rs's tests
    fixtures/p5-classify.json # rule sets, samples and their classes, and app-name keys, read by check:store and classify.rs's tests
    check-stats.ts          # P6: ranges, filters, every view's numbers and CSV, clock changes, speed on 5 years of data (CI gate)
    check-charts.ts         # P6: chart layout, readouts, painting, names in any script, the time axis, fit to a short window, contrast on the panels' ground, the pigments told apart; and the garden's glyph ramp (CI gate)
    check-link.ts           # the link lock: what is read as a link, what counts as on it, and that the extension and the app agree (id, host name, permissions) (CI gate)
    try-installer.ps1       # installs, starts and uninstalls Tilth on GitHub's Windows machine, and refuses to run anywhere else
    try-app.ts, win-hand.ps1 # called by it: uses the installed Tilth with a real mouse and keyboard (onboarding, tracker, hotkeys, lock-in, widget, tray, export)
    try-mac.sh, try-mac-app.ts, mac-hand.swift # the same on GitHub's Mac, through accessibility and real input (docs/mac-release.md: signing, and opening an unsigned build)
    gen-icon.py             # the app icon in every size (Pillow, then the installed tauri CLI)
    fixtures/p7-import.json # exports good and bad, read by check:store and import_tests.rs
    check-shell.ts          # P7's Settings, visits and widget rules (settings-rules, visits-rules, widget-rules), and the shell's pure rules: search, drag order, hover intent, timer text, onboarding drafts, Collection and notes, P5 rule words and order, Try a title, idle field, focus bar, inbox times and split preview, onboarding apps, the Stats panel's tabs, keys and dates, short names, the goal meter and the bar's fit (CI gate)
  extension/                # the link lock's browser half (2.16), carried inside the app: manifest.json (fixed id), worker.js (keeps the browser on the link), link.js (what counts as on it; pure, used by the composer too), icons
  assets/
    banners/
    sprites/plants/<species>.txt + <species>.color.txt   # not drawn by the P1 renderer; still validated (3.4)
    sprites/animals/<animal>/<frame>.txt + .color.txt
    sprites/decor/
    catalog/species.json    # the 24 species (id, name, rarity, weight), the odds by unbroken run, epicPerWeek, milestones (P4; read by plants.rs and plant-rules.ts)
    catalog/animals.json    # animals (id, name, hours, night, perches), maxDefault and maxLimit (P4)
    catalog/decorations.json # decorations (id, name, hours, look) in the order they are earned (P7b)
    catalog/visitors.json   # lucky visitors (id, name, marks, luck, how long they stay, look), in the order they come (2.15)
    catalog/palettes.json   # colour palettes per sprite id, read by check:sprites
    templates.json          # optional starter templates for onboarding (spec 2.6), generic names only
    catalog/demo.json       # placeholder subjects, drawn only under the ?points, ?subjects and ?live dev flags
    fonts/JetBrainsMono-Regular.ttf, ibm-plex-sans-*.woff2 (Latin, Latin Extended, Vietnamese)
  src/
    main.ts                 # frame loop, input (click, drag, wheel, keys), pause, dev flags
    world/
      world.ts              # seeded endless plots: plot i from (seed, i), growth curve, culling (pure)
    render/
      camera.ts             # orbit camera, fit to window, travel limit, glide, ground under the pointer
      garden.ts             # meshes: island, the study tree's skin, flowers, specks, ground plots at 3 details
      terrain.ts            # plots in view, level of detail, bounded mesh and tile cache
      raster.ts             # triangle rasteriser, depth, lighting, ripple, glint, labels, blit
      ramp.ts               # which 12 glyphs stand for light, from what the engine measured of each (pure; check:charts)
      sky.ts                # sun, moon and stars backdrop from the hour
      sprite-rules.ts       # sprite, mask and banner rules used by check:sprites
      tree.ts               # the study tree's skeleton from seed + points: trunk, limbs, leaf pads, label anchors (pure)
      labels.ts             # where branch labels go on the grid, and the hours text (pure)
      rain.ts               # the goal rain's drops from a seed, the grid's size and the shower's age (pure)
      opening.ts            # the opening's timeline: from the seconds since it began and the tree's size, everything a frame needs; the greeting; the seed's cells (pure)
      vec.ts                # small vector helpers shared by the meshes and the tree
      plants.ts             # base plants: placeFor(slot), species meshes from species.json looks, the PlantBed (level of detail, build budget, grow-in) (pure)
      animals.ts            # animals: posed part meshes from animals.json looks, chooseAnimals (cap, night), the Herd of roaming agents, perches on limb ends (pure)
      decorations.ts        # decorations: places from seed and id, meshes from decorations.json looks, the DecorBed (level of detail, build budget, grow-in) (pure)
      charts.ts             # ASCII bar/line/donut/heatmap/histogram/tiles with meters (P6), the two-line time axis, trailingMean, and `fit` for a short window
    ui/                     # Preact shell (decision 40): shell.tsx (rail, sidebar, panels mount), sidebar.tsx, composer.tsx, panels.tsx, rules.tsx (Rules panel, a subject's keyword rules), inbox.tsx (Review inbox), stats.tsx (the Stats panel: filters, tabs, nine views, charts with readout, table and CSV), onboarding.tsx, bits.tsx (Dot, Icon, Menu, Card, and the patterns later screens build on: Meter, SetRow, Switch, Steps), host.ts (what the garden lends the shell), shell-rules.ts (pure; npm run check:shell), shell.css. shell-rules.ts also holds the Collection's grouping, the plant and animal notes and their queue, the animal limit, and P5's rule words, keyword text, the Try a title verdict, the idle field, the focus bar, the inbox's times and split preview, the onboarding app choices, and the rail's short names, the goal meter and the focus bar's fit.
    ui/settings.tsx         # the Settings panel (P7), with settings.css, settings-rules.ts (pure; check:shell) and settings-desktop.ts (the desktop's state, shared with the composer)
    ui/opening.css          # the opening on the page: the shell unseen while it waits, its parts fading in by the shares main.ts sets, the name and the greeting
    ui/visits.tsx           # the what's-new card, the tour and the recovery page (P7), with visits.css, visits-rules.ts (pure; check:shell) and visits-life.ts (is the window up; when it was last seen)
    ui/blocking.tsx         # the Blocklist's status line and the composer's line where no site can be blocked, with blocking.css and blocking-rules.ts (whether blocking can work, and the one sentence that says why not; pure; check:shell)
    ui/lucky.tsx, lucky.css # lucky visitors (2.15): the composer's line and the Collection's part, with lucky-rules.ts (their words, the meter, the notes; pure; check:shell)
    ui/link.tsx, link.css   # the link lock at the composer: the slip before Start and the line while it runs, with link-rules.ts (what the composer, the widget and the overlay say of it; pure; check:shell) and link-life.ts (its state)
    ui/apps.tsx, apps.css   # the picker of this computer's apps, with app-rules.ts (finding an app as it is typed, and why a sample is Neutral; pure; check:shell)
    ui/titles.tsx           # P8: the window-titles step and row, with titles.css; mac-rules.ts has a Mac's words and choices (pure; check:shell)
    ui/webkit.ts            # P8: what a Mac's own web view needs (focus on click), with webkit-rules.ts (pure; check:shell)
    ui/tour-signal.ts       # how Settings asks for the tour
    overlay.ts, overlay.css # the lock-in overlay's page (overlay.html, a second Vite entry)
    widget.tsx, widget.css  # the mini widget's page (widget.html, a third Vite entry)
    widget/                 # widget-rules.ts (pure; check:shell) and picture.ts (the study tree alone through the garden's renderer)
    state/*-rules.ts (P7)   # desktop-rules, settings-rules, seen-rules and import-rules: the twins of hotkeys.rs and notify.rs, db.rs clean_setting, seen.rs and import.rs (pure; check:store)
    state/types.ts          # the data contract shared with Rust
    state/store.ts          # typed IPC client (invoke + tilth://tick); the dev store outside Tauri
    state/dev-store.ts      # the same contract in the browser, saved to localStorage, for dev runs without Tauri
    state/dev-apps.ts       # the dev store's made-up apps
    state/garden-rules.ts   # crediting, names, ids, tree order (pure; npm run check:store)
    state/plant-rules.ts    # P4 roll, epic cap, legendaries owed, slots, animal unlocks (pure; npm run check:store)
    state/visitor-rules.ts  # 2.15 stretches, who comes when and who is here, the twin of visitors.rs (pure; npm run check:visitors)
    state/classify.ts       # P5 rule matching and a sample's class, the twin of classify.rs (pure; npm run check:store)
    state/engine-rules.ts   # P5 settings and rule checks, the open session's engine (samples, runs, the run bonus, auto subject and close), the inbox's minutes, days and split, lock-in, the twin of engine.rs (pure; npm run check:store)
    state/stats-rules.ts    # P6 stats: ranges, filters and every view's numbers from get_stats's rows, and their CSV (pure; npm run check:stats)
    theme.ts                # font, cell size, sky colours, subject colour generator
  src-tauri/
    src/
      main.rs
      tracker.rs            # sampling thread: the foreground window (active-win-pos-rs, WM_NAME fallback on X11) and idle seconds (user-idle), classed and applied; the title never leaves it
      classify.rs           # rule matching and a sample's class (pure, unit-tested; shared vectors in scripts/fixtures/p5-classify.json)
      engine.rs             # the open session's engine: samples, runs, the run bonus, auto subject and close, lock-in appearances (pure, unit-tested)
      db_p5.rs              # P5 in the database: rules and seeds, samples, auto sessions, the inbox, blocks; db_p5_tests.rs tests it with the marker privacy test
      growth.rs             # points, multipliers (pure, unit-tested)
      streak.rs             # goals, streak days, the streak and freezes (pure, unit-tested)
      plants.rs             # P4 roll, epic cap, legendaries owed, animal unlocks, from the catalogues (pure, unit-tested)
      visitors.rs           # 2.15 lucky visitors: stretches, who comes when and who is here (pure, unit-tested); db_visitor_tests.rs tests them against the database
      lockin.rs             # the always-on-top overlay window on blocked apps, and on an app that keeps the user from their link, shown without focus
      linklock.rs           # the link lock (2.16): its rules without the system (pure, tested in linklock_tests.rs), the thread that watches the app in front while the user is away, and its commands
      linkpipe.rs, nativehost.rs, linksetup.rs # how the browser reaches the app: the socket or pipe, the host a browser starts, and the extension's folder with the browsers' notes
      stats.rs              # reads the rows the Stats screen counts (get_stats), and writes exports to the Downloads folder
      db.rs                 # migrations, queries; plants and unlocks in the close and credit transactions
      db_p4_tests.rs        # P4 planting and unlock rules against the database (cargo test)
      commands.rs           # #[tauri::command] IPC surface
      apps.rs               # the apps on this computer: running ones with a window, then installed; names and keys, no titles
      mac.rs                # P8: a Mac's window-title permission and the front window's title (Accessibility), App Nap, lock screen and idle time, starting again (the decisions are pure and tested everywhere)
      appkit.rs             # P8, macOS only: Dock icon, windows that never take the keyboard, full screen, notifications
      desktop.rs            # P7: the desktop's state, commands and events; close to tray, --hidden, launch at login, the 20:00 check; one worker thread talks to the window system
      hotkeys.rs, tray.rs, widget.rs, notify.rs # P7: the hotkeys (a fourth, 2.16), the tray icon and menu, the widget's window, what is notified and when
      backup.rs, import.rs, seen.rs # P7: backups and recovery, reading an export back, what's new since last seen
    migrations/*.sql        # 001 init, 002 one open session, 003 session_days, 004_plants.sql (P4 unique indexes), 005_detection.sql (rules `flag` and `sort`, sessions `last_study_at`), 006_block_responses.sql (blocks `responded_at`)
    tests/fixtures/p4-rolls.json # roll vectors either side of every cut, read by plants.rs's tests and check:store
```

### 3.1 Data flow
Every 5 s: `tracker.rs` -> `classify.rs` -> update the open session in memory -> if DISTRACT and lock-in mode is on, `lockin.rs` shows the overlay and logs a `blocked` event.
Every 60 s: persist to SQLite and emit `tilth://tick { subject_id, points_delta }`. The frontend then grows the tree in place, rebuilding only the parts of its mesh the tick changed (3.4), and draws the next frame.
When a session ends: if it is planted, `db.rs` rolls its base plant with `plants.rs` inside the same transaction that closes it, writes the `plants` row (and the species' `unlocks` row the first time), and Stop emits `tilth://planted`; the launch-time close plants silently. An auto-detected session goes to `sessions.status = 'inbox'` instead (P5) and plants when the user plants it. Animal unlocks are written in the transaction of the credit that reaches their hours.

### 3.2 IPC commands
Built in P2 (arguments camelCase from JS, results camelCase; errors are short plain strings): `get_garden(legacySeed?)`, `create_section(name)`, `rename_section(id, name)`, `delete_section(id)`, `create_subject(name, sectionId, color?)`, `update_subject(id, patch)`, `archive_subject(id, archived)`, `delete_subject(id)`, `merge_subjects(fromId, intoId)`, `reorder(kind, ids, sectionId?)`, `start_session(subjectId)`, `stop_session()`, `get_settings()`, `set_setting(key, value)`, `list_trash()`, `restore(kind, id)`. Event: `tilth://tick { subjectId, pointsDelta, totalPoints, focusedS }` every 60 s while a session runs, and once more on stop. P3 adds to `get_garden` `today { date, focusedS, goalS, streakDay }`, `streak { current, best, freezeLeft }`, `goals` (7 minutes, Monday first) and each subject's `week` (minutes per local day, today first), and the event `tilth://goal { date, focusedS, goalS }`, sent once a day when the goal is reached. P4 adds to `get_garden` `plants` (live plants in slot order: `{ id, sessionId, species, rarity, slot, plantedAt }`), `unlocks` (`{ kind, ref, at }` by `at` then `ref`) and `animalsMax`, to `stop_session`'s result `planted` (that plant with `isNew`, or null), and the event `tilth://planted` with the same object, sent by Stop only (the launch close plants silently). P5 adds `list_rules()`, `create_rule(input)`, `update_rule(id, patch)`, `delete_rule(id)` (soft; trash kind `rules`), `reorder_rules(ids)`, `list_inbox()`, `resolve_inbox(id, action, subjectId?, splitAt?)` (returns `{ planted, sessions }`, the inbox as it then stands) `lockin_respond(action)`, and for the overlay's own page `lockin_state()` and `lockin_drawn()`; to `get_garden` `inboxCount` and `tracker { on, available }`, and to its `openSession` `source`, `idleS`, `distractedS` and `state`; and the events `tilth://sample { state, subjectId, ruleId, source }` (each sample while a session is open), `tilth://lockin { show, blockId, label, goalLeftS }` and `tilth://inbox { count }` (when the inbox count changes); the dev store gives `window.__tilth.sample({ app, title, idleS })` and `__tilth.track(minutes, sample)` under `?dev`. P6 adds `get_stats()` (the rows the Stats screen counts: sections, subjects, rules, counted sessions with their days, runs and blocked attempts, and `daily`), `export_json()` and `save_csv(name, text)` (both write a new file in Downloads, never over another, and return where it went), the setting `stats.term`, and `runs` (`[startedAt, endedAt]` pairs) on each session of `list_inbox`; the dev store gives `__tilth.demoStats(days, seed)` under `?dev`.

P7 adds, for the desktop, `get_desktop()` (`{ tray, autostart { on, available, move? }, hotkeys [{ action, keys, problem }], widgetOn, closeToTray, notify }`), `set_hotkey(action, keys)`, `record_hotkey(on)`, `set_autostart(on)`, `set_widget(on)`, `toggle_focus()`, `open_garden(compose)` and `quit_app()`; for the data, `mark_seen()`, `get_whats_new()`, `check_import(text)`, `import_json(text)`, `get_recovery()` (`{ kind, reason, backup }` or null) and `recover("restore" | "new" | "again")`; to `get_garden`, `startSubjectId`; and the events `tilth://desktop` (the whole desktop, on any change), `tilth://compose` (focus the composer), `tilth://shown { shown }` (the main window), `tilth://changed` (a session started or stopped anywhere, or another garden is open) and `tilth://edited` (a section, a subject or a setting was changed). `set_setting` refuses `hotkey.*`, `widget.on`, `close.told` and `notify.streak.day`. While the garden is shut, every command about it fails with "The garden is not open."

2.15 adds `visit` and `stretchS` to `get_garden`, and `luck` to the plant that `stop_session`, `resolve_inbox` and `tilth://planted` give. There is no event of its own: a tick makes the page read the garden again.

`list_apps()` (`[{ name, key }]`: apps with a window first, then installed ones, each by name; 3 s at most; it works while the garden is shut) feeds the Rules panel's pickers.

P8 adds `titles` (`"on" | "off" | "lost"`) to `get_garden`'s `tracker`, `mac` (whether this is a Mac) and `titlesList` (on a Mac, `"accessibility" | "control" | "override"`: the name this macOS gives the permission's list) to `get_desktop`, the commands `ask_titles()` and `restart_app()`, the event `tilth://settings` (open Settings, from the app's menu), and the setting `titles.had`, which this device keeps through an import and `set_setting` refuses. The dev store shows a Mac under `?mac` and its permission under `?titles=off` or `lost`. `tilth://changed` is also sent when macOS gives or takes the permission; under `?dev`, `__tilth.devStore.allowTitles(bool)` does that.

The link lock (2.16) adds `start_session(subjectId, link?, whole?)`, `get_link()` (`{ phase: "off" | "waiting" | "on" | "unlocked", browser, away, stuck, lost, returns, keys }`, never the link), `link_do(action)` (`"relock"`, `"back"` or `"here"`; unlocking is the hotkey's alone) and `set_up_link()`, a fourth row, `link`, in `get_desktop`'s `hotkeys`, and the event `tilth://link` (that state, on any change). The dev store makes the browser up: `?link=ready` has it answer, and under `?dev` `__tilth.linkBrowser(name | null)` lets it come and go, `turnLink()` is the hotkey and `linkIs(patch)` shows any other state.

### 3.3 Schema (SQLite, migration 001). Sync-ready.
Rules that make later sync possible: every row has a **UUIDv7 `id`**, `updated_at`, `deleted_at` (soft delete) and `device_id`. Never hard-delete; the trash shows rows with `deleted_at` set. Times are Unix milliseconds in UTC; dates are local `YYYY-MM-DD`.

```sql
CREATE TABLE sections (id TEXT PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, deleted_at INTEGER, device_id TEXT NOT NULL);
CREATE TABLE subjects (id TEXT PRIMARY KEY, section_id TEXT REFERENCES sections(id),
  name TEXT NOT NULL, color TEXT NOT NULL, sort INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL, deleted_at INTEGER, device_id TEXT NOT NULL);
CREATE TABLE rules (id TEXT PRIMARY KEY, kind TEXT CHECK(kind IN ('allow','block','map')),
  match_on TEXT CHECK(match_on IN ('app','title')), pattern TEXT NOT NULL, label TEXT NOT NULL,
  subject_id TEXT REFERENCES subjects(id), enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL, deleted_at INTEGER, device_id TEXT NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, subject_id TEXT REFERENCES subjects(id),
  source TEXT CHECK(source IN ('manual','auto')), started_at INTEGER NOT NULL, ended_at INTEGER,
  focused_s INTEGER NOT NULL DEFAULT 0, idle_s INTEGER NOT NULL DEFAULT 0,
  distracted_s INTEGER NOT NULL DEFAULT 0, longest_run_s INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 0,
  status TEXT CHECK(status IN ('open','inbox','planted','discarded')) NOT NULL,
  updated_at INTEGER NOT NULL, deleted_at INTEGER, device_id TEXT NOT NULL);
CREATE TABLE runs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id),
  started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL, ended_by TEXT);   -- unbroken focus runs, of every closed session, discarded ones too (stats join sessions and leave out status 'discarded'). A run of no length marks where a sleep with no run open began (ended_by 'sleep'), or where idle or distracted time after it began
CREATE TABLE blocks (id TEXT PRIMARY KEY, session_id TEXT REFERENCES sessions(id),
  rule_id TEXT NOT NULL REFERENCES rules(id), at INTEGER NOT NULL,
  response TEXT CHECK(response IN ('back','allow5','ignored')), device_id TEXT NOT NULL);
CREATE TABLE plants (id TEXT PRIMARY KEY, session_id TEXT REFERENCES sessions(id),
  species TEXT NOT NULL, rarity TEXT NOT NULL, slot INTEGER NOT NULL, planted_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, deleted_at INTEGER, device_id TEXT NOT NULL);
CREATE TABLE tree (id TEXT PRIMARY KEY, seed INTEGER NOT NULL, total_points INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, device_id TEXT NOT NULL);
CREATE TABLE unlocks (id TEXT PRIMARY KEY, kind TEXT CHECK(kind IN ('species','animal','decor')),
  ref TEXT NOT NULL, at INTEGER NOT NULL, device_id TEXT NOT NULL);
CREATE TABLE daily (date TEXT PRIMARY KEY, focused_s INTEGER NOT NULL, goal_s INTEGER NOT NULL,
  streak_day INTEGER NOT NULL, freeze_used INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
CREATE TABLE events (id TEXT PRIMARY KEY, at INTEGER NOT NULL, type TEXT NOT NULL, payload TEXT);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
-- migration 003 (P3): the counted seconds each session put on each local day, for a subject's week
CREATE TABLE session_days (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id),
  date TEXT NOT NULL, focused_s INTEGER NOT NULL, updated_at INTEGER NOT NULL, device_id TEXT NOT NULL);
CREATE UNIQUE INDEX session_day ON session_days(session_id, date);
-- migration 004 (P4): at most one plant per session, and each species or animal found once
CREATE UNIQUE INDEX plant_per_session ON plants(session_id);
CREATE UNIQUE INDEX unlock_once ON unlocks(kind, ref);
-- migration 005 (P5): a rule's flag ('manual' allow, 'mapped' block) and order; an auto session's last STUDY sample, so a launch can close it there
ALTER TABLE rules ADD COLUMN flag TEXT CHECK(flag IN ('manual','mapped'));
ALTER TABLE rules ADD COLUMN sort INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN last_study_at INTEGER;
-- migration 006 (P6): when Back to work or Allow 5 min was pressed
ALTER TABLE blocks ADD COLUMN responded_at INTEGER;
```
No column ever holds a raw window title or URL. A rule's `label` is the user's own name for it ("YouTube").

### 3.4 Renderer
The garden is real 3D geometry drawn as glyphs by a software renderer on a 2D canvas (2.9).

- **Meshes** (`garden.ts`): the island, the tree, the island's flowers, floating specks and every ground plot, with its scenery trees, small things and flowers, are built as triangle meshes. Each vertex carries its place, normal, colour (a tone on a shared colour ramp), the moment it grows in, baked shade, how far it sways, and a kind that sets how it is lit: solid, sheet (petals and leaves, lit on both sides), bush (a leaf clump lit as one mass) or speck. The same things and seed always give the same mesh. A plot's wild flowers near home are built quieter (`quietAt`, decision 45): from the plot's centre alone, 1 within 14 units of the trunk and easing (smoothstep) to 0 at 22, each flower is scaled to `min(0.7, 1.15 / (tall + 1.9 * scale))` of its size and its baked light to 0.62, both eased by that share. Which flowers stand is still decided at full size, and a quiet stem keeps its full-size stem's sides, so the mesh keeps its vertices, triangles, tones and ramps, only smaller and dimmer. The study tree's skeleton comes from `tree.ts` (2.2) and `buildTree` skins it with bark, twigs and leaf clumps; each limb draws its own random numbers from its id, so rebuilding a grown tree does not reshuffle the bark. The tree uses the garden's seed and the store's subjects, in the user's order (each section in turn, then subjects in no section), each branch keyed by the subject's id. The tree draws at most 7,000 leaves. Under that nothing is thinned. Past it (about 16 subjects of 100 hours each) each subject with a branch may have an even share, and a crown that asks for more is thinned to it, so a frame's cost stays bounded however much is studied. Then a minute of study thins no other crown; a new subject's first branch takes its share from the others. The app keeps the tree as separate meshes (`TreeMeshes`: the trunk, one mesh per subject, the sprout's tuft) and rebuilds only the parts a growth tick changed; laid end to end they are `buildTree`'s one mesh, which `check:tree` asserts.
- **Camera** (`camera.ts`): orbits a target on the ground with a 30 degree field of view. Turn and tilt come from dragging (tilt is clamped), plus a slow idle drift; distance is 0.3 to 1.4 times the home distance, and coming close lowers the gaze to the flower heads. A click lands on the surface drawn under the pointer, or on a ground plane where nothing is drawn. Travel glides on a critically damped spring: a click's glide settles within a cell in under a second, and a long trip, such as Home from the edge of a big garden, in up to about 1.5 s. In the garden the foot of the window belongs to the composer: `Rig.fit` is told how much it covers (`COMPOSER_PX`, 68, which must follow `shell.css`, and one glyph row) and looks lower by just what lifts the island's edge above it. Once the tree is about 10 units tall there is no sky to spare for that, and it also stands back, which costs a tall tree up to 10 % of its size. The widget covers nothing.
- **Rasteriser** (`raster.ts`): triangles are filled into a depth buffer at 2 x 2 samples per cell, with depth tested per sample and light and colour interpolated across each triangle.
- **Lighting**: one key lamp high and to the left that turns with the camera. Petals seen from behind are lit more weakly and pick up a rim at grazing angles. Cells with something nearer just up and to the left are shaded; open air there gives them a lit rim.
- **Glyph ramp** (`ramp.ts`): at startup the engine's own drawing of each printable ASCII glyph is measured for its ink and how evenly it is spread, and 12 are taken, lightest to heaviest. They are the house ramp, `` `'~/\vCSQ%MW ``, the same at every scale and in every engine: engines draw glyphs a little differently, and a free choice gives each screen letters of its own, with specks and question marks in the sky in some. A house glyph is kept while its ink is within 2 levels of its place, else the nearest free glyph stands in. A cell's glyph comes from its light and from how many of its samples are covered, so edges thin out, with a 2 x 2 dither between steps. A glyph whose ink lies in a single row (a lone dash, or a glyph the cell cut down to one row) is never picked. `check:charts` holds the choice against measurements recorded from Chromium and WebKitGTK (`fixtures/ramp-measures.json`).
- **Colour**: every glyph takes the colour of the nearest surface in its cell, in 16 shades per colour; the top shades lift toward white for rims and fresh growth. A quarter-size copy of the frame is blurred and tinted warm by day or cool by night for a glow, drawn at about a quarter strength (`GLOW` 0.35 under the layer's 0.7 opacity, the look the owner picked on 2026-12-13) so it never fills the gaps between glyphs; black stays black.
- **Cells**: 7 x 10 CSS px (`CELL` in `theme.ts`), rounded to whole device pixels so glyphs stay crisp. Glyphs are kept as alpha masks and blitted into one pixel buffer per frame.
- **Depth and haze**: light dims by up to half with distance in front of the target. Past a far distance the land thins out cell by cell to black, which also bounds what a frame can show (2.13).
- **Sky** (`sky.ts`): fills the cells the garden leaves empty. The sun is up from 06:00 to 18:00; at night a shaded moon and seeded stars. The disc climbs the left of the sky, highest at midday or midnight. It follows the real clock, rebuilt every 15 s and when the window comes back.
- **The opening** (`opening.ts`, played by `main.ts`; `[DEFAULT, 2026-12-24]`, at the owner's word that the garden should not pop straight into the tree): once a launch, when the window first comes into sight, about 4 s.
  - **The story**: black; a seed of light falls to the tree's foot (0.1 to 0.8 s); its light runs out from there as a sphere (the wake: nothing outside it is drawn, its edge comes out cell by cell behind a bright front), across the island by 1.35 s and past everything in sight by about 3 s; the ground wakes from the middle outward and the tree rises from its foot on its own grow value (a sprout in 1.3 s, a full tree in 2.45 s); the camera begins at 0.52 of its distance, turned 0.3 rad and 0.07 rad lower, and is back at the ordinary view by 3.45 s; the sky comes out cell by cell; "Tilth" and a greeting by the hour ("Good morning" from 5, "Good afternoon" from 12, "Good evening" from 18) stand from 2.05 to 3.65 s; the rail arrives at 3.5 s, the top line and the composer 0.13 s apart, each over 0.42 s; over at 4.18 s.
  - **When**: its clock starts with the first frame drawn, so a start hidden at login plays it at the first showing, and reopening from the tray never plays it. None with motion paused or reduced, on the recovery page, or under `?grow=`. Hidden while it plays, it is over when the window comes back.
  - **Ending it**: any key, press or wheel, and `tilth://compose` and `tilth://settings`. The shell can be used at once and everything settles within 0.2 s, the camera easing the rest of its way. A key is not swallowed; a press or the wheel aimed at the shell while it could not be seen is.
  - **The shell** is `visibility: hidden` until it arrives (`data-opening="wait"` on the root, set before the shell is mounted), then fades in by shares that `main.ts` sets as custom properties (`opening.css`). Onboarding is put up when the shell arrives; notes, the what's-new card and the tour wait for the end. Nothing extra is said to screen readers.
  - **The camera** is the rig's own seen from elsewhere (`Rig.seen`): the rig is never moved, so the opening ends exactly on the ordinary view and keeps whatever the user did meanwhile.
  - **The name** and a greeting by the time of day stand on a slip of paper at the foot of the window, where the composer arrives as the slip goes, so they read over a garden of any size and never cover the tree. The seed is a bright core with a cell of light to each side and a tail above, and where it lands its light opens into the mark's three strokes.
  - **No stutter**: while it is still dark, frames build the land for the views to come (16 ms a frame at most), so the frames after it cost what the garden's cost at rest.
  - **Replay growth** replays the growth and camera under the shell (3.8 s); so does another garden put in this one's place. Far out on the land, the seed lands where the view rests.
- **Growth and sway**: new growth flashes brighter. While the tree grows, the parts of its mesh that changed are rebuilt from the new points (most of them while the trunk still grows, under about 73 hours in all; after that only the studied subject's), the newest growth glints (2.2) and the camera's framing follows the tree's height. Each vertex sways by its own amount on a shared wind wave, phased by its place so neighbours move together like a gust, more with height and distance from the trunk.
- **Ripple**: a ring spreading 6 units from the clicked place (a crown as well as the ground) over 0.6 s, lighting the glyphs it crosses and making them heavier.
- **Goal rain** (`rain.ts`, 2.9): a shower builds up over 1.5 s, holds and dies away over its last 4 s. Each drop falls from just above the grid, every fall in a new seeded column, and a fall starts only while the shower is heavy enough, so drops never appear mid-air. Drops are drawn after the garden and before the labels, each replacing its cell with a pale `'`. Each shower has its own seed. Until P3 knows the day's goal, `?rain` starts one on opening.
- **Labels** (`labels.ts`, `raster.ts`): each branch label is projected from an anchor above its subject's crown and written into the grid as real text on a black plate, one letter a cell, in any script the system fonts cover. A name is drawn smaller than the ramp's glyphs, so the tails of its letters and its brackets are whole and its letters keep their shape, each in the middle of its cell. A wide letter (CJK) takes two cells, centred and shrunk to fit when taller, and an accented capital is pressed down until it fits under the cell's top; a mark that hangs lower than a `g` does is cut at the cell's bottom. A run in a joining, right-to-left or headline script (Arabic, Hebrew, Devanagari, Bengali and the like) is drawn whole, fitted to the cell's height and given the cells it then needs, so it reads in order and its letters join. Far away a label dims with its crown to the crown's dimmest colour, fades as the crown's cells thin out, and goes when almost none are left; its black plate fades with it. Heavier subjects are placed first; a label that would touch another moves up or down a few rows or is left out, and a placed label holds its cell against small drifts of the camera.
- **Frame loop**: at most 30 fps on average, on a fixed grid, so the slack allowed for an early frame never adds up past 30 on any display; a new window size is applied by the next frame the grid lets through. No frames while the window is hidden; coming back starts them again. When motion is paused (the switch in Settings, remembered between runs) or the OS asks for reduced motion (the switch is disabled and a note says why), sway, drift, the opening, the glide, the ripple and the rain stop, the finished garden shows, and a frame is drawn only when something changes. Each drawn frame repaints every cell.
- **Base plants** (`plants.ts`, decision 41): every species is built as a mesh from its `look` in `species.json` (a form of its own for each species, height, size, colour stops, and optional accent, nod, leaves, stem, tints, spots, brightness and sparks), through `garden.ts`'s flower builders (`buildWith` lends them as a `Kit`). Plants within 6 units of the camera's target are whole (about 180 to 930 vertices); further ones are a stalk and one shape as wide as the plant (18 to 20 vertices), in the species' colours, dimmer past the island. A legendary stands on a low pool of its own light, and its whole mesh carries a halo (below), so it is the first thing seen from the opening camera. Meshes are built when first in view within a per-frame budget, at most 300,000 vertices are kept (least recently shown dropped first), and adding a plant builds only that plant. A new plant grows in over 1.5 s and glints; with motion paused it simply appears.
- **Animals** (`animals.ts`): each is built once as a few rigid parts (body, head, ears, wings, legs, tail) and posed each frame. A `Mesh` may carry a `pose` (a turn, one uniform scale and a move), applied in `raster.project` after growth and sway, so nothing is rebuilt per frame (about 0.25 ms a frame for 5 animals). A mesh may also carry a `halo` number: cells next to it where something further back shows are left black, which lifts a small animal off the busy grass. Animals use 1 to 7, legendary base plants 20.
- **Decorations** (`decorations.ts`, 2.5): built and kept as base plants are, each once, from its `look`. Within 16 units of the camera's target one is whole, further off a plain shape. Lanterns have a day and a night mesh, and the old one shows until the new one is built. Laying out a garden takes up to about 100 ms, once. Animals get them as circles to walk round.
- **The store in the garden** (`main.ts`): `setPlants(Garden.plants)`, `setAnimals(the animal unlocks, Garden.animalsMax)` on every read, and `celebrate()` when the open session ends.
- **Dev flags** in the address: `?fps` (frame cost readout), `?grow=0.5` (a still at that growth), `?yaw=40`, `?zoom=2`, `?hour=22`, `?points=600` (growth to show), `?seed=7` (which garden), `?cell=3` (glyph width in CSS px), `?glow=1` (share of the glow layer), `?subjects=9` (how many placeholder subjects), `?dev` (exposes `window.__tilth`, with `skip(minutes)` to move the dev store's clock), `?leaf=0.1` (leaf density of every branch), `?live=30` (points a second studied in the first subject, to watch the tree grow), `?rain` (the goal rain), `?plants=24` (demo plants, slot i taking species i mod 24; the land grows to fit them), `?animals=all` or `?animals=snail,rabbit` (unlocked animals), `?animalsMax=5` (the cap), `?visitor=gold-hare` (a lucky visitor, 2.15; `none` for none), and `?decor=all` or `?decor=bench,pond` (decorations). The last five override the store's. `?opening=1.5` holds the opening still at that second, and `?opening=0` leaves it out. P7 adds `?recovery=damaged`, `busy` or `newer`, `?tray=0`, `?installed=0` and `?hidden`; P8 `?mac`, `?titles=off` or `lost`, `?list=control` or `override` (the name that macOS gives the permission's list), `?stays=0` (not in Applications yet) and `?webkit` (the page as a Mac's web view gets it); under `?dev`, `__tilth.shown(bool)` hides and shows the window and `/widget.html?dev` has its own `__tilth`.
- **Sprite files**: `assets/sprites/` is not drawn by the garden. Base plants and animals are meshes (decision 41). `npm run check:sprites` still validates those files and the banner (single-width charset, equal line widths, colour masks against `catalog/palettes.json`); the plant and animal sprites can be deleted once the owner agrees.

### 3.5 Tracker edge cases
- Screen locked or system asleep: end the current run and count nothing. Windows shows its lock screen as an app in front (LockApp); it counts as no window once the last input is 5 s old.
- Windows cuts a window title at 254 characters, so a rule that looks for words past that does not match.
- Laptop lid reopened: reset idle and do not backfill.
- Manual session with a distracting app in front: focus pauses, the lock-in overlay shows, and the session stays open.
- Two monitors: only the foreground window counts.
- Lock-in overlay: it must never steal focus while you type in an app on the allowlist, and it closes itself at the next sample (5 s at most) that finds something in front that is not blocked. Sitting idle does not close it. Over an app that keeps the user from their link it stays until they are back, unlock or stop.
- Link lock: the browser itself in front without the link (a file picker, another profile's window) is sent back once and never covered. A page that keeps leaving by itself lets the lock go for 3 minutes.
- macOS: reading other apps' window titles needs the Accessibility permission (or Screen Recording from before). Without it, fall back to rules on app names only and show a one-time explainer.
- macOS: when the app in front does not answer for its title in 0.8 s, a look that would be neutral is skipped, two in a row at most, so a busy browser keeps the overlay on a blocked site. After that an app that never answers gives samples again, and rules on its name always work at once.

---

## 4. Build phases

Each phase ends with `npm run check` passing (typecheck, `check:sprites`, `check:world`, `check:camera`, `check:tree`, `check:rain`, `check:opening`, `check:plants`, `check:animals`, `check:decor`, `check:visitors`, `check:store`, `check:stats`, `check:charts`, `check:shell`, `check:link`, clippy, `cargo test`) and a short demo note in `CHANGELOG.md`.

| # | Phase | Done when |
|---|---|---|
| P0 | Scaffold | The Tauri window opens on Windows; a static ASCII scene renders; the banner is generated; `check:sprites` exists |
| P1 | Renderer | The garden draws as dense shaded 3D ASCII on black at 7 x 10 px cells (2.9, 3.4; 6 x 12 when it closed); the sky follows the real clock (sun by day, moon and stars at night); leaves and flowers sway; Pause motion and the OS reduced-motion setting stop all motion; frames are capped at 30 fps and stop while the window is hidden; the world grows outward from the point total in seeded plots (2.13) and `check:world` passes; a click glides the camera to the clicked spot with a ripple, drag turns, the wheel zooms, arrow keys and Home move the view; memory stays bounded however large the world grows |
| P2 | Data + manual sessions | Migrations; onboarding where you enter subjects and sections; drag-sorting; Start/Stop focus; the app survives a restart |
| P3 | Tree + growth | `tree.ts` draws the same tree every time from seed and points (built early, see the note below); growth appears live during a session; leaves thin when a subject is neglected; multipliers; streaks; goals per weekday; tests for every rule |
| P4 | Plants + animals | Species catalogue (24+), rarity rolls, the Collection screen, animals with unlocks, the on-screen cap and avoidance |
| P5 | Detection + lock-in | Tracker, idle, allow/block/map rules UI, auto-sorting, Review inbox, lock-in overlay, blocked-attempt log; a test that searches the DB for window-title text and finds none |
| P6 | Stats | `charts.ts` (bar, stacked, line, donut, heatmap, histogram, tiles); every view in 2.10; filters; CSV/JSON export |
| P7 | Desktop presence + release | Tray, widget, autostart, hotkeys set in Settings, notifications, trash, what's-new card, tour, NSIS installer |
| P7b | Decorations | A decoration or an animal for every 10 total hours from 10 to 250 (2.5): earned in both stores, drawn in the garden in places fixed by the seed, announced, listed in Stats; `check:decor` passes |
| P8 | macOS port | Universal build, menu bar, window-titles permission flow (Accessibility), `Cmd` hotkeys, notarization (needs an Apple Developer account) |
| P8b | Garden cards | A garden can be saved as a small file and sent to a friend, who opens it in Tilth and walks through it, read only (2.14). Needs no server and no account; the same card made from the same garden always shows the same garden; a card holds nothing 2.14 leaves out, which a test asserts |
| P9 | Sync (later) | Owner chooses the backend. Schema is already ready: UUIDs, `updated_at`, soft deletes, `device_id`. Merge rule: last write wins per row; points are re-added up from the sessions |
| P10 | Visiting gardens (later) | Accounts, friends, a read-only view of a friend's tree and plants. Stats are shared only when the owner opts in; rules and blocked sites are never shared |
| P11 | Public release (later) | Code signing (Windows certificate, Apple notarization), auto-updater, every UI string kept in one file so it can be translated, a crash-report opt-in, the link lock's extension in the Chrome Web Store |

GitHub Actions runs `.github/workflows/windows.yml` on every push to a pull request and to `main` (a push to `main` that changes nothing but docs is skipped; on a pull request GitHub looks at all of its changes, so there even such a push runs): both halves of `npm run check` on Windows, and the NSIS installer built, installed, used, upgraded and uninstalled. Using it (`scripts/try-app.ts`) is a real mouse and keyboard on onboarding, launch at login, the tracker, hotkeys, lock-in, the widget, minimizing, the tray, export and quitting. The installer and screenshots are kept 14 days on the run's page. That machine is Windows Server 2025 with one small screen at 100 %, so several monitors, display scaling, the lock screen, sleep, notifications as they pop up, a real login and SmartScreen's warning still need a real PC.

`.github/workflows/macos.yml` does the same on a Mac: both halves of the check, and one app for Apple silicon and Intel, installed from its disk image and used (`scripts/try-mac-app.ts`) with a real mouse and keyboard and through what VoiceOver reads: onboarding, launch at login, the window-titles permission given while Tilth runs, the restart, a YouTube video and YouTube's home page blocked in Safari, Chrome, Firefox and Edge, the tracker, hotkeys, lock-in, the widget, full screen, the menu bar, export, quitting, a session locked to a link in Chrome for Testing (the everyday Chrome lets no script add an extension) and the Intel half under Rosetta. The permission is written into macOS's own list by the test, in the order the switch does it; the switch itself needs a real Mac. On GitHub's Intel Macs with macOS 26 the icon service never answers, not even for TextEdit, and every app that needs an icon stands still with it; so the app is used on one with macOS 15, and the test asks for icons first and says so when a Mac gives none. GitHub runs short of Apple silicon Macs, and drops a job that has waited 15 to 60 minutes for one, so the app is built and used on both kinds of Mac (`App` and `App on Intel`) and the two halves of the check run on Intel ones. That machine is one small screen at scale 1 with no trackpad, so a Retina screen, several monitors, a pinch, the lock screen, sleep, notifications, a real login and macOS's warning at the first start still need a real Mac. The two are macOS 26 and 15, so macOS 27 and 27.3's new permission list need one too.

Do not start a phase until the one before it meets its "done when".

One exception, made at the owner's request on 2026-12-19: the renderer half of P3 (`tree.ts`, the tree's mesh, the glint on new growth, branch labels and `check:tree`, and on 2026-12-20 the goal rain and `check:rain`) was built before P2, because it needs no database. It runs on placeholder subjects and the `?points=` and `?live=` flags. P2 closed on 2026-12-21, and the rest of P3 was built on real data: leaf density from real days, multipliers, streaks, goals per weekday, and the rain when a goal is hit. P3 closed the same day, and P4 the same day too. P5 and P6 closed on 2026-12-22, and P7 on 2026-12-24. P7b (decorations, which no phase listed) opened the same day at the owner's word; it closed the same day. P8 opened the same day too. The link lock (2.16), which no phase listed, was built during P8 at the owner's word.

---

## 5. Conventions for Claude Code

- TypeScript `strict`; no `any` without a comment explaining it. Rust: `clippy -D warnings`.
- Pure logic (`classify.rs`, `growth.rs`, `streak.rs`, `plants.rs`, `visitors.rs`, `tree.ts` maths, `world/world.ts`, `garden-rules.ts`, `plant-rules.ts`, `visitor-rules.ts`, `stats-rules.ts`, `settings-rules.ts`, `visits-rules.ts`, `widget-rules.ts`, `blocking-rules.ts`, `app-rules.ts`, `lucky-rules.ts`, `link-rules.ts`, `extension/link.js`, the `Lock` in `linklock.rs`) does no I/O and is fully unit-tested (`world.ts` by `npm run check:world`, `tree.ts` and `labels.ts` by `npm run check:tree`, `rain.ts` by `npm run check:rain`, `opening.ts` by `npm run check:opening`, the P2 to P4 rules in `garden-rules.ts` and `plant-rules.ts` and the dev store by `npm run check:store`, `stats-rules.ts` by `npm run check:stats`, the layout half of `charts.ts` by `npm run check:charts`; `db.rs`, `growth.rs`, `streak.rs` and `plants.rs` by `cargo test`). The roll's hash vectors are shared by both halves (`scripts/fixtures/p4-vectors.json`, `src-tauri/tests/fixtures/p4-rolls.json`).
- Art lives in `assets/` as text, never inline in code. Run `npm run check:sprites` after touching any art.
- Nothing personal is hard-coded: no subjects, names or schools in the code. Seed values live in `assets/seeds.json`.
- UI copy: plain and short, with no em dashes and no emoji.
- No inline style or script (CSP). Tauri applies `devCsp` only to its own asset protocol, so the dev server sends it itself, on every response (`vite.config.ts`): a dev run breaks on an inline script just as the built app does. Inline styles still pass in dev, since Vite injects its own, so grep `dist/index.html` after a build.
- Never log or store raw window titles or URLs.
- Make small commits, one concern each. Update this file when a decision changes.
- Check current docs before using any crate or plugin API; the Tauri 2 APIs differ from Tauri 1.

```bash
npm run tauri dev       # run
npm run check           # typecheck + sprites + world + camera + tree + rain + opening + plants + animals + decor + visitors + store + stats + charts + shell + link + clippy + cargo test
npm run check:web       # the same without Rust; check:rust is clippy and cargo test alone
npm run check:world     # seeded world contract only (Node, no browser)
npm run check:tree      # study tree contract only (Node, no browser)
npm run check:rain      # goal rain contract only (Node, no browser)
npm run check:opening   # the opening's contract only (Node, no browser)
npm run check:plants    # base plants contract only (Node, no browser)
npm run check:animals   # animals contract only (Node, no browser)
npm run check:decor     # decorations contract only (Node, no browser)
npm run check:visitors  # lucky visitors contract only (Node, no browser)
npm run check:store     # P2 to P4 rules and the dev store (Node, no browser)
npm run check:stats     # P6 ranges, filters, every view's numbers and CSV (Node, no browser)
npm run check:charts    # P6 chart layout, readouts and painting (Node, no browser)
npm run check:shell     # the shell's pure rules (Node, no browser)
npm run check:link      # the link lock's rules, and that the extension and the app agree (Node, no browser)
npm run tauri build     # installer
py -3 scripts/gen-banners.py
py -3 scripts/gen-icon.py   # the app icon, after a change to the mark
```

---

## 6. Decision log
| # | Decision |
|---|---|
| 1 | Name: Tilth |
| 2 | Grows from the manual timer and from auto-detection; auto sessions go to the Review inbox |
| 3 | One central tree that grows slowly outward, one branch per subject; one base plant per session. Amended 2026-12: the land around it holds scenery trees and other life, and the study tree stays the only one that grows from study (see 2.13) |
| 4 | Sessions under 10 minutes don't count |
| 5 | Growth pauses after 2 minutes idle |
| 6 | Distractions pause growth and never damage the garden |
| 7 | Neglected subjects thin out after 3 days and never die |
| 8 | Daily goal can be set for each weekday |
| 9 | One streak freeze per week |
| 10 | 24+ coloured species across 5 rarities; animals roam with a cap of 3 |
| 11 | Users enter their own subjects; built for anyone |
| 12 | Allowlist seeds: Google Docs, RevisionDojo, Google |
| 13 | Default blocklist |
| 14 | Auto-sorting by keyword plus user-sortable sections |
| 15 | YouTube counts only when the title matches a subject |
| 16 | Raw window titles are never stored |
| 17 | Chrome extension in v2, merged with Focus Lock. Amended 2026-12-24 (decision 54): a small one for the link lock comes now; rules on exact URLs stay v2 |
| 18 | One theme: dense shaded 3D ASCII on black, readable glyphs (changed 2026-12-12 from "one paper theme, no dark theme"; glyph size picked 2026-12-13; see 2.9 and decision 52) |
| 19–23 | Medium detail, motion with pause, real clock, sound off, box and block characters allowed |
| 24–26 | Main window plus widget, tray, launch at login |
| 27 | Hotkeys set in Settings |
| 28 | Default notifications |
| 29 | Free timer, no Pomodoro |
| 30 | Rich ASCII stats |
| 31 | Google Calendar in v2 |
| 32 | CSV and JSON export |
| 33 | Auto-sync later, schema ready now |
| 34 | Visiting gardens later |
| 35 | Milestone unlocks |
| 36 | Public release later |
| 37 | The garden grows outward without limit: one ground plot per 4 points in rings around the one tree; each garden draws a random seed once, and plot `i` depends only on the seed and `i` (see 2.2, 2.13) |
| 38 | Click glides the camera to the clicked spot with a ripple through the glyphs; drag turns, wheel zooms (see 2.9). The spot is whatever is drawn under the pointer (a flower, a tree, the ground), not the ground behind it (confirmed by the owner 2026-12-24) |
| 39 | The study tree's size and pace `[DEFAULT]`: the trunk tops out at 10 units near 58 total hours; a subject's branch reaches 6.5 units at about 18 hours and eases toward 8.5 after that. Growth is continuous: study only ever lengthens limbs and opens buds (see 2.2) |
| 40 | The app shell (2026-12-21): calm by default, the garden fills the window with a slim icon rail and a floating composer; the pointer on the rail (or a drag from the left edge) slides out the full sidebar of sections and subjects from `design/shell`. Replaces the bottom dock (see 2.8, 2.11) |
| 41 | Base plants and animals are 3D meshes drawn through the glyph renderer, like the rest of the garden, not flat sprites (2026-12-21). Opus built them and Fable restyled them on 2026-12-23, with the shell and the charts |
| 42 | The island's eleven placeholder flowers are removed (2026-12-21, closes 7.E). A new garden is the island, its grass and the sprout; every flower on the island is a base plant someone earned. The wild flowers of the outer land stay |
| 43 | Google Search on the allowlist counts only during a manual session; Docs, Classroom, Slides and Sheets always count (2026-12-21, closes 7.A) |
| 44 | The lock-in overlay shows during manual sessions only; in an auto session a blocked app pauses focus and nothing is covered (2026-12-21, closes 7.B) |
| 45 | The outer land's wild flowers nearest the island are made shorter and dimmer, so earned base plants stand out; base plants and their slots stay as they are (2026-12-21, closes 7.F; amends decision 42) |
| 46 | The island keeps 48 base plants at their readable size; later plants stand in beds on the land (2026-12-21, closes 7.G) |
| 47 | Decorations get a short phase of their own, P7b, before the macOS port (2026-12-24; see 2.5) |
| 48 | Garden cards, a garden saved as a file that a friend can open and walk through, get a phase of their own, P8b, right after the macOS port and before sync (2026-12-24; see 2.14). Live friends stay P10 |
| 49 | The shell's look is Daylight: light green paper, deep green ink, Nunito, round subject badges; the garden itself stays on black (2026-12-24, picked by the owner over a dark green one, Moss). Changed the same day by decision 53 |
| 50 | On a Mac, Accessibility is the one permission Tilth asks for, because it gives the front window's title in every app and browser. The browser extension stays v2 (2026-12-24, at the owner's word that blocking must work in every browser). Amended the same day (decision 54): an extension comes for the link lock alone, and rules still go by titles |
| 51 | Lucky visitors: a long stretch of study brings an animal that boosts Collection luck (2026-12-24, asked for by the owner; see 2.15). The first mark, 2 hours, is the owner's; the two stronger visitors, the luck, the stay and the breaks are `[DEFAULT]` |
| 52 | The glyph cell is 7x10, a letter's own shape, instead of 6x12, because the owner found the garden stretched upward (2026-12-24; see 2.9) |
| 53 | The shell's look is Night: one near-black world with the garden, bone ink, no hue but a subject's own, because the owner found light green on black looked machine-made (2026-12-24; see 2.9). The owner asked for the change; the look itself is `[DEFAULT]` until they have seen it |
| 54 | The link lock is built now, with a small browser extension for Chrome, Edge and Brave (2026-12-24, by the owner; amends 17 and 50; see 2.16) |

## 7. Still open
- A. Closed 2026-12-21 (decision 43): Google Search counts only during a manual session; Classroom, Docs, Slides and Sheets always count.
- B. Closed 2026-12-21 (decision 44): the lock-in overlay shows during manual sessions only.
- C. Closed 2026-12-12: the Paper theme is retired and the one theme is black (2.9), so the question no longer applies.
- D. The tree's mature size and pace (decision 39) are defaults: is about 18 hours for a full branch and 58 hours for a full trunk the right pace? What the cap costs: past about 40 hours in one subject the tree shows a change only every 10 hours or so, and past a few hundred hours it shows none, though the land still gains a plot every 4 minutes. The other choice is no cap, so branches keep to `b * sqrt(points)` and an old tree spreads far over the land.
- E. Closed 2026-12-21 (decision 42): the island's placeholder flowers are removed in P4, so they no longer hide a young tree.
- F. Closed 2026-12-21 (decision 45): the wild flowers within 14 units of the trunk are built smaller (no taller than 1.15) and at 0.62 of their light, easing back to full by 22 units, so earned plants stand out. Base plants and their slots stay as they are.
- G. Closed 2026-12-21 (decision 46): the island keeps 48 base plants, then beds on the land.

---

## 8. Working notes (added at setup, 2026-12-12)

- Repo: `C:\Users\maxwe\tilth`. Python is `py -3` on this machine (`python` is the Windows Store stub).
- Model routing for this project: design work (renderer look, ASCII art, sprites, tree shape, panels, chart look) runs on Fable. Spec and tradeoff decisions run on Opus. Bug review, test runs and mechanical edits run on Sonnet or Haiku. Pass `model` and `effort` on every delegated call.
- The scaffold's default package.json / Cargo identifiers use `tilth` and `com.tilth.app`.
- The Vite dev server (`npm run dev`, port 1420) answers on localhost only; it binds wider only when `TAURI_DEV_HOST` is set.
- `.mcp.json` gives agents **Blood Browser** (`blood-browser`, bloodbrowser.context.dev, pinned to 0.1.1), a small headless browser over MCP, for reading and scraping public pages. It is pre-alpha and its TLS is unaudited, so never sign in or type a secret with it. It refuses localhost and does not draw exactly as Chrome does: look at Tilth's own pages with Playwright's Chromium. It has no Windows build: there it runs through WSL (Node 20 or later).
