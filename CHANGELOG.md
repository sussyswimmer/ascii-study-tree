# Changelog

## Three branches made one (2026-12-25)

The Mac port, the lucky visitors with the near-black shell, and the link lock were built side by side. They are now one branch and one build. Where they met:
- **The link lock wears the near-black look.** It was drawn for the light green shell, and nine of its colours no longer existed: Stop focus on the widget and the overlay would have had no ground and no edge.
- **One line over the timer bar.** The link lock's line and the lucky visitor's countdown stood in the same place. In a locked session the lock's line shows. The visitor still comes, and its luck still works.
- `check:shell` now refuses a colour that no style sheet sets, so a look can no longer be changed under a screen without anyone being told.
- In the spec, lucky visitors stay 2.15 and decision 51, and the link lock is 2.16 and decision 54.

Demo: `npm run dev`, then `?dev&link=ready`: lock a session, and the hare's line gives way; `__tilth.linkIs({ phase: "off" })` brings it back.

## Lock a session to a link (2026-12-24)

At the owner's request, a session can be locked to one page. Press the link button beside "What are you studying?", paste a link and press Start. Another tab, another page or another app, and Tilth brings you back.
- **Two ways out**: `Cmd+Opt+Shift+U` (`Ctrl+Alt+Shift+U` on Windows) unlocks the link and locks it again, and **Stop focus** in the top right corner of the widget ends the session. The keys can be changed in Settings.
- **An app that keeps the front** is covered by the overlay, with the way back to the link.
- **It takes a small browser extension** in Chrome, Edge or Brave, added by hand once. The link slip shows the folder and the three steps.
- A pop-up the page opens, such as a sign-in, counts as the page. What you typed in a page is still there when Tilth brings you back to it.
- **Whole site** lets any page of the site count, for sites that give each question its own address.
- Time on the link counts as study, and time away as distracted. The link is kept in memory only and is gone with the session.
- One new direct dependency, `tokio`, which Tauri already brings. `npm run check:link` holds what counts as the link.

Demo: `npm run dev`, then `?dev&link=ready`: the link button, paste a link, Start. `__tilth.turnLink()` is the hotkey.

Known limits:
- Tried with the real app and a real Chromium on Linux, and by script only: nobody has used it on their own Mac or on Windows yet. On that Linux screen the browser was back about 1 s after another app came up.
- Safari and Firefox cannot be locked.
- Until the extension is in the Chrome Web Store, the browser's Developer mode has to stay on, and the browser may remind you of that.
- After Tilth starts, the browser can take up to half a minute to answer.
- On Windows no program may take the front from behind, so there the overlay covers the other app until you press Back to your link.

## The shell joins the garden's night (2026-12-24)

The owner found that light green panels on a black garden looked machine-made. The shell is now one near-black world with it (decision 53, spec 2.9).
- Every panel, the sidebar, composer, widget, lock-in overlay and recovery page are the same near-black, with bone ink, square corners and one hairline round them. No shadows, glow, blur or gradients.
- A subject's own colour is the only strong colour: Start and Plant take the colour of the subject they are about to start.
- JetBrains Mono names things and carries figures; IBM Plex Sans (OFL, bundled) takes Nunito's place for running words.
- Charts are drawn on the panel's own ground, with subjects in the colours of their leaves.

Demo: open the garden, hover the rail, then open Stats and Subjects.

Known limits:
- Seen in the web views of Windows and macOS on GitHub's machines only, not on a real PC or Mac.
- With the sidebar open but not pinned, it covers the left 28 px of the Stats panel, as before.

## Letters in their own shape (2026-12-24)

The owner found the garden stretched upward. The shapes were true, but every letter was squeezed to two thirds of its width to fit a 6 x 12 cell.
- The cell is now 7 x 10, which is the shape of the letter that fills it. A window holds as many cells as before, with more rows, so crowns, flowers and animals come out finer.
- One set of twelve letters now draws the garden on every screen and in every engine. Before, each display scale had a set of its own.

Demo: open the garden. `?cell=8` tries another size.

## Lucky visitors (2026-12-24)

At the owner's request, a long stretch of study now brings a lucky animal that boosts Collection luck (spec 2.15, decision 51).
- Two hours in a row bring a gold hare (luck x2), three a silver fox (x3), four a white stag (x4). A break of up to 10 minutes keeps the stretch, and so does changing subject.
- The visitor stays for 3 plants or 24 hours. Luck makes rare and epic plants and species you have not found likelier. After 90 minutes unbroken, the chance of rare or better goes from 30% to 46%, 56% or 63%.
- The timer bar counts down to the next one, a note and a notification tell of its coming, and the Collection explains it.
- Nothing new is stored: a visit is worked out from the runs and plants already kept, the same way in the app and the browser store.
- Sessions the tracker noticed by itself bring nobody, because nobody has confirmed them. Growth points, the limit of 2 epics a week and the milestone legendaries are unchanged.

Demo: `npm run dev`, then `?dev`, Start, and `__tilth.skip(60)` twice in the console. `?visitor=white-stag` shows one at once.

## On a Mac, sites are blocked in any browser (2026-12-24)

The owner's sites were not blocked on their Mac, and they asked for it to work in every browser. Tilth now asks for macOS's Accessibility permission instead of Screen Recording, and looks for it every few seconds, so it needs no restart. It reads only the title of the window in front and keeps none. If you gave Screen Recording before, it still works.

A review and GitHub's Mac then found more, now fixed:
- macOS can go on telling a running program "no" after the permission was given. Tilth now checks a no with the part of macOS that keeps the permissions.
- A Chrome tab group named after a subject let YouTube through. YouTube's home page and Discord were not blocked in a Safari profile with a counter in the title.
- A browser that is busy for a moment keeps the overlay on a blocked site.
- The overlay comes up with its words drawn, not as a black screen first.
- A page about 1 / x is no longer taken for X.
- A quick click on an icon in the rail did nothing if the button was still down when the sidebar slid out, a tenth of a second after the pointer got there. This was so on every system, and the sidebar could then stay out. The sidebar now waits for the click.
- Rules says what is true: which browsers can be covered on macOS 27.3, what still pauses focus with Lock-in off, that Try a title's answer does not hold while titles cannot be read, and which other apps a picked app's word also matches.

On GitHub's Macs, one with Apple silicon and one with Intel, a YouTube video and YouTube's home page were covered in Safari, Chrome, Firefox and Edge, 0.1 to 5.2 s after the page's title showed.

Known limits:
- macOS 27.3 renamed and split that permission's list. Tilth's text covers it, but nobody has tried it on such a Mac yet, and GitHub's Macs are macOS 26 and 15.
- An unsigned Tilth can lose the permission when it is updated. Take Tilth out of the list with the minus button and add it again.
- Blocking goes by the page's title: a page that names a site in the same way (an article titled "Discord - Wikipedia") is blocked too, and a page with a title of its own may not be.

## A list of your apps in Rules (2026-12-24)

At the owner's request, Try a title and the rules on apps offer a list of the apps on this computer. Type part of a name, slips and all, and pick it. Try a title always says why something is Neutral, and a misspelt app is caught before it becomes a rule. No new dependency; the list is stored nowhere.

Demo: `npm run dev`, then `?dev&mac`, Rules, Try a title, App, and type "googl ehcorme".

## Blocking catches more, and says when it cannot (2026-12-24)

The owner reported that blocking did not work on their Mac. Reading the path found these holes, now closed in both stores:
- A site's own home page ("YouTube", "(3) YouTube", a Safari profile's "Personal — YouTube") is matched by a rule that names the site.
- Reddit's posts and Discord in a browser are on the blocklist. Gardens made before get both once, and a rule the user changed stays as it is.
- The overlay stays up while nobody touches the keyboard, and comes back after Allow 5 min over a video. Allow 5 min now ends at the next Start.
- An overlay that did not open, or was closed by something else, is opened again. On Windows and Linux it follows the app to another monitor.
- The Blocklist opens with one line: that blocking works in sessions you start, or the reason it does not. Where window titles cannot be read, the composer says "Sites cannot be blocked yet." with a way to fix it.

Demo: `npm run dev`, then `?dev&mac&titles=off`.

## Daylight (2026-12-24)

The owner found the interface cold and asked for something lighter and more welcoming, and picked Daylight over a dark green look.
- Panels, sidebar and composer are light green paper with deep green ink, in Nunito (OFL, bundled, Vietnamese included). The garden stays on black.
- On the rail each subject is a round badge in its colour with its short name on it, so no name is cut at the edge.
- The Stats charts are drawn in ink and pigment on a sheet of the panel's paper; `check:charts` holds their contrast there.
- The opening's name and greeting stand on a slip of paper where the composer arrives, and the seed of light is easier to see.
- The paper is not dimmed at night: that would drop four inks and the charts' quiet marks under their contrast.

## The opening (2026-12-24)

At the owner's word the garden no longer pops straight into the tree: it opens, in about 4 seconds.
- **The story**: black; a small seed of light falls (0.1 to 0.8 s) and lands at the foot of the tree; its light runs out in a ring, across the island by 1.35 s and over all the land in sight within about 2 s more; the tree rises from its foot, trunk, boughs, then leaves (a sprout in 1.3 s, a full tree in 2.45 s) while the camera, which began low and close (0.52 of its distance, turned 17 degrees), draws back to the ordinary view by 3.45 s; the sky comes out; "Tilth" and a greeting by the hour stand from 2.05 to 3.65 s; then the rail (3.5 s), the top line and the composer arrive, 0.13 s apart, each over 0.42 s. Over at 4.18 s.
- **Once a launch**, when the window first comes into sight (a start hidden at login plays it at the first showing; reopening from the tray never does). None with motion paused or reduced, on the recovery page or under `?grow=`.
- **Any key, click, tap or wheel ends it**: the shell is there to use at once and everything settles within 0.2 s. A key still does its own work. The tray's or the menu's request for the composer or Settings ends it too.
- Notes, the what's-new card, the tour and onboarding wait for it. Screen readers hear nothing extra.
- **Replay growth** in Settings now replays the opening's growth and camera under the shell (3.8 s). Another garden put in this one's place (an import, a recovery) grows in the same way.
- The timeline is one pure module, `src/render/opening.ts`, held by the new `npm run check:opening`. The land is built in the dark before the seed lands, so the frames after it cost what the garden's frames cost at rest.
- Dev flags: `?opening=1.5` holds it still at that second; `?opening=0` leaves it out.

## P8: Tilth on a Mac (2026-12-24, open)

The owner opened P8 the same day P7b closed. The rules are in `CLAUDE.md` 2.8 ("How P8 puts Tilth on a Mac" and "How P8 works, as built"). Demo: the `tilth-disk-image` of the newest macOS run on GitHub, or `npm run dev` with `?dev&mac&webkit` for the pages.
- **One app** for Apple silicon and Intel in a disk image, for macOS 13 or later. It lives in the menu bar, and its Dock icon goes when the garden is closed. It has a Mac's own menus, `Cmd` hotkeys, launch at login and notifications.
- **The widget and the lock-in overlay** never take the keyboard, answer the first click and stand over full-screen apps. The overlay follows an app that goes to full screen under it.
- **One permission**, for the title of the window in front (see "On a Mac, sites are blocked in any browser" above). Without it only rules on apps work, and Tilth says so.
- **The glyph ramp** is now the same choice in every engine. Left to choose freely, WebKit put question marks in the sky. An older note below says that the ramp is the same at scales 1, 1.25 and 1.5. That was wrong: each scale has its own, and `src/render/ramp.ts` lists them.
- **Subject names over the tree** are whole: the tails of g, j, p, q and y used to be cut off ("Enolish"). The first steps show every app in the list, or part of a row where there are more.
- **The overlay** goes when you go to Tilth's own window, and in a full-screen browser it covers the page wherever the toolbar is. A search for "youtube" is not YouTube.
- **A GitHub job** builds the disk image on a real Mac, installs it and uses it with a real mouse and keyboard and through what VoiceOver reads. It signs and notarizes the app once an Apple Developer account's keys are there (`docs/mac-release.md`).
- **No new dependency downloaded**: the Mac code calls crates that Tauri already builds with.

Known limits:
- The app is signed ad hoc, so macOS blocks its first start until the user allows it, and an update can lose the permission.
- `Cmd+,` pressed while the garden is still loading is lost.
- On a 1024 x 768 screen the widget's first place covers Start. It can be dragged.
- Hotkeys follow the keyboard layout there was when they were set, until Tilth is restarted.
- The call that keeps the keyboard from the widget and the overlay is private to macOS, so this build cannot go in the Mac App Store.
- Not tried: a Retina screen, several monitors, a pinch, the lock screen, sleep, notifications as they pop up, a real login, macOS 27.3. They need a real Mac.

## P7b closed (2026-12-24)

The owner closed P7b after it passed on GitHub's Windows machine. P8 (the macOS port) comes next and waits for the owner to start it. A try on a real Windows PC is still owed.

## P7b: decorations (2026-12-24)

Every 10 total hours from 10 to 250 now bring something: four of the marks are animals, the other 21 a decoration (spec 2.5). In order: a bench at 30 hours, a lantern, a fence, a pond, a birdbath, a beehive, then a lantern every 10 hours until 16 stand round the garden.
- **Earned** in both stores in the transaction of the credit that reaches the mark, once. A garden that already has the hours gets them when it is next opened. No migration and no new dependency.
- **In the garden**: 3D meshes in the glyph renderer, dull by day, with only the lanterns' lamps lit from 18:00 to 06:00. Places come from the seed and the decoration's id alone, so nothing ever moves. Animals walk round them.
- **Told of** in a note ("New in the garden: a bench."), on the what's-new card, and in Stats under Garden.
- **The opening camera leaves the composer free.** It used to frame the garden to the whole window, so the island's front edge, and earned plants with it, sat behind the composer. Trees over about 10 units are drawn up to 10 % smaller for it; smaller ones keep their size.
- New check: `npm run check:decor`. `check:camera` now holds the island, the pond and all 48 plants above the composer.

Demo: `npm run dev`, then `http://localhost:1420/?decor=all&plants=24&points=6000`, and again with `&hour=22`.

Checked:
- `npm run check` in its two halves: every check script, clippy and 282 Rust tests. The three built pages have no inline style or script.
- Exports with decorations moved between both stores agreed exactly.
- The real window (WebKitGTK under Xvfb): a session planted from the inbox took a garden from 29 h 55 min past 30 hours, the bench came and the note said so. A garden of 131 hours with no decorations was given its nine on opening, at night.
- GitHub's Windows machine: every check script, clippy, 281 Rust tests, and the installer built, installed, used and uninstalled. Its picture shows the whole island above the composer. That garden was new, so no decoration was in it.
- Three reviews of the look in Chromium. The first two sent it back: lanterns stood like tombstones before the plants, and the bench was a block.

Known limits:
- In a thickly grown garden low ferns or wild flowers may brush a decoration. About one garden in 10,000 has a fence of only 5 panels.
- As the view drifts, a lantern at the back may pass behind the bench, the birdbath or the beehive.
- Laying out a garden's decorations takes up to about 0.1 s, once, on opening.
- The "Tracking" line of a detected session covers a short stretch of the island's front edge, but no plant.
- Decorations have not been seen drawn on Windows or on a Mac.

## P7 closed (2026-12-24)

The owner closed P7. The owner then opened P7b, a short phase for the decorations of spec 2.5, which no phase had listed. P8 (the macOS port) comes after it. A try on a real Windows PC is still owed.

## P7: desktop presence and release (2026-12-23)

Tilth now lives on the desktop: in the tray, in a small widget, on hotkeys and in notifications. The rules are `[DEFAULT]`s in spec 2.8 and 2.11, with what was built beside each.
- **Tray and window**: closing hides to the tray. The tray menu starts and stops a session. Launch at login starts hidden. The window keeps its size and place.
- **Hotkeys**: Start/Stop focus (`Ctrl+Alt+G`), Open garden and Toggle widget, each recorded in Settings, with conflicts caught and said.
- **Widget**: a 240 x 200 window on top of the others with the newest growth of what you study, the timer, and Start or Stop. At rest it draws no frames.
- **Notifications**: a plant, today's goal, and a streak at risk from 20:00, each with its own switch, and quiet hours.
- **First visit and coming back**: onboarding asks about launch at login, a 4-step tour follows, and a card says what is new after 4 hours away.
- **Your data**: import of an export, daily backups, and a recovery page for a garden that will not open.
- **Settings** has an index and all of the above. Tilth has its own app icon.
- **Installer**: NSIS, for the current user, not signed (P11).
- **New dependencies**, all named in the stack table: `tauri-plugin-global-shortcut`, `-autostart`, `-window-state` and `-notification`, and Tauri's `tray-icon` feature.

Demo: `npm run dev`, then `http://localhost:1420/?dev` with an empty garden, and `/widget.html?dev` in a second tab. `?recovery=damaged`, `busy` or `newer` shows the recovery page. For the tray and hotkeys, `npm run tauri dev`.

Found by three testers on the merged app, two of them in the real window, and fixed:
- A hidden launch with a garden that would not open said nothing. The window now shows.
- While the tracker followed a session, the widget started one subject and the composer, tray and hotkey another. All now start what is being studied.
- Closing the what's-new card with nothing focused before it lost keyboard focus. It now goes to the composer.
- Escape could not close a panel while the pointer rested on the rail in a narrow window, because the sidebar opened again each time. This was there before P7.
- A garden opened late through recovery had no backup that day.
- Recording a hotkey that another program holds ended without a word.
- Smaller ones: quiet hours contradicted their own error and hid it below the fold; Tab left the recovery page; the tour told of a rail while the sidebar was pinned; the widget and the composer said nothing had been studied once the studied subjects were archived; a long Arabic name lost its beginning in the sidebar.

Checked:
- **`npm run check`** passes as one command on the final code: every check script (`check:world`'s speed gate included), clippy and 268 Rust tests. `npm run build` leaves no inline style or script in the three pages. Clippy for Windows (the gnu target) is clean too, which checks types only.
- **The real window** (WebKitGTK under Xvfb, debug build): onboarding, tour, hotkeys, widget, tray menu, close to tray, notifications, quitting in mid-session, export and import, the what's-new card, backups, all three recovery kinds and an older database's migration. After the fixes, only what changed was run there again: hidden launches (healthy, busy, damaged), the late backup, a restore, and recording a held hotkey.
- **Chromium**: every new screen at 1100x720 and 760x520 by keyboard, with contrast measured. Each page fix was replayed at both sizes on the final code.

Not checked:
- **Windows on a real PC** (what GitHub's Windows machine covered is below): display scaling, several monitors, the lock screen and sleep, notifications as they pop up, a real login, and SmartScreen's warning.
- **macOS**: nothing (P8).
- On Linux, launch at login in an installed app and a real tray host (the menu was driven over D-Bus). Anywhere, a real screen reader.

Known limits:
- On Linux, a window maximized when Tilth quits comes back maximized but forgets where it was before (seen under openbox).
- Only the last 3 import backups are kept, so after four imports in one day that day's first garden is in none; the day before's is.
- A backup made while the clock was ahead counts as the newest until the clock catches up.
- Turned off, quiet hours forget their times when Tilth closes. A garden quit in the middle of onboarding is not asked the later steps again; both are in Rules and Settings.
- "Grew for 45m" can say too much when the subject was also studied earlier the same day.
- Decorations at every 10 total hours (spec 2.5) are in no phase's list and are not built.
- On Windows, a notification clicked later in Notification Center does not open the garden, and rules do not see past a title's 254th character.

### On Windows (2026-12-24)

A GitHub Actions job now runs every check on Windows, builds the installer, and uses the installed Tilth with a real mouse and keyboard (`scripts/try-installer.ps1`, `scripts/try-app.ts`). The installer is 2.9 MB. It covers onboarding, launch at login, the tracker, `Ctrl+Alt+G` from another app, the lock-in overlay and the widget (neither takes the keyboard), minimizing, close to tray, the tray icon, export, quitting in mid-session, an upgrade and the uninstaller, which leaves the garden.

Found by the job, its screenshots and two reviews, and fixed:
- Windows' lock screen is a window in front, so locked time was counted as focus, then as idle. It now counts nothing.
- `Ctrl+Alt+G` is AltGr+G, which types "]" on Hungarian and Czech keyboards. A hotkey that types a character is now refused.
- The window opened behind the taskbar on small or scaled screens and hid part of the composer.
- The garden kept drawing while minimized. A window closed while minimized forgot that it was maximized.
- An export failed when Downloads held a folder of the same name.
- Upgrading by hand turned launch at login off. Run as administrator, Tilth set it for everyone on the computer.
- A quit could hang, very rarely, waiting for the tracker. Idle time could, very rarely, read as 49.7 days.
- A screen reader heard the tray's first tooltip before its current one.

Seen by tests of the rule alone, not by the real thing: the lock screen, the AltGr check in Settings, the hang and the 49.7 days.

## Fable's design pass (2026-12-23)

The look of the shell, the Stats charts, the plants and the animals was redone on Fable, as decision 41 planned. Each part had its own reviewer, whose 29 findings all reproduced. Nothing about what is counted or stored changed.

- **Shell**: the sidebar now opens out of the rail, with every icon, arrow and dot in the same place, so the rail reads as widening. One accent, the green of new growth, marks what grows the tree. The rail shows today's goal as a meter and a short name beside each subject's dot. The composer names the subject Start will start. The timer bar is cut to its room, so nothing in it is lost. Cards are solid and their heads stay put. Settings and Rules use one kind of row.
- **Stats**: the range, filters and tabs stay put and the view scrolls under them. Charts shrink to fit a short window. A long Trend shows a 13-week line over quiet weeks. The ring names five slices at most.
- **Plants and animals**: each of the 24 species has a form of its own, and legendaries stand out from the opening camera. Each animal has its own colour and mark.

Fixed along the way:
- Start and Stop dropped keyboard focus to the page. It now stays on the composer.
- A bird or an owl could perch where nothing of it was seen, and with motion paused it stayed there. A perch now needs open air in the last drawn frame.

Checked: typecheck, every check script (`check:world`'s speed gate included), and the production build, on the three parts merged. Looked at in Chromium only.

Known limits:
- A perched bird is still small and dim, and perching is rare in a fully leafed tree.
- Rarity shows in the averages, not plant by plant: a fern still looks larger than a crystal fern from the opening camera.
- The rail holds fewer subjects before it scrolls: 7 of 12 at 1100x720 (10 before).
- With the sidebar pinned in a 760x520 window, a chart opens cut and needs a scroll.

## P6 closed (2026-12-22)

The owner closed P6. P7 (desktop presence and release) is next. Fable's design pass over the shell, the charts, the plants and the animals (decision 41) comes first, from 2026-12-23, so P7's screens are built on its look.

## P6: stats (2026-12-22)

The Stats screen shows your study in nine views: Overview, Subjects, Trend, Lock-in, Blocked, Rhythm, Distraction, Garden and Records. The rules are `[DEFAULT]`s in spec 2.10.
- **Charts** are drawn in glyphs by `src/render/charts.ts`: bars, stacked bars, a line, a donut, two heatmaps, a histogram and tiles. The pointer or the arrow keys read a value out, and each chart has its numbers as a table for screen readers.
- **Filters**: today, 7 days, 30 days, your term, all, or two dates of your own, then section, subject and source.
- **Export**: a CSV for each chart and one JSON file with every table. Files go to Downloads and never replace one another.
- **Counting**: Rust only reads the rows (`src-tauri/src/stats.rs`). All the counting is in one pure module, `src/state/stats-rules.ts`, so the app and the dev store cannot disagree.
- **Migration 006** keeps when Back to work or Allow 5 min was pressed, which "reclaimed" and "given away" are measured from.
- No new dependency.

Demo: run `npm run dev`, open `http://localhost:1420/?dev` with an empty garden, skip the onboarding, run `__tilth.demoStats(180)` in the console and open Stats from the rail.

Fixed in P5 along the way:
- **A detected session grew leaves before you confirmed it.** An open auto session past 10 minutes counted in its subject's week. It now adds nothing until it is planted, in both stores.
- The Split preview is exact: it cuts the session's own runs with the store's rule.
- A sleep that starts while you are idle or distracted is now marked, so Distraction leaves those hours out. Sessions recorded before this have no mark; P5 was never released, so only development data has them.
- With tracking turned off in mid-session, the timer could jump a minute and then stand still.
- In the dev store only: merging a subject left its keyword rules behind, and Allow 5 min and Back to work were forgotten at Stop.
- Focus was lost after editing or deleting a keyword rule and after Restore, and long names hid what a row in Recently removed was.

Checked:
- **Tests**: 187 Rust tests, clippy and every check script pass, two new ones among them (`check:stats` and `check:charts`), but for one gate. `check:world`'s 5 ms speed gate passed on 2 runs that day and failed on the others (5.3 to 10.3 ms), as this cloud machine's own speed swings. So `npm run check` as one command has not finished clean on the final code. P6 does not touch the code it times.
- **The numbers**: a reviewer wrote the rules again in Python from the spec and compared them over 320 random histories, about 2.7 million steps, in 8 time zones with about 27,900 filters. The core numbers agreed. It found 3 code defects, all fixed, and 5 places where the spec was silent or said something else; the spec now says what the code does. The comparison was not run again after the fixes; each fix has a test.
- **The two stores**: 400 random histories of P5, about 2.7 million steps. They differed in two ways, both in the dev store and both fixed. With those two patched, all 400 matched.
- **The real window** (WebKitGTK under Xvfb):
  - A P5 database moved to version 6 with every row intact.
  - The figures on all nine tabs matched separate SQL.
  - 32 CSVs and 2 JSON exports were saved with none overwritten. They matched the database and held no window title.
  - A real detected session was split, reassigned, discarded and planted, which P5 had not run in the window.
  - It found one blocker: Split left a dead copy of the inbox on the screen. That and five smaller defects were fixed, and the code fixes were run again in the window.
- **Chromium**: a script of 62 checks over the review's fixes. On the final code 61 passed. The last one set a date in a way no user can, and expected an older rule for the term date; the same case typed with real keys behaves as it should.
- **Speed**: on 5 years of data (8,000 sessions) each view is worked out in under 50 ms, which `check:stats` holds. Rhythm and Distraction sat close to that and failed it on a busy machine, so the hour grids now look at the clock once an hour instead of three times and cost about half.

Known limits:
- **Not run on Windows or macOS**, with a real screen reader, or with the Downloads folder missing.
- The leaf fix and the hour grids came after the last run in the real window. Tests cover them.
- While the overlay is up and Tilth's own window is in front, no time is counted. After Allow 5 min that time counts as given away.
- The focus and layout fixes have no permanent test, because the repo has no browser test runner.
- The look is Opus's first pass. Hard to read, for the Fable pass: the weekly Trend over 3 to 5 years, Distraction's uneven dates, the donut with 12 subjects, and an 800 x 600 window.

## P5 closed, P6 started (2026-12-22)

The owner closed P5. P6 (Stats) starts with its rules as `[DEFAULT]`s in spec 2.10: what counts, ranges and filters, how each number is worked out, and how the charts look and export. The chart look is Opus's first pass, for the Fable pass after Dec 23 with the shell, plants and animals.

## P5: detection and lock-in (2026-12-21)

Tilth now watches which window is in front, every 5 seconds, and decides whether you are studying. The rules are `[DEFAULT]`s in spec 2.7, with decisions 43 and 44.
- **Rules**: an allowlist, a blocklist and keyword rules per subject. Each matches words in the app's name or the window's title, with no regular expressions. The seeds are in `assets/seeds.json`: Google Docs, Classroom, Slides and Sheets always count, Google Search only in a session you start, and YouTube counts as study when its title matches one of a subject's keywords.
- **Manual sessions** now tell focused time from idle (2 minutes without input by default, 30 s to 30 min) and distracted time. The x1.25 bonus goes by unbroken run, not by the whole session. With tracking off the session runs on the wall clock as in P2.
- **Auto sessions** open when a study window comes to the front with no session open. They close after 5 minutes without one and wait in the **Review inbox**, sorted to a subject by its keywords or left Unsorted. Nothing grows until you Plant one. You can also Reassign, Split at a minute, or Discard it.
- **Lock-in**: in a session you start, a blocked window brings an always-on-top overlay ("Your tree is waiting") that never takes focus. Back to work, Allow 5 min, and each appearance is logged in `blocks` for the Stats screen (P6).
- **Privacy**: a window's title never leaves the tracker's thread. Only the class, the rule's id and the subject's id go further.
- New dependencies: `active-win-pos-rs` and `user-idle` (both chosen in the stack table), and on Linux `xcb`, already in the build through `active-win-pos-rs`, to read an X11 window's `WM_NAME` when the crate returns no title.

Demo: put a Google Docs window in front for 11 minutes with no session running, then switch away. Five minutes later the Inbox shows "Unsorted, 11 min". Plant it to a subject and a flower appears. In a session you start, bring a YouTube video that isn't for study to the front and the overlay covers it.

Checked:
- **Tests**: 163 Rust tests, plus `check:store` and `check:shell`. The classifier's cases are shared by Rust and the dev store (`scripts/fixtures/p5-classify.json`).
- **The two stores agree**: a reviewer ran about 235 random histories through both, about 1.2 million steps (samples, gaps, restarts, the inbox, lock-in), and compared every field. It found 9 differences, 4 of them in the engine's rules, and all were fixed. The fuzz was not run again after the fixes; each has a test in both stores instead.
- **Review**: three reviewers (the store fuzz, the spec and the UI) found 26 defects, and all 26 were fixed. Five were rated major: planting a past day used up that week's streak freeze, planting today left an open session's goal bonus out of date, the two stores disagreed on a session's first sample, a refused Start lost a running auto session, and the inbox's Plant picker could keep a subject that was gone. A freeze now comes back when its day becomes a streak day.
- **The real window** (WebKitGTK under Xvfb, read through SQLite):
  - Onboarding seeded 12 rules.
  - A manual session recorded focused 695 s, idle 95 s and distracted 125 s in four runs, planted a clover and credited 11 points.
  - The overlay showed over "Funny cats - YouTube" without taking focus. Allow 5 min, Back to work and ignored were each logged, and "HSK 4 vocab - YouTube" brought no overlay and added no distracted time. That it sorts to Chinese B was seen in the Try a title box, not in a session.
  - An auto session of 700 s went to the inbox as Unsorted and was planted to Economics.
  - Searching the database, its WAL, the WebKit storage and the logs for every title used found nothing, before quitting and after.
- **Fixed from that run**: on X11 a window that sets only `WM_NAME` gave an empty title. The tracker now reads `WM_NAME` itself in that case.
- Not yet run in the real window: the inbox's Reassign, Split and Discard (covered by the tests in both stores), and the overlay on a second monitor.

## P4 closed, P5 started (2026-12-21)

The owner closed P4 and answered four open questions:
- 7.A: Google Search counts only in manual sessions (decision 43).
- 7.B: the lock-in overlay shows in manual sessions only (decision 44).
- 7.F: the wild flowers nearest the island are to be quieter (decision 45).
- 7.G: the island keeps 48 plants (decision 46).

P5 (detection and lock-in) starts with its rules as `[DEFAULT]`s in spec 2.7: patterns, seeds, how a sample is classed, auto sessions, the Review inbox, lock-in and privacy. The seeds are in `assets/seeds.json`.

## P4: plants and animals (2026-12-21)

Every session that counts now plants a flower at the foot of the tree, and animals come to the garden as the hours add up. The rules are `[DEFAULT]`s in spec 2.3 and 2.4, and decisions 41 and 42 record your choices.
- **The catalogue**: 24 species in five rarities (`assets/catalog/species.json`). The odds improve with the longest unbroken run, with at most 2 epics a week. Legendaries come only from milestones: a 30-day streak, 100 hours and 250 hours. Rust and the dev store read the same file.
- **The roll** is drawn from the session's id, in whole numbers, so the same session always gives the same plant. It is planted in the same transaction that closes the session. Sessions kept before P4 are planted once, the first time P4 opens the garden.
- **Animals** unlock at 1, 5, 10, 20, 40, 75 and 100 hours. Up to 3 are on screen by default (0 to 5 in Settings).
- **The look**: plants and animals are 3D meshes, drawn like the rest of the garden. Opus built them; Fable restyles them after Dec 23.
  - The island's placeholder flowers are gone, and the outer land is unchanged byte for byte.
  - Plants stand on a spiral that leaves the trunk and a lane in front of it clear. The island holds 48, then beds of 19 go out on the land.
  - Animals roam, rest under the tree, keep off the labels and the composer, and run off when a session ends. The bird perches, and the owl comes out at night.
  - With motion paused, nothing moves.
- **The Collection screen** shows species found and `???` for the rest, by rarity. A note announces each plant, each new species and each animal that arrives.

Demo: study 10 minutes and Stop. A note says "New species: Mushroom. Common." (or whatever the roll gave), the plant stands at the tree's foot and Collection reads 1 of 24. `?plants=24&animals=all&animalsMax=5` shows every species and five animals.

Checked:
- **Tests**: 107 Rust tests, plus `check:store`, `check:plants`, `check:animals` and `check:shell`. The roll is pinned with vectors on both sides of every cut, shared by Rust and the dev store.
- **The two stores agree**: a reviewer ran 480 random histories, about 800,000 steps, through both and compared every field: zero differences.
- **In the real Tauri window**, read from SQLite:
  - An 11-minute session planted a mushroom at slot 0, at the session's end time, with its unlock. The note showed, and Collection read 1 of 24.
  - A 3-minute session planted nothing.
  - A session killed with SIGKILL after 11 minutes was planted at slot 1 on relaunch, with no note.
  - The animal limit was saved and still set after a relaunch.
  - An old P3-shaped database was planted once and rolled the same mushroom.
- **Frame cost**: 500 plants cost about the same as none at the opening view, because far plants are drawn as simple shapes. Five animals cost about 0.25 ms a frame.

Fixed after review:
- A butterfly near the camera was blown up into a large blob: the size boost went by height, not by the animal's longest side.
- Animals could rest under the composer.
- The `?plants` flag grew the trunk into a bare pole.
- A long session's notes queued for almost a minute.
- A Rust test asserted on chance: its random session ids decided whether an epic met the weekly cap.

Known limits:
- **The look is a first pass.** Most species tell apart by colour more than by shape. Animals are small from the opening view. Earned plants are smaller than the outer land's wild flowers (spec 7.F). These are for the owner and the Fable pass.
- **The island holds 48 plants** (spec 7.G). Beds on the land can share a spot with the land's scenery.
- **Decorations** at every 10 hours (spec 2.5) are not built yet.
- **A session the next launch closes plants without a note.** P7's what's-new card is to tell of it.
- **`check:world`'s 5 ms speed gate** still fails on some runs on this cloud machine. Its last three runs passed at 3.6 to 4.5 ms.

## P3 closed, P4 started (2026-12-21)

The owner closed P3 on the evidence below. P4 (plants and animals) starts with its data rules set as `[DEFAULT]`s in `CLAUDE.md` 2.3 and 2.4:
- the catalogue of 24 species;
- the odds by longest run;
- at most two epics a week;
- legendaries owed from milestones;
- a slot for each plant;
- animals unlocked by total hours.

Still owed from earlier phases:
- a run on the Windows PC;
- the Fable design pass on the shell after Dec 23.

## P3: goals, streaks and multipliers (2026-12-21)

P3's rules are built to the `[DEFAULT]`s in spec 2.5, in Rust and identically in the dev store:
- Goals per weekday, set in Settings: 2:00 Monday to Friday and 1:00 at the weekend by default, typed or stepped by 15 minutes, with 0 making a rest day.
- A streak day once the goal is met, and a streak with one freeze a week.
- x1.25 from minute 26 of a session, and x1.1 on minutes after the day's goal is met, worked in thousandths.
- Leaves from each subject's real minutes over the last 7 days, kept per session and day in `session_days` (migration 003), so the week agrees with `daily` even after a capped gap.
- `tilth://goal` once a day, which starts the goal rain, with a note: "Goal met for today."
- A quiet top line at the top right: "streak 1  0:22 / 0:30", or "goal met", or "rest day".

Demo: set today's goal to 0:15 in Settings, start a session and study 15 minutes. At minute 15 the rain falls, the note shows and the top line reads "streak 1  goal met". Reopen the app the next day: the streak is still 1 until that day's goal is met.

Checked:
- `cargo test`, 77 tests, and `check:store` cover every rule: the 10-minute minutes weighed one by one, the bonus at minute 26, the goal bonus starting exactly at the goal, both bonuses (x1.375), a session across local midnight in a fixed zone, goal changes that never rewrite a past day, rest days, today not yet met, freezes kept without adding a day, two misses in a week, best streak, and the goal event once a day, from Stop too.
- A reviewer ran 670 random histories, about 716,000 steps, through the Rust store and the dev store and compared every field after every step: zero differences.
- In the real Tauri window, with all goals set to 2 minutes: at minute 10 the daily row became a streak day, one goal event was recorded, the rain fell and the note showed. The points went 10, 11, 13, 14, 15, 16 over minutes 10 to 15, which only fits with the x1.1 bonus. Stop wrote the runs row. After a relaunch the streak was 1 with 1 freeze left, and the goal did not fire again.

Fixed after review:
- A week laid out from a session's start disagreed with `daily` after a capped gap, which is why `session_days` exists.
- Changing a goal could judge past days by the new goal. Past days now get their row, with the goal they had, before a goal changes.
- The top line went stale when the day turned over with the window open.
- Focus was lost at a goal stepper's limit.

Known limits:
- Two readings of the spec were chosen and written into 2.5:
  - The x1.1 "streak day" bonus applies after the day's goal is met, not for carrying a streak in from yesterday.
  - A day's time before a minute includes the session's own earlier minutes, so with a 2-minute goal, minutes 3 to 10 of the first session get x1.1.
- A discarded session still writes a `runs` row. P6's stats must leave out discarded sessions.
- `session_days` has no `deleted_at`, like `runs` and `daily`. P9 sync will need a rule for it.
- Not run in the real window: midnight passing and a freeze being used. Both are covered by the tests and the fuzz.
- On this cloud machine `check:world`'s 5 ms speed gate fails about half the time, at a median of 5.5 to 5.9 ms. It fails the same way on the code before P3, which does not touch the world. Every other stage passes.

## P2 closed (2026-12-21)

The owner closed P2 on the evidence of the run in the real Tauri window (below), so P3 starts. Still owed and carried into P3: a run on the Windows PC, and the Fable design pass on the shell once Fable is back on Dec 23.

## P2 shell, and P2 in the real window (2026-12-21)

The shell of decision 40 is built on Preact:
- **Resting:** the garden fills the window, with a slim rail on the left and the composer floating at the bottom.
- **Sidebar:** resting the pointer on the rail for 120 ms, or pulling from the left edge, slides out the sidebar of sections and subjects. A pointer that only crosses the rail leaves it shut. It closes 300 ms after the pointer leaves, a pin keeps it open, and the keyboard opens and closes it too.
- **Editing:** subjects and sections are sorted by dragging or with Alt+Arrow, within a section and across sections. A menu renames, recolours, moves, merges, archives and deletes.
- **Onboarding:** asks "What are you studying for?", with six optional generic starter templates.
- **Composer:** finds or adds a subject as you type and starts a session. It then becomes the timer bar ("Counts from 10:00"), and Stop says whether the session counted.
- **Garden:** a click on a branch label opens that subject's panel. Settings holds motion, Replay growth and Recently removed.
- **Design:** built on Opus, since Fable was out until Dec 23. A Fable design pass is due once it is back.

Demo, in the app: open it on an empty garden, type two subjects in the onboarding, Done. Rest the pointer on the left edge and drag one subject into a section. Type part of its name in the composer, Enter, wait a minute and watch the timer, Stop. Quit and reopen: everything is where you left it.

Checked:
- **Shell, in Chromium:**
  - A function reviewer and a design reviewer found 14 defects. All were fixed, and a third agent confirmed each against its repro.
  - Among them: the sidebar slid in under the pointer, so a rail dot opened the wrong subject. Escape did not cancel a drag. Keyboard sorting lost focus across sections. Muted text failed contrast.
  - The 3 leftovers that agent found were fixed in a last round.
  - Zero CSP violations in every run.
- **P2 in the real Tauri window, for the first time:** the debug build with the production CSP, WebKitGTK under Xvfb, driven with xdotool, through the Rust commands and SQLite, with the database read between steps. These all hold:
  - onboarding writes UUIDv7 rows in order;
  - a drag moves a subject into another section;
  - a real 60 s tick arrives;
  - Stop under 10 minutes is discarded;
  - SIGTERM and SIGKILL mid-session are closed correctly on relaunch;
  - errors from Rust show inline;
  - a paused motion setting survives a relaunch;
  - delete and restore work;
  - no CSP violations.

Fixed from that run:
- Without a D-Bus session bus (some Linux sessions) the single-instance plugin let a second copy launch, which closed the first copy's open session. An OS lock on `tilth.lock` now keeps a second copy out on every platform.
- SIGTERM (a kill, a logout, a shutdown on Linux and macOS) skipped the last tick, losing up to 59 s. It now quits the app normally, so the time is counted. New dependency, unix only: `signal-hook-registry`.
- A session closed underneath the window left the composer stuck on Running. The ticker now sends a last tick, and the garden reads again after a failed call too.
- In WebKit, Enter after typing part of a name could add the typed text as a new subject instead of picking the match. WebKit most likely moved the highlight with a pointer event from a pointer that had not moved. A row now follows the pointer only when it really moves.

Known limits:
- The 10-minute rule's counted case was proven by the cargo tests, not by studying 10 real minutes in the window.
- At 1100 px and below the open sidebar covers the left of the composer. In a new garden the composer floats over the lower island.
- Not yet run on Windows or macOS.

## P2 data layer (2026-12-21)

The garden now keeps real data. A SQLite store in the app data folder holds the schema of spec 3.3 word for word (migration 001), plus migration 002, which lets the database itself refuse a second open session. Sixteen IPC commands cover sections, subjects, sessions, settings and the trash (spec 3.2). A running session ticks every 60 s, crediting by the 10-minute rule of spec 2.5, and the tree and the land grow from those ticks. Outside Tauri a dev store keeps the same contract in localStorage, so the garden runs in a plain browser too (`?dev` adds `window.__tilth.skip(minutes)` to move its clock on).

Demo: with `?dev`, make a section and a subject, start a session, skip 12 minutes and stop. The session counts, the total is 12 and the land has grown from 1 plot to 4. Reload in the middle of a session and it is closed where its credited time ended, planted with its points.

Checked:
- `cargo test`, 44 tests: the migrations, a database from a newer Tilth refused and left untouched, names, colours, reordering, merging, the 10-minute rule, the clocks, restart, the trash, settings, and no column that could hold a window title.
- `check:store`, the same rules against the dev store.
- Two reviewers fuzzed the Rust store and the dev store against each other: about 5.5 million names and 80 random histories of 120 steps. Same results, same error messages.
- An existing garden keeps its seed and its world, byte for byte.
- Blocked or full browser storage still draws the garden, which runs from memory.

The interim rules (wall-clock time counts as focused until P5; a gap counts 2 minutes at most; the total never drops) are `[DEFAULT]`s in spec 2.5.

Added dependencies:
- `rusqlite` (bundled SQLite), as the spec's stack says.
- `uuid` (v7 row ids, v4 random seed).
- `tauri-plugin-single-instance`: a second copy would close the first copy's running session.

Known limits:
- A database that fails to open stops the app with a short message and leaves the file as it is. A screen to recover it waits for P7.
- Sessions planted in P2 have no plant yet; P4 must plant one for each.
- The dev store has no locking between tabs. Each tab re-reads before every change and refreshes when another tab writes, which is enough for dev runs.

## P1 closed (2026-12-21)

The owner closed P1 on the evidence of the acceptance audit below, so P2 starts. The glyph ramp's change on Retina and 200% displays (faintest steps `` `'~ `` in place of `_.:`) stands, since he did not ask for the old steps back. Still owed and carried into P2: a run on the Windows PC.

## P1 acceptance audit (2026-12-20)

Every clause of P1's "done when" was checked again with evidence, by eight agents in parallel (look and sky, motion, frames, world, travel, memory, the Tauri window, and every number the spec states), each reported defect then reproduced by a second agent before it counted. No blocker was found. Sixteen defects were confirmed, all minor or nits. The fixes were then measured again by two more rounds of agents against the same repros, and what those rounds found in the fixes themselves (a resize never applied while motion ran, frames not restarting after a hidden spell, right-to-left names reversed, panning slowed while paused) was fixed before anything was committed.

Verified:
- In Chromium: 6x12 px cells at device scale 1, 1.25, 1.5 and 2; black background; the sun 06:00 to 18:00 and the moon and seeded stars at night, following a faked real clock across 18:00 without a reload; sway; Pause motion and reduced motion (at load and switched live) stop sway, drift, the intro, the glide, the ripple, the glint and the rain; the pause is remembered; no frames while hidden; `check:world`, `check:camera` and every radius in spec 2.13; the same seed and points give the same picture, and 4 more points only add land; the click goes to the thing drawn under the pointer; the travel limit; memory flat over a 705 s journey to the edge of a 100,000-point garden (heap 10 to 17 MB after GC, the mesh cache within 400,000 vertices and 160 tiles).
- In the real Tauri window, for the first time: on Linux under Xvfb with WebKitGTK 2.52, the app builds, opens a 1100x720 window and draws the garden, with the dev server and with the built assets. Under the production CSP there are no violations. Click, keys, wheel, drag, resize, Pause motion and hiding all work.

Fixed:
- A click on a crown rippled from the ground at the tree's foot; the ring now starts at the place clicked (`pointUnder` in `camera.ts`).
- The 30 fps cap let through up to 31.9 fps on uncapped or 63 Hz displays, and a window being resized painted at the display's rate (about 58 fps). Frames now keep to a 30 a second grid (30.0 fps on average at every display rate tried, from 30 Hz to uncapped), and a new window size is applied by the next frame the grid lets through.
- While paused, the sky's 15 s refresh drew a frame even when the sky had not changed. It now draws only when it has.
- Labels stayed bright over a crown that had faded to nothing far away, then vanished at once. They now dim with the crown to its dimmest colour, fade as its cells thin out, and go when almost none are left.
- A garden opened paused filled in its land over 2 to 8 s. A paused frame may now build for 50 ms once the view and the window have been still for a quarter of a second, so the finished garden shows within a few frames (0.6 s at 15,000 points, 0.8 s at 100,000) and moving the view stays responsive.
- One slow plot build could start just before the 4 ms budget ran out and push a frame to 10 to 20 ms of building. The first build of a frame now starts without a cost check only in the frame's first millisecond, and a cost learned from one slow build eases each frame it shuts a detail out with half the budget or more still left, so a detail is never locked out and a fair estimate is not pulled down.
- A label in a script the bundled font lacks (CJK) drew its letters at their own width, off the cell grid. Each letter now takes a cell, or two when it is wide; a wide letter is centred in its cells and shrunk to fit when taller, so Hangul and CJK letters keep their lowest strokes, and an accented capital (Ñ, É) is pressed down until its accent fits. A run in a joining, right-to-left or headline script (Arabic, Hebrew, Devanagari, Bengali and the like) is drawn whole, fitted to the cell's height and given the cells it then needs, so it reads in order with its letters joined and its dots and tails whole. Plain ASCII is still drawn in one go, so every ASCII label, ligatures included, is byte for byte what it was. A far label's black plate now fades with it, so it no longer hides brighter land as a dark bar.
- In WebKit (Linux, and macOS in P8) the glyph ramp had a one-row sliver of `_` as its faintest glyph, cut off by the cell's bottom edge, which would rule the dimmest surfaces with lines. Chromium had the same sliver at device scale 2 and 2.5 (12x24 and 15x30 device pixels a cell), where its ramp began `_.:`. A glyph whose ink lies in a single row is no longer picked. Chromium's ramps at scales 1, 1.25 and 1.5 did not change (at scale 1 it is `` `'~/\vCSQ%MW ``; corrected 2026-12-24: each scale has a ramp of its own); at scale 2 it now begins with `` `'~ `` instead of `_.:`, so on a Retina or 200% display the dimmest surfaces lose their ruled look. The engines still draw glyphs a little differently, so WebKit's ramp is not glyph for glyph Chromium's.
- In WebKit the window's size was watched in CSS pixels only, so moving it to a display with another scale left blurry or wrongly sized glyphs until the next resize. The scale is now watched too (not yet seen on a real second display).
- The Tauri window showed off-white for about 0.3 s at launch. It now opens black (`backgroundColor` in `tauri.conf.json`).
- `devCsp` was never applied: Tauri sends it only for its own asset protocol, and a dev run loads the page from the dev server. The dev server now sends it on every response, a 304 included, and allows the HMR socket on the dev host when `TAURI_DEV_HOST` is set (`vite.config.ts`). A dev run breaks on an inline script as the built app does; inline styles still pass in dev, since Vite injects its own.
- The spec said plot centres are nudged up to 0.3 (it is 0.7, and 0.3 in the first ring), the glow is drawn at a third strength (a quarter), and every glide settles in under a second (a long trip home takes up to about 1.5 s). The spec now says what the code does.

Known limits:
- In WebKitGTK under Xvfb (software compositing) the glow layer's CSS blur costs enough to drop the frame rate to 12 to 21 fps; without it the window holds 30. Windows uses WebView2 (Chromium), which held 30 here. macOS uses WebKit, so P8 should measure it there and, if it costs as much, blur the glow in the canvas instead.
- `?live` grows the tree but not the land: the terrain takes its point total once, at opening. Growing the land in place (a new plot every 4 points) waits for real points in P2.
- Marks below a letter (Ç, ş, ą) are cut at the cell's bottom, as the descenders of g and p always have been: the baseline sits too near the bottom to press them in.
- The 30 fps grid is a long-run average: a window of exactly one second that starts on a frame can hold 31, and after a late frame the next one comes on time for the grid, so sooner than 33 ms.
- While travelling far at 100,000 points on a busy machine, one plot build in about a hundred runs 15 to 24 ms, two or three times its usual cost, when garbage collection lands inside it. The budget cannot stop a build once started; splitting full builds into resumable pieces would.
- Still not run on the Windows PC.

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
- `src/render/raster.ts`: software triangle rasteriser with a 2 x 2 sample depth buffer per cell, a key lamp that turns with the camera, screen-space shadows and rims, haze and a far fade to black. A 12-step glyph ramp is picked from JetBrains Mono by measured ink coverage, and every glyph takes its own colour. Cells are 6 x 12 CSS px, rounded to whole device pixels (the canvas's own backing size is believed when the window reports a pixel ratio it does not match), with a blurred, tinted glow layer behind, drawn at about a quarter strength (GLOW 0.35 under the layer's 0.7 opacity; corrected 2026-12-20, the look is unchanged).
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
- The `localStorage` keys `tilth.seed` and `tilth.motion` move to `tree.seed` and the settings table in P2. The tree still takes its subjects and seed from `assets/catalog/demo.json`; in P2 the tree and the world should share `tree.seed`. (Since the P3 renderer half the tree uses the garden's seed; only its subjects are still placeholders.)
- `assets/sprites/` is no longer drawn. `check:sprites` keeps it valid until P4 decides whether species and animals are sprites or meshes.
- The goal rain (spec 2.9) is not built yet. (Built since, with the P3 renderer half; see above.)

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
