//! SQLite storage (CLAUDE.md 3.3): opening, migrations and every query.
//!
//! Nothing here reads the clock: every write takes `now` (Unix ms, UTC), so tests run against an
//! in-memory database without sleeping. Rows are never hard-deleted; `deleted_at` marks the trash.
//!
//! P2 rules `[DEFAULT]` kept here (the growth maths is in `growth.rs`):
//! - Manual sessions only, at most one open at a time.
//! - Credit goes to the session, its subject and `tree.total_points` in one transaction.
//! - `tree.total_points` only ever grows. Deleting, archiving or merging a subject never lowers
//!   it: the trunk keeps a deleted subject's points.
//! - An archived subject keeps its branch (it is still listed) and cannot start a session.
//!   A subject with the running session cannot be archived, deleted or merged away; merging
//!   another subject into it is fine, and its session keeps running.
//! - A session still open at launch (the app was quit or crashed) is closed at
//!   `started_at + focused_s` with the points it had earned: 'planted' if it reached 10 focused
//!   minutes, else 'discarded'. Stopping a session closes it the same way.
//! - The tree row is made on the first `get_garden`, seeded from the frontend's legacy
//!   localStorage seed when one is passed, else a random u32. The seed never changes after that.
//! - Subjects are listed in tree order: by their section's place, then their own place; subjects
//!   in no section come last. Each section (and "no section") has its own 0..n-1 sort.
//! - Names: see `clean_name`. Trimmed, no control characters, something visible, 1 to 40
//!   characters (Unicode scalar values), in any script.
//! - Reorder puts the given rows first, in order, and the rest of that list after them as they
//!   were; every list it touches is left numbered 0..n-1 (see `Db::reorder`).
//! - A subject made without a colour gets the pigment fewest live subjects use (`pick_color`).
//! - Settings: at most `SETTINGS_MAX` keys; `device_id` (any letter case) cannot be set.
//! - The database itself refuses a second open session (migration 002).
//!
//! P3 rules `[DEFAULT, 2026-12-21]` kept here (the pure rules are in `growth.rs` and
//! `streak.rs`):
//! - Days are local calendar dates, from `Db::set_date_of` (the system's zone by default), so
//!   tests can fake zones and midnights.
//! - Each tick weighs the newly credited minutes (`growth::weigh`) and credits the whole part of
//!   the session's sum of thousandths. The sum, and what the session has put on each day, live
//!   in memory beside the open session; a session left open by a quit is closed at the next
//!   launch with the points it already had, so nothing is lost by not storing them. Should the
//!   memory be missing for an open session (another `Db` opened the session), the sum restarts
//!   at its points x 1000 and each day's other seconds are read from its row as it stands.
//! - The `daily` row of the tick's day gets the seconds the tick counts (`Weighed::day_add_s`),
//!   in the same transaction as the session, its subject and the tree. A new row takes the
//!   current goal of its weekday. `streak_day` = goal above 0 and seconds >= goal.
//! - The tick that turns its day into a streak day reports `GoalReached` (`tilth://goal`), at
//!   most once a date: each is recorded in `events` (type 'goal', payload `{"date":"..."}`).
//!   A lowered goal that makes today a streak day reports nothing.
//! - Changing `goal.N` changes today's row, if any, when today is weekday N: its `goal_s` and
//!   `streak_day`. Past rows keep their goal.
//! - Every past day from the first counted day on gets a row as soon as the streak is worked out
//!   (0 seconds and the goal its weekday has then, `streak::unrowed`), and before a goal is
//!   changed, so a later change of goal never rewrites a day that has passed.
//! - Freezes are written as the streak is worked out: by `get_garden`, and by the first tick on
//!   each new local date (`streak::walk`).
//! - Closing a session writes its one unbroken run to `runs` (ended_by 'stop' or 'restart') and
//!   sets `longest_run_s` to its focused seconds. A discarded session's run is written too; run
//!   stats (P6) join `sessions` and leave out status 'discarded' (spec 3.3).
//! - A subject's `week` is its counted minutes on each of the last 7 local days (index 0 is
//!   today), from planted sessions and the open manual one from 10 minutes. A detected session
//!   adds nothing until the user plants it (spec 2.1). Each tick's counted seconds
//!   go to `session_days` on the tick's day, as they go to `daily`, so the week agrees with the
//!   days even after a capped gap. A session with no `session_days` rows (from before migration
//!   003) is laid out on `[started_at, started_at + focused_s)`, split at local midnights. A
//!   day's minutes are the floor of its milliseconds / 60000. `minutes7d` is the sum of `week`.
//!
//! P4 rules `[DEFAULT, 2026-12-21]` kept here (the pure rules and the catalogues are in
//! `plants.rs`; spec 2.3 "How P4 plants", 2.4 "How P4 unlocks animals", 2.5 "How P7b builds
//! decorations"):
//! - A session that closes as 'planted' (Stop, or the launch's close) plants one plant in the
//!   same transaction (`plant_tx`); a discarded one plants nothing. Migration 004 holds every
//!   session to one plant, ever, and every species, animal or decoration to one `unlocks` row.
//! - `planted_at` is the session's `ended_at`. The slot is the count of every plants row, deleted
//!   ones included, so slots run 0, 1, 2, ... and are never reused.
//! - The roll uses `sessions.longest_run_s` (a manual session's focused seconds, P3) and counts,
//!   for the epic cap, live epic plants whose `planted_at` falls in the same local Monday to
//!   Sunday week (`date_of`) as this one's.
//! - Owed legendaries are worked out at the close, with the best streak as `get_garden` would
//!   report it at `now`'s local date (`best_streak`, which writes nothing) and the total counted
//!   seconds, the close's own last credit included.
//! - The first plant of a species writes `unlocks` ('species', its id, at = `planted_at`) and is
//!   reported `isNew`.
//! - The credit that takes the total counted seconds (the sum of `daily.focused_s`) to an
//!   animal's or a decoration's mark writes `unlocks` ('animal' or 'decor', its id, at = the
//!   tick's `now`) in its transaction (`unlock_by_hours`). Nothing takes one back.
//! - Catching up (`catch_up_tx`, first thing in `get_garden` and in the launch's
//!   `close_open_sessions`, and idempotent): every planted session with no plants row gets one,
//!   by `ended_at` then id, with the roll and the epic cap but no legendaries; then any animal
//!   or decoration whose mark the total passes with no row is unlocked at `now`.
//! - `animals.max` is a whole number 0 to 5 (`plants::parse_animals_max`), kept as plain digits;
//!   `get_garden` reports it as `animalsMax`, 3 when unset.
//! - Merging, archiving or deleting subjects never touches plants or unlocks.
//!
//! P5 rules `[DEFAULT, 2026-12-21]` kept here and in `db_p5.rs` (the pure rules are in
//! `classify.rs` and `engine.rs`; spec 2.7 "How P5 detects"):
//! - The open session's tracker state (`engine::Live`) lives in memory beside it
//!   (`LiveSession`). A manual session is driven by samples when the tracker is on
//!   (`tracker.on`, default on) and available (`set_tracker_available`) at Start, else by the
//!   clock as in P2. `AppState` moves a session between the two when either changes.
//! - Every manual session's focus lies on runs: the clock's time extends one run from the
//!   session's start (P3); samples make and end runs (`engine.rs`). A run's row is written when
//!   it starts, its `ended_at` at each save (tick) and at its end. A credited minute's run bonus
//!   is its run's (`Live::run_bonus`). Closing ends the open run ('stop', 'restart'); a session
//!   that never had a run row gets P3's one run, as before. `longest_run_s` is the longest run.
//! - A closed manual session ends at `started_at + (focused_s + idle_s + distracted_s) s`.
//! - Auto sessions, rules, the inbox and lock-in: see `db_p5.rs`.
//!
//! P6 rules `[DEFAULT, 2026-12-22]`: `stats.rs` reads the rows the Stats screen counts and
//! writes the exports. `stats.term` is a date up to today, or "" for none (`stats::parse_term`).
//!
//! P7 rules `[DEFAULT, 2026-12-23]`: opening at launch, backups and recovery are in `backup.rs`,
//! imports in `import.rs`, and when the garden was last seen in `seen.rs`, which keeps it as the
//! one `events` row of type 'seen', out of `set_setting`'s reach. `tour.done` is "1" or "0".
//!
//! P8 rules `[DEFAULT, 2026-12-24]`: `titles.had` is "1" from the first read of the garden that finds
//! macOS letting Tilth read window titles, so that a permission it takes back later reads as lost
//! (`db_p5.rs` `titles`). It is this device's own, and nobody else may set it.

use std::collections::{BTreeMap, HashSet};
use std::fmt;
use std::path::Path;

use chrono::{Datelike, NaiveDate};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Deserializer, Serialize};
use uuid::Uuid;

use crate::classify::State;
use crate::desktop;
use crate::engine::{self, Live, Source};
use crate::growth::{self, DayShare};
use crate::plants::{self, Luck, Rarity};
use crate::stats;
use crate::streak::{self, Day, Streak};
use crate::visitors::{self, End, StretchRun, Visit};

#[path = "db_p5.rs"]
mod p5;
pub(crate) use p5::is_rule;
pub use p5::{
    CHANGED_EVENT, Drive, Event, InboxCount, InboxSession, LockinEvent, Resolved, Rule, RuleInput,
    RulePatch, SampleEvent, Titles, Tracker,
};

/// Migrations in order. Migration n sets `PRAGMA user_version` to n.
const MIGRATIONS: &[&str] = &[
    include_str!("../migrations/001_init.sql"),
    include_str!("../migrations/002_one_open_session.sql"),
    include_str!("../migrations/003_session_days.sql"),
    include_str!("../migrations/004_plants.sql"),
    include_str!("../migrations/005_detection.sql"),
    include_str!("../migrations/006_block_responses.sql"),
];
/// The schema this Tilth reads and writes: `PRAGMA user_version` once every migration is in.
pub const SCHEMA: i64 = MIGRATIONS.len() as i64;

/// Longest name, in characters.
pub const NAME_MAX: usize = 40;
const KEY_MAX: usize = 64;
const VALUE_MAX: usize = 4096;
/// Most settings keys kept, the device id included. `[DEFAULT]`
pub const SETTINGS_MAX: i64 = 200;
const DAY_MS: i64 = 86_400_000;
/// The settings key that holds this install's device id. Made once, never changed.
pub const DEVICE_KEY: &str = "device_id";
/// "1" once the tour was finished or skipped (P7), so it does not come back.
pub const TOUR_KEY: &str = "tour.done";
/// "1" once macOS has let Tilth read window titles (P8).
pub const TITLES_KEY: &str = "titles.had";
/// The settings that are "1" or "0". The desktop's are checked in `desktop::check_setting`.
const SWITCHES: [&str; 3] = [p5::TRACKER_KEY, p5::LOCKIN_KEY, TOUR_KEY];

/// Subject colours picked when none is given: the pigments in `src/theme.ts`, in its order and
/// letter case.
pub const PIGMENTS: [&str; 8] = [
    "#A63A2B", "#2F4A8A", "#1F6B52", "#855510", "#7A3B73", "#1E6478", "#56682A", "#A83660",
];

/// An error fit to show: plain and short. Crosses IPC as its message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DbError(pub String);

impl fmt::Display for DbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for DbError {}

impl From<rusqlite::Error> for DbError {
    fn from(e: rusqlite::Error) -> Self {
        DbError(format!("The garden could not be saved or read ({e})."))
    }
}

pub type Result<T> = std::result::Result<T, DbError>;

pub(crate) fn fail<T>(msg: &str) -> Result<T> {
    Err(DbError(msg.to_string()))
}

const GONE_SECTION: &str = "That section is gone.";
const GONE_SUBJECT: &str = "That subject is gone.";
const BUSY: &str = "Stop the session first.";
/// The error when no session is open. The clock in `commands.rs` stops when it sees this.
pub const NO_SESSION: &str = "No session is running.";
const ALREADY_RUNNING: &str = "A session is already running.";
const ARCHIVED: &str = "That subject is archived.";
const NEWER: &str = "This garden was saved by a newer Tilth.";
const OPEN_FAILED: &str = "Could not open the garden";

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub id: String,
    pub name: String,
    pub sort: i64,
    /// Set only for rows in the trash.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<i64>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Subject {
    pub id: String,
    pub section_id: Option<String>,
    pub name: String,
    pub color: String,
    pub sort: i64,
    pub archived: bool,
    pub points: i64,
    /// Focused minutes on the last 7 local days: the sum of `week`.
    #[serde(rename = "minutes7d")]
    pub minutes_7d: i64,
    /// Counted focused minutes on each of the last 7 local days, index 0 today, from planted
    /// sessions and from the open manual session once it has 10 focused minutes (it is then
    /// certain to be planted). Discarded sessions, an open one under 10 minutes and a detected
    /// one not planted yet add nothing. Feeds leaf density (spec 2.2).
    pub week: [i64; 7],
    /// When this subject's latest planted session ended, or how far the open manual session has
    /// reached once it has 10 focused minutes. The same sessions as `minutes_7d`.
    pub last_studied_at: Option<i64>,
    /// Set only for rows in the trash.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<i64>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    /// Always set on a manual session; an auto session's may be none ("Unsorted").
    pub subject_id: Option<String>,
    /// "manual" or "auto" (P5).
    pub source: Source,
    pub started_at: i64,
    pub focused_s: i64,
    pub points: i64,
    pub idle_s: i64,
    pub distracted_s: i64,
    /// The open session's last sample's class (P5), or null.
    pub state: Option<State>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Garden {
    pub seed: i64,
    pub total_points: i64,
    pub sections: Vec<Section>,
    pub subjects: Vec<Subject>,
    pub open_session: Option<Session>,
    /// The subject Start starts when none is picked (`Db::start_subject`).
    pub start_subject_id: Option<String>,
    pub settings: BTreeMap<String, String>,
    pub today: Today,
    pub streak: Streak,
    /// The goals in minutes, Monday first, as currently set.
    pub goals: [i64; 7],
    /// Live plants, in slot order (P4).
    pub plants: Vec<Plant>,
    /// Species found, animals unlocked and decorations earned, by `at`, then `ref`.
    pub unlocks: Vec<Unlock>,
    /// The on-screen animal cap: the `animals.max` setting, else 3.
    pub animals_max: i64,
    /// The lucky visitor here now (spec 2.15).
    pub visit: Option<Visit>,
    /// The focused seconds of the stretch going on, the open manual session's included, whether
    /// or not that counts yet (`Db::stretch_s`).
    pub stretch_s: i64,
    /// Sessions waiting in the Review inbox (P5).
    pub inbox_count: i64,
    /// Whether the tracker is on and available (P5).
    pub tracker: Tracker,
}

/// A plant in the garden (P4, spec 2.3).
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Plant {
    pub id: String,
    pub session_id: String,
    pub species: String,
    pub rarity: Rarity,
    /// The number of plants the garden had before it, deleted ones included. Never reused.
    pub slot: i64,
    /// The session's `ended_at`.
    pub planted_at: i64,
}

/// A plant just planted: what Stop reports and `tilth://planted` carries.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Planted {
    pub id: String,
    pub session_id: String,
    pub species: String,
    pub rarity: Rarity,
    pub slot: i64,
    pub planted_at: i64,
    /// The first plant of its species: it was just found.
    pub is_new: bool,
    /// What a lucky visitor multiplied its chances by: 1 with none here, and for a legendary.
    pub luck: u32,
}

/// An `unlocks` row: a species found, an animal unlocked or a decoration earned.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Unlock {
    /// "species", "animal" or "decor".
    pub kind: String,
    pub r#ref: String,
    pub at: i64,
}

/// Today's line in `get_garden`.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Today {
    /// The local date, `YYYY-MM-DD`.
    pub date: String,
    /// Counted seconds today (an open session under 10 minutes adds nothing yet).
    pub focused_s: i64,
    /// Today's goal in seconds: its row's, or the current goal of its weekday.
    pub goal_s: i64,
    pub streak_day: bool,
}

/// The payload of `tilth://goal`: a tick made this date a streak day.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GoalReached {
    pub date: String,
    pub focused_s: i64,
    pub goal_s: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StopResult {
    pub session: Session,
    /// Whether the session reached 10 focused minutes.
    pub counted: bool,
    /// The plant it planted (P4), or null when it did not count.
    pub planted: Option<Planted>,
}

/// The payload of `tilth://tick`.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Tick {
    pub subject_id: String,
    pub points_delta: i64,
    pub total_points: i64,
    pub focused_s: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Trash {
    pub sections: Vec<Section>,
    pub subjects: Vec<Subject>,
    /// Deleted rules (P5).
    pub rules: Vec<Rule>,
}

/// Fields `update_subject` may change. A missing field is left as it is; `sectionId: null`
/// moves the subject out of its section.
#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct SubjectPatch {
    pub name: Option<String>,
    pub color: Option<String>,
    #[serde(default, deserialize_with = "present")]
    pub section_id: Option<Option<String>>,
}

/// Tells a field given as null (`Some(None)`) from a missing one (`None`).
fn present<'de, D: Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Section,
    Subject,
    Rule,
}

impl Kind {
    /// "section" or "sections", "subject" or "subjects", "rule" or "rules".
    pub fn parse(kind: &str) -> Result<Kind> {
        match kind {
            "section" | "sections" => Ok(Kind::Section),
            "subject" | "subjects" => Ok(Kind::Subject),
            "rule" | "rules" => Ok(Kind::Rule),
            _ => fail("Unknown kind."),
        }
    }
}

/// Format characters that draw nothing. A name made only of these and white space reads as
/// blank, so it is refused like an empty one. The same list is in `src/state/garden-rules.ts`.
fn is_invisible(c: char) -> bool {
    matches!(
        c,
        '\u{00AD}'
            | '\u{034F}'
            | '\u{061C}'
            | '\u{115F}'
            | '\u{1160}'
            | '\u{17B4}'
            | '\u{17B5}'
            | '\u{180B}'..='\u{180F}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}'
            | '\u{3164}'
            | '\u{FE00}'..='\u{FE0F}'
            | '\u{FEFF}'
            | '\u{FFA0}'
    )
}

/// A name trimmed and checked, the same way as `cleanName` in `src/state/garden-rules.ts`:
/// 1. leading and trailing Unicode White_Space is trimmed (`str::trim`);
/// 2. no control character (Unicode Cc) anywhere;
/// 3. at least one character that is neither white space nor an invisible format character;
/// 4. 1 to 40 characters, counted in Unicode scalar values, in any script.
pub fn clean_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.chars().any(char::is_control) {
        return fail("Names can't hold control characters.");
    }
    if !name.chars().any(|c| !c.is_whitespace() && !is_invisible(c)) {
        return fail("A name is needed.");
    }
    // [DEFAULT] At most 40 characters, so a label stays short above its crown.
    if name.chars().count() > NAME_MAX {
        return fail("Names need 1 to 40 characters.");
    }
    Ok(name.to_string())
}

/// A colour checked to be `#RRGGBB`.
pub fn clean_color(color: &str) -> Result<String> {
    let c = color.trim();
    let ok = c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|ch| ch.is_ascii_hexdigit());
    if !ok {
        return fail("Colours look like #A63A2B.");
    }
    Ok(c.to_string())
}

/// Whether a setting's key and value are of a size that is kept.
pub(crate) fn setting_fits(key: &str, value: &str) -> bool {
    !key.is_empty() && key.chars().count() <= KEY_MAX && value.chars().count() <= VALUE_MAX
}

/// A setting's value as it is kept, or what is wrong with it. A key with no rule of its own takes
/// any value. `set_setting` and an import (`import.rs`) both ask here.
pub(crate) fn clean_setting(key: &str, value: &str, today: NaiveDate) -> Result<String> {
    let kept = match key {
        // Kept as plain digits ("060" is kept as "60").
        _ if streak::goal_weekday(key).is_some() => streak::parse_goal(value)
            .map(|minutes| minutes.to_string())
            .ok_or(streak::BAD_GOAL),
        // Kept as plain digits too ("05" is kept as "5").
        plants::ANIMALS_MAX_KEY => plants::parse_animals_max(plants::animal_catalog(), value)
            .map(|n| n.to_string())
            .ok_or(plants::BAD_ANIMALS_MAX),
        p5::IDLE_KEY => p5::parse_idle(value)
            .map(|n| n.to_string())
            .ok_or(p5::BAD_IDLE),
        stats::TERM_KEY => stats::parse_term(value, today).ok_or(stats::BAD_TERM),
        _ if SWITCHES.contains(&key) => matches!(value, "1" | "0")
            .then(|| value.to_string())
            .ok_or(p5::BAD_SWITCH),
        _ => desktop::check_setting(key, value).unwrap_or_else(|| Ok(value.to_string())),
    };
    kept.map_err(|e| DbError(e.to_string()))
}

/// A short plain reason the database file could not be opened.
fn open_failed(e: rusqlite::Error) -> DbError {
    DbError(format!("{OPEN_FAILED}: {e}."))
}

fn new_id() -> String {
    Uuid::now_v7().to_string()
}

/// A random garden seed from the v4 uuid's random bits (no extra crate for randomness).
fn random_seed() -> i64 {
    (Uuid::new_v4().as_u128() & 0xffff_ffff) as i64
}

/// The legacy localStorage seed, if it is a whole number that fits a u32.
fn legacy(seed: Option<f64>) -> Option<i64> {
    seed.filter(|s| s.is_finite() && s.fract() == 0.0 && *s >= 0.0 && *s <= u32::MAX as f64)
        .map(|s| s as i64)
}

/// The database's migration level. Refuses one saved by a newer Tilth, which this one cannot
/// read safely.
fn schema_version(conn: &Connection) -> Result<i64> {
    let have: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if have > MIGRATIONS.len() as i64 {
        return fail(NEWER);
    }
    Ok(have)
}

/// Applies every migration the database has not had yet. Safe to run again. A database from a
/// newer Tilth is refused and left untouched.
pub fn migrate(conn: &mut Connection) -> Result<()> {
    migrate_to(conn, SCHEMA)
}

/// `migrate`, but no further than schema `target`: an import is read into the schema its file
/// was written from, then brought up.
pub(crate) fn migrate_to(conn: &mut Connection, target: i64) -> Result<()> {
    let have = schema_version(conn)?;
    for (i, sql) in MIGRATIONS.iter().enumerate() {
        let version = i as i64 + 1;
        if version <= have || version > target {
            continue;
        }
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
    }
    Ok(())
}

/// The least used pigment among live subjects (archived ones count), compared without regard to
/// letter case; ties go to the earliest pigment. The same rule as the dev store's.
fn pick_color(tx: &Connection) -> Result<String> {
    let mut st = tx.prepare("SELECT color FROM subjects WHERE deleted_at IS NULL")?;
    let used: Vec<String> = st
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let uses = |p: &str| used.iter().filter(|c| c.eq_ignore_ascii_case(p)).count();
    let best = PIGMENTS
        .iter()
        .min_by_key(|p| uses(p))
        .copied()
        .unwrap_or(PIGMENTS[0]);
    Ok(best.to_string())
}

/// The local date of a moment (Unix ms), injectable so tests can fake zones and midnights.
pub type DateFn = Box<dyn Fn(i64) -> NaiveDate + Send>;

/// The local date of `ms` in the system's time zone.
pub fn local_date(ms: i64) -> NaiveDate {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|t| t.with_timezone(&chrono::Local).date_naive())
        .unwrap_or_default()
}

/// The open session's running sum of thousandths of a point, and what it has put on each day.
/// In memory only (see the module notes).
#[derive(Debug, Clone, PartialEq, Eq)]
struct Credit {
    session_id: String,
    milli: i64,
    days: BTreeMap<NaiveDate, DayShare>,
}

impl Credit {
    /// The state of a session with no memory of it: its points so far, no days.
    fn fresh(session: &Session) -> Credit {
        Credit {
            session_id: session.id.clone(),
            milli: session.points * 1000,
            days: BTreeMap::new(),
        }
    }
}

/// What one tick did.
struct Credited {
    session: Session,
    tick: Tick,
    goal: Option<GoalReached>,
    credit: Credit,
    day: NaiveDate,
}

pub struct Db {
    conn: Connection,
    device_id: String,
    date_of: DateFn,
    credit: Option<Credit>,
    /// The local date of the last tick, so the first tick of a new date works out freezes.
    last_tick_day: Option<NaiveDate>,
    /// The open session's tracker state (P5). In memory only.
    live: Option<LiveSession>,
    /// Whether the system gives the tracker a foreground window (P5). Set by the OS layer.
    tracker_available: bool,
    /// Whether macOS lets Tilth read window titles (P8); None on other systems. Set by the OS layer.
    titles_readable: Option<bool>,
    /// Per block rule, the moment before which it may not bring the overlay (Back to work,
    /// Allow 5 min).
    quiet: BTreeMap<String, i64>,
    /// Events for `AppState` to send (P5): `take_events`.
    events: Vec<Event>,
}

/// The open session's tracker state and the rows of its runs (P5).
#[derive(Debug, Clone)]
struct LiveSession {
    id: String,
    engine: Live,
    /// Driven by the tracker's samples rather than the clock.
    sampled: bool,
    /// Each engine run's `runs` row (None: the one run of a session picked up with no memory,
    /// which has no row; closing writes P3's one run for a session with no rows).
    run_ids: Vec<Option<String>>,
    /// The lock-in overlay showing, if any.
    lock: Option<Showing>,
    /// The rule of the last DISTRACT sample, while only IDLE ones came after it: the app the
    /// user went idle in front of.
    front: Option<String>,
}

impl LiveSession {
    fn new(id: &str, source: Source, started_at: i64, sampled: bool) -> LiveSession {
        LiveSession {
            id: id.to_string(),
            engine: Live::new(source, started_at),
            sampled,
            run_ids: Vec::new(),
            lock: None,
            front: None,
        }
    }

    /// A manual session picked up from its row with no memory of it: clock-driven, its focus
    /// one run from its start (P3).
    fn resume(session: &Session) -> LiveSession {
        let engine = Live::resume_manual(
            session.started_at,
            session.focused_s,
            session.idle_s,
            session.distracted_s,
        );
        LiveSession {
            id: session.id.clone(),
            run_ids: vec![None; engine.runs.len()],
            engine,
            sampled: false,
            lock: None,
            front: None,
        }
    }
}

/// One lock-in appearance.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Showing {
    block_id: String,
    rule_id: String,
    label: String,
}

/// Writes what a sample or a tick did to the runs: a row for each run started, the end of each
/// run ended.
fn write_runs(tx: &Connection, live: &mut LiveSession, changes: &[engine::Change]) -> Result<()> {
    live.run_ids.resize(live.engine.runs.len(), None);
    for change in changes {
        match *change {
            engine::Change::Started(i) => {
                let run = &live.engine.runs[i];
                let id = new_id();
                tx.execute(
                    "INSERT INTO runs (id, session_id, started_at, ended_at, ended_by) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![id, live.id, run.started_at, run.ended_at(), run.ended_by],
                )?;
                live.run_ids[i] = Some(id);
            }
            engine::Change::Ended(i) => {
                if let Some(id) = &live.run_ids[i] {
                    let run = &live.engine.runs[i];
                    tx.execute(
                        "UPDATE runs SET ended_at = ?2, ended_by = ?3 WHERE id = ?1",
                        params![id, run.ended_at(), run.ended_by],
                    )?;
                }
            }
        }
    }
    Ok(())
}

/// The open run's row takes the run's end as it stands (each save).
fn touch_run(tx: &Connection, live: &LiveSession) -> Result<()> {
    if let Some(i) = live.engine.open_run()
        && let Some(Some(id)) = live.run_ids.get(i)
    {
        tx.execute(
            "UPDATE runs SET ended_at = ?2 WHERE id = ?1",
            params![id, live.engine.runs[i].ended_at()],
        )?;
    }
    Ok(())
}

/// Ends a closing session's runs with `by` and returns its longest run in whole seconds. With
/// its memory the open run ends where it stands; any row still open without it ends at its last
/// saved end. A session with no run row gets P3's one run, `[started_at, started_at +
/// focused_s)`.
fn finish_runs_tx(
    tx: &Connection,
    session: &Session,
    live: Option<&mut LiveSession>,
    by: &'static str,
) -> Result<i64> {
    if let Some(live) = live {
        let changes: Vec<engine::Change> = live.engine.end_run(by).into_iter().collect();
        write_runs(tx, live, &changes)?;
    }
    tx.execute(
        "UPDATE runs SET ended_by = ?2 WHERE session_id = ?1 AND ended_by IS NULL",
        params![session.id, by],
    )?;
    let (rows, longest_ms) = runs_extent(tx, &session.id)?;
    if rows == 0 {
        tx.execute(
            "INSERT INTO runs (id, session_id, started_at, ended_at, ended_by) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                new_id(),
                session.id,
                session.started_at,
                session.started_at + session.focused_s * 1000,
                by
            ],
        )?;
        return Ok(session.focused_s);
    }
    Ok(longest_ms.unwrap_or(0).max(0) / 1000)
}

/// How many `runs` rows a session has and its longest run's length in ms.
fn runs_extent(tx: &Connection, session_id: &str) -> Result<(i64, Option<i64>)> {
    Ok(tx.query_row(
        "SELECT COUNT(*), MAX(ended_at - started_at) FROM runs WHERE session_id = ?1",
        [session_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}

/// Where the open manual session's new focus comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Feed {
    /// The clock's seconds since the last tick (the tracker off, P2).
    Clock(i64),
    /// What its samples have focused since the last save.
    Samples,
}

// The sessions that feed `week` and `last_studied_at`: planted ones, and the open manual one once
// it has the 10 minutes that make it count (the 600 below is `growth::MIN_SESSION_S`). A detected
// one grows no leaves until the user plants it.
const _: () = assert!(growth::MIN_SESSION_S == 600);
const COUNTED_SESSION: &str = "x.deleted_at IS NULL AND (x.status = 'planted'
  OR (x.status = 'open' AND x.source = 'manual' AND x.focused_s >= 600))";
const SUBJECT_COLUMNS: &str =
    "s.id, s.section_id, s.name, s.color, s.sort, s.archived, s.points, s.deleted_at,
  (SELECT MAX(COALESCE(x.ended_at, x.started_at + x.focused_s * 1000))
    FROM sessions x WHERE x.subject_id = s.id AND x.deleted_at IS NULL
      AND (x.status = 'planted'
        OR (x.status = 'open' AND x.source = 'manual' AND x.focused_s >= 600)))";

/// A subject row; `week` and `minutes_7d` are filled in by `Db::fill_weeks`.
fn subject_row(r: &Row<'_>) -> rusqlite::Result<Subject> {
    Ok(Subject {
        id: r.get(0)?,
        section_id: r.get(1)?,
        name: r.get(2)?,
        color: r.get(3)?,
        sort: r.get(4)?,
        archived: r.get::<_, i64>(5)? != 0,
        points: r.get(6)?,
        deleted_at: r.get(7)?,
        minutes_7d: 0,
        week: [0; 7],
        last_studied_at: r.get(8)?,
    })
}

/// A day's `daily` row, if it has one.
fn day_row(c: &Connection, date: NaiveDate) -> Result<Option<Day>> {
    Ok(c.query_row(
        "SELECT focused_s, goal_s, streak_day, freeze_used FROM daily WHERE date = ?1",
        [streak::date_key(date)],
        |r| {
            Ok(Day {
                focused_s: r.get(0)?,
                goal_s: r.get(1)?,
                streak_day: r.get::<_, i64>(2)? != 0,
                freeze_used: r.get::<_, i64>(3)? != 0,
            })
        },
    )
    .optional()?)
}

/// Every `daily` row by date. A row whose date does not read as `YYYY-MM-DD` is left out.
pub(crate) fn all_days(c: &Connection) -> Result<BTreeMap<NaiveDate, Day>> {
    let mut st = c.prepare("SELECT date, focused_s, goal_s, streak_day, freeze_used FROM daily")?;
    let rows = st
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                Day {
                    focused_s: r.get(1)?,
                    goal_s: r.get(2)?,
                    streak_day: r.get::<_, i64>(3)? != 0,
                    freeze_used: r.get::<_, i64>(4)? != 0,
                },
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(date, day)| streak::parse_date(&date).map(|d| (d, day)))
        .collect())
}

/// The goals in minutes, Monday first, as set (or the defaults).
pub(crate) fn goals_of(c: &Connection) -> Result<[i64; 7]> {
    let mut st = c.prepare("SELECT key, value FROM settings WHERE key LIKE 'goal._'")?;
    let set: Vec<(String, String)> = st
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(streak::goals_from(|key| {
        set.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }))
}

/// Works out the streak as of `today`, writing any freezes it uses first (`streak::walk`).
fn apply_freezes(tx: &Connection, today: NaiveDate, now: i64) -> Result<Streak> {
    let mut days = all_days(tx)?;
    let goals = goals_of(tx)?;
    // Past days with no row get one now, with the goal they have now, so they keep it.
    for date in streak::unrowed(&days, today) {
        let goal_s = goals[streak::weekday(date)] * 60;
        tx.execute(
            "INSERT INTO daily (date, focused_s, goal_s, streak_day, freeze_used, updated_at)
             VALUES (?1, 0, ?2, 0, 0, ?3) ON CONFLICT(date) DO NOTHING",
            params![streak::date_key(date), goal_s, now],
        )?;
        days.insert(
            date,
            Day {
                focused_s: 0,
                goal_s,
                streak_day: false,
                freeze_used: false,
            },
        );
    }
    let walk = streak::walk(&days, &goals, today);
    for date in &walk.freezes {
        tx.execute(
            "INSERT INTO daily (date, focused_s, goal_s, streak_day, freeze_used, updated_at)
             VALUES (?1, 0, ?2, 0, 1, ?3)
             ON CONFLICT(date) DO UPDATE SET freeze_used = 1, updated_at = excluded.updated_at",
            params![
                streak::date_key(*date),
                goals[streak::weekday(*date)] * 60,
                now
            ],
        )?;
    }
    Ok(walk.streak)
}

/// Adds a tick's counted seconds to its day's row (made with `goal_s` if new). Reports the goal
/// when this turns the day into a streak day and no goal was reported for the date before; with
/// `report` false (a past day planted from the inbox) it reports and records nothing. A day that
/// becomes a streak day keeps no freeze: one spent on it while it still looked missed (an inbox
/// session planted later) goes back to its week.
fn add_to_day(
    tx: &Connection,
    day: NaiveDate,
    row: Option<Day>,
    goal_s: i64,
    add_s: i64,
    now: i64,
    report: bool,
) -> Result<Option<GoalReached>> {
    let date = streak::date_key(day);
    let was = row.is_some_and(|r| r.streak_day);
    let focused_s = row.map_or(0, |r| r.focused_s) + add_s;
    let is = streak::is_streak_day(focused_s, goal_s);
    tx.execute(
        "INSERT INTO daily (date, focused_s, goal_s, streak_day, freeze_used, updated_at)
         VALUES (?1, ?2, ?3, ?4, 0, ?5)
         ON CONFLICT(date) DO UPDATE SET focused_s = excluded.focused_s,
           streak_day = excluded.streak_day,
           freeze_used = CASE WHEN excluded.streak_day = 1 THEN 0 ELSE daily.freeze_used END,
           updated_at = excluded.updated_at",
        params![date, focused_s, goal_s, is as i64, now],
    )?;
    if !is || was || !report {
        return Ok(None);
    }
    let payload = format!("{{\"date\":\"{date}\"}}");
    let sent: i64 = tx.query_row(
        "SELECT COUNT(*) FROM events WHERE type = 'goal' AND payload = ?1",
        [&payload],
        |r| r.get(0),
    )?;
    if sent > 0 {
        return Ok(None);
    }
    tx.execute(
        "INSERT INTO events (id, at, type, payload) VALUES (?1, ?2, 'goal', ?3)",
        params![new_id(), now, payload],
    )?;
    Ok(Some(GoalReached {
        date,
        focused_s,
        goal_s,
    }))
}

/// Total counted seconds: the sum of `daily.focused_s` (spec 2.3, "Total hours"), for the hours
/// milestones and the animals' and decorations' marks.
fn total_s(c: &Connection) -> Result<i64> {
    Ok(
        c.query_row("SELECT COALESCE(SUM(focused_s), 0) FROM daily", [], |r| {
            r.get(0)
        })?,
    )
}

/// The best streak as of `today`, as `get_garden` reports it, written nowhere: `streak::walk`
/// takes a past day with no row, and a freeze not yet written, as `apply_freezes` would.
fn best_streak(c: &Connection, today: NaiveDate) -> Result<i64> {
    Ok(streak::walk(&all_days(c)?, &goals_of(c)?, today)
        .streak
        .best)
}

/// Unlocks, at `at`, every animal and decoration whose mark the total counted seconds reach and
/// that has no row yet (spec 2.4, 2.5).
fn unlock_by_hours(tx: &Connection, device: &str, at: i64) -> Result<()> {
    let total = total_s(tx)?;
    let animals = plants::animals_reached(plants::animal_catalog(), total);
    let decor = plants::decor_reached(plants::decor_catalog(), total);
    let reached = animals
        .map(|a| ("animal", &a.id))
        .chain(decor.map(|d| ("decor", &d.id)));
    for (kind, id) in reached {
        tx.execute(
            "INSERT INTO unlocks (id, kind, ref, at, device_id) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(kind, ref) DO NOTHING",
            params![new_id(), kind, id, at, device],
        )?;
    }
    Ok(())
}

/// The runs a stretch is made of (spec 2.15), in time order: those of the counted sessions the
/// user started, and of the discarded ones, which add nothing to it but are no pause either; but
/// for ones that ended too long before `at` to matter to a visit then. The open session's are
/// left out unless `open`. A subquery and not a join, so years of runs are
/// passed over quickly: `runs` has no index to join by.
fn stretch_runs(conn: &Connection, at: i64, open: bool) -> Result<Vec<StretchRun>> {
    let sql = format!(
        "SELECT started_at, ended_at, ended_by,
           (SELECT d.status <> 'discarded' FROM sessions d WHERE d.id = session_id) FROM runs
         WHERE session_id IN (SELECT x.id FROM sessions x
           WHERE ({COUNTED_SESSION} OR (x.deleted_at IS NULL AND x.status = 'discarded'))
             AND x.source = 'manual' AND COALESCE(x.ended_at, ?1) > ?2
             AND (?3 OR x.status <> 'open'))
         ORDER BY started_at, id"
    );
    let from = at - visitors::look_back_ms(visitors::visitor_catalog());
    let mut st = conn.prepare(&sql)?;
    let runs = st
        .query_map(params![at, from, open], |r| {
            let by: Option<String> = r.get(2)?;
            Ok(StretchRun {
                started_at: r.get(0)?,
                ended_at: r.get(1)?,
                end: by.as_deref().map_or(End::Break, End::of),
                adds: r.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(runs)
}

/// The lucky visitor here at `at` (spec 2.15), worked out from the runs and plants as saved.
fn visit_tx(conn: &Connection, at: i64) -> Result<Option<Visit>> {
    let walked = visitors::walk(visitors::visitor_catalog(), stretch_runs(conn, at, true)?);
    let Some(first) = walked.arrivals.iter().map(|a| a.at).min() else {
        return Ok(None);
    };
    let mut st = conn.prepare("SELECT rarity, planted_at FROM plants WHERE planted_at >= ?1")?;
    let plants: Vec<(String, i64)> = st
        .query_map([first], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let plants: Vec<(Rarity, i64)> = plants
        .iter()
        .filter_map(|(rarity, at)| Some((Rarity::parse(rarity)?, *at)))
        .collect();
    Ok(visitors::visit_at(&walked.arrivals, &plants, at))
}

/// A planted session, as planting reads it.
struct Sown<'a> {
    id: &'a str,
    /// Its longest unbroken run in seconds (until P5 a manual session's credited focused time,
    /// `sessions.longest_run_s`).
    longest_run_s: i64,
    /// Its `ended_at`: the plant's `planted_at`.
    ended_at: i64,
}

/// Plants a planted session's one plant (spec 2.3): the first legendary owed, if `owing` gives
/// the local date the best streak is worked out to (None for the pre-P4 backfill, which owes
/// none), else its roll with the epic cap. Its slot is the number of plants the garden has ever
/// had; the first plant of a species writes its `unlocks` row, at `planted_at`. A lucky visitor
/// here at `planted_at` lends its luck (spec 2.15), but not to the backfill, which plants what
/// P4 would have. None, and nothing written, if the session already has a plant.
fn plant_tx(
    tx: &Connection,
    device: &str,
    date_of: &dyn Fn(i64) -> NaiveDate,
    sown: &Sown<'_>,
    owing: Option<NaiveDate>,
    now: i64,
) -> Result<Option<Planted>> {
    let (have, slot): (i64, i64) = tx.query_row(
        "SELECT COUNT(*) FILTER (WHERE session_id = ?1), COUNT(*) FROM plants",
        [sown.id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if have > 0 {
        return Ok(None);
    }
    let catalog = plants::species_catalog();
    let mut st = tx.prepare("SELECT DISTINCT species FROM plants")?;
    let found: HashSet<String> = st
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let (owed, visit) = match owing {
        Some(today) => {
            let (best, total) = (best_streak(tx, today)?, total_s(tx)?);
            let owed = plants::owed_legendaries(catalog, best, total, |s| found.contains(s));
            (owed, visit_tx(tx, sown.ended_at)?)
        }
        None => (Vec::new(), None),
    };
    let luck = Luck {
        times: visit.map_or(1, |v| v.luck),
        found: Some(&found),
    };
    // Live epics planted in the local week (Monday to Sunday) of this plant's planted_at.
    let week = date_of(sown.ended_at).iso_week();
    let mut st =
        tx.prepare("SELECT planted_at FROM plants WHERE deleted_at IS NULL AND rarity = 'epic'")?;
    let epics = st
        .query_map([], |r| r.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .filter(|at| date_of(*at).iso_week() == week)
        .count() as i64;
    let choice = plants::choose(catalog, sown.id, sown.longest_run_s, epics, &owed, &luck);
    let id = new_id();
    tx.execute(
        "INSERT INTO plants (id, session_id, species, rarity, slot, planted_at, updated_at, deleted_at, device_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8)",
        params![
            id,
            sown.id,
            choice.species,
            choice.rarity.as_str(),
            slot,
            sown.ended_at,
            now,
            device
        ],
    )?;
    let is_new = tx.execute(
        "INSERT INTO unlocks (id, kind, ref, at, device_id) VALUES (?1, 'species', ?2, ?3, ?4)
         ON CONFLICT(kind, ref) DO NOTHING",
        params![new_id(), choice.species, sown.ended_at, device],
    )? == 1;
    Ok(Some(Planted {
        id,
        session_id: sown.id.to_string(),
        species: choice.species.to_string(),
        rarity: choice.rarity,
        slot,
        planted_at: sown.ended_at,
        is_new,
        luck: match choice.rarity {
            Rarity::Legendary => 1,
            _ => luck.times,
        },
    }))
}

/// What P4 does to a garden it opens, before anything else, and safe to do again: plants every
/// planted session that has no plant (gardens from before P4, and sessions migration 002
/// closed), in the order they ended (ties by id), with the roll and the epic cap but no
/// legendaries; then unlocks, at `now`, every animal and decoration whose mark the total already
/// passes (a garden from before P7b has the hours and no decorations).
/// Returns how many it planted.
fn catch_up_tx(
    tx: &Connection,
    device: &str,
    date_of: &dyn Fn(i64) -> NaiveDate,
    now: i64,
) -> Result<usize> {
    let mut st = tx.prepare(
        "SELECT id, longest_run_s, COALESCE(ended_at, started_at + focused_s * 1000) AS ended
         FROM sessions x
         WHERE status = 'planted' AND NOT EXISTS (SELECT 1 FROM plants p WHERE p.session_id = x.id)
         ORDER BY ended, id",
    )?;
    let waiting: Vec<(String, i64, i64)> = st
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (id, longest_run_s, ended_at) in &waiting {
        let sown = Sown {
            id,
            longest_run_s: *longest_run_s,
            ended_at: *ended_at,
        };
        plant_tx(tx, device, date_of, &sown, None, now)?;
    }
    unlock_by_hours(tx, device, now)?;
    Ok(waiting.len())
}

fn plant_row(r: &Row<'_>) -> rusqlite::Result<Plant> {
    let rarity: String = r.get(3)?;
    Ok(Plant {
        id: r.get(0)?,
        session_id: r.get(1)?,
        species: r.get(2)?,
        rarity: Rarity::parse(&rarity).ok_or_else(|| {
            rusqlite::Error::FromSqlConversionFailure(
                3,
                rusqlite::types::Type::Text,
                format!("unknown rarity {rarity:?}").into(),
            )
        })?,
        slot: r.get(4)?,
        planted_at: r.get(5)?,
    })
}

fn section_row(r: &Row<'_>) -> rusqlite::Result<Section> {
    Ok(Section {
        id: r.get(0)?,
        name: r.get(1)?,
        sort: r.get(2)?,
        deleted_at: r.get(3)?,
    })
}

fn session_row(r: &Row<'_>) -> rusqlite::Result<Session> {
    let source: Option<String> = r.get(5)?;
    Ok(Session {
        id: r.get(0)?,
        subject_id: r.get(1)?,
        started_at: r.get(2)?,
        focused_s: r.get(3)?,
        points: r.get(4)?,
        source: source
            .as_deref()
            .and_then(Source::parse)
            .unwrap_or(Source::Manual),
        idle_s: r.get(6)?,
        distracted_s: r.get(7)?,
        state: None,
    })
}

const SESSION_COLUMNS: &str =
    "id, subject_id, started_at, focused_s, points, source, idle_s, distracted_s";

fn open_session_tx(tx: &Connection) -> Result<Option<Session>> {
    let sql = format!(
        "SELECT {SESSION_COLUMNS} FROM sessions WHERE status = 'open' AND deleted_at IS NULL
         ORDER BY started_at LIMIT 1"
    );
    Ok(tx.query_row(&sql, [], session_row).optional()?)
}

fn section_is_live(tx: &Connection, id: &str) -> Result<bool> {
    let n: i64 = tx.query_row(
        "SELECT COUNT(*) FROM sections WHERE id = ?1 AND deleted_at IS NULL",
        [id],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

/// A live subject's archived flag and section, or an error if it is gone.
fn live_subject(tx: &Connection, id: &str) -> Result<(bool, Option<String>)> {
    tx.query_row(
        "SELECT archived, section_id FROM subjects WHERE id = ?1 AND deleted_at IS NULL",
        [id],
        |r| Ok((r.get::<_, i64>(0)? != 0, r.get(1)?)),
    )
    .optional()?
    .ok_or_else(|| DbError(GONE_SUBJECT.to_string()))
}

fn next_section_sort(tx: &Connection) -> Result<i64> {
    Ok(tx.query_row(
        "SELECT COALESCE(MAX(sort) + 1, 0) FROM sections WHERE deleted_at IS NULL",
        [],
        |r| r.get(0),
    )?)
}

fn next_subject_sort(tx: &Connection, section_id: Option<&str>) -> Result<i64> {
    Ok(tx.query_row(
        "SELECT COALESCE(MAX(sort) + 1, 0) FROM subjects WHERE deleted_at IS NULL AND section_id IS ?1",
        [section_id],
        |r| r.get(0),
    )?)
}

/// Live subjects in a section (none: in no section) with their sort, in their current order.
fn subjects_in(tx: &Connection, section_id: Option<&str>) -> Result<Vec<(String, i64)>> {
    let mut st =
        tx.prepare("SELECT id, sort FROM subjects WHERE deleted_at IS NULL AND section_id IS ?1 ORDER BY sort, id")?;
    let rows = st
        .query_map([section_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

/// Credits the open manual session (`live`'s) from `feed`, as a tick, inside `tx`: the clock's
/// seconds extend its run; or its samples' focus since the last save is counted. Each newly
/// credited minute gets its run's bonus. Saves its idle and distracted time, its longest run
/// and its open run's end too. `live` is left as it will stand after the commit.
#[allow(clippy::too_many_arguments)]
fn credit_live_tx(
    tx: &Transaction<'_>,
    device: &str,
    date_of: &dyn Fn(i64) -> NaiveDate,
    credit: Option<&Credit>,
    last_day: Option<NaiveDate>,
    live: &mut LiveSession,
    feed: Feed,
    now: i64,
) -> Result<Credited> {
    let Some(row) = open_session_tx(tx)?.filter(|s| s.id == live.id) else {
        return fail(NO_SESSION);
    };
    let secs = match feed {
        Feed::Clock(secs) => {
            let changes = live.engine.add_clock(secs.max(0) * 1000, now);
            write_runs(tx, live, &changes)?;
            secs.max(0)
        }
        Feed::Samples => (live.engine.focus_s() - row.focused_s).max(0),
    };
    let engine = &live.engine;
    let mut done = Db::add_focus_tx(
        tx,
        device,
        date_of,
        credit,
        last_day,
        secs,
        &|m| engine.run_bonus(m),
        now,
    )?;
    done.session.idle_s = engine.kept_idle_ms() / 1000;
    done.session.distracted_s = engine.kept_distract_ms() / 1000;
    done.session.state = engine.state;
    tx.execute(
        "UPDATE sessions SET idle_s = ?2, distracted_s = ?3, longest_run_s = ?4 WHERE id = ?1",
        params![
            live.id,
            done.session.idle_s,
            done.session.distracted_s,
            engine.longest_run_ms() / 1000
        ],
    )?;
    touch_run(tx, live)?;
    Ok(done)
}

fn running_on(tx: &Connection, subject_id: &str) -> Result<bool> {
    Ok(open_session_tx(tx)?
        .is_some_and(|s| s.source == Source::Manual && s.subject_id.as_deref() == Some(subject_id)))
}

impl Db {
    /// Opens (or makes) the database file, migrates it and makes sure it has a device id.
    /// Fails with "Could not open the garden: <reason>". The file is never deleted or renamed.
    pub fn open(path: &Path, now: i64) -> Result<Db> {
        let conn = Connection::open(path).map_err(open_failed)?;
        Self::init(conn, now).map_err(|e| {
            if e.0.starts_with(OPEN_FAILED) {
                e
            } else {
                DbError(format!("{OPEN_FAILED}: {}", e.0))
            }
        })
    }

    /// A fresh database in memory, for tests.
    pub fn open_in_memory(now: i64) -> Result<Db> {
        Self::init(Connection::open_in_memory()?, now)
    }

    /// `open` over a connection already made (an import's, P7).
    pub(crate) fn init(mut conn: Connection, now: i64) -> Result<Db> {
        conn.pragma_update(None, "busy_timeout", 5000)
            .map_err(open_failed)?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(open_failed)?;
        // The first read of the file: a file that is not a database fails here. A database from a
        // newer Tilth is refused before anything is written to it, journal mode included.
        let have: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(open_failed)?;
        if have > MIGRATIONS.len() as i64 {
            return fail(NEWER);
        }
        // In memory this answers "memory"; on disk, "wal".
        let _: String = conn
            .pragma_update_and_check(None, "journal_mode", "WAL", |r| r.get(0))
            .map_err(open_failed)?;
        migrate(&mut conn)?;
        let kept: Option<String> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                [DEVICE_KEY],
                |r| r.get(0),
            )
            .optional()?;
        let device_id = match kept {
            Some(id) => id,
            None => {
                let id = Uuid::now_v7().to_string();
                conn.execute(
                    "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
                    params![DEVICE_KEY, id, now],
                )?;
                id
            }
        };
        p5::seed_rules(&mut conn, &device_id, now)?;
        Ok(Db {
            conn,
            device_id,
            date_of: Box::new(local_date),
            credit: None,
            last_tick_day: None,
            live: None,
            tracker_available: false,
            titles_readable: None,
            quiet: BTreeMap::new(),
            events: Vec::new(),
        })
    }

    /// Sets how a moment (Unix ms) maps to its local date. The system's zone by default.
    pub fn set_date_of(&mut self, date_of: impl Fn(i64) -> NaiveDate + Send + 'static) {
        self.date_of = Box::new(date_of);
        self.last_tick_day = None;
    }

    /// Takes what the system told the database this one replaces (an import, a recovery): how
    /// dates are read and whether the tracker sees a window and its title. The tracker says so
    /// only when it changes, so a new database would never hear.
    pub(crate) fn take_over(&mut self, old: Db) {
        self.date_of = old.date_of;
        self.tracker_available = old.tracker_available;
        self.titles_readable = old.titles_readable;
    }

    /// Folds the write-ahead log into the file and removes it, so the file is whole in itself and
    /// can be moved or replaced once this is closed. Fails, changing nothing, while another
    /// program has the file open.
    pub(crate) fn to_one_file(&self) -> Result<()> {
        let mode: String =
            self.conn
                .pragma_update_and_check(None, "journal_mode", "DELETE", |r| r.get(0))?;
        if mode != "delete" {
            return fail("Another program is using the garden's file.");
        }
        Ok(())
    }

    /// The local date of `ms`.
    pub fn date_of(&self, ms: i64) -> NaiveDate {
        (self.date_of)(ms)
    }

    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    pub fn device_id(&self) -> &str {
        &self.device_id
    }

    /// The tree's seed and point total, making the row the first time.
    fn ensure_tree(
        tx: &Transaction<'_>,
        device: &str,
        legacy_seed: Option<f64>,
        now: i64,
    ) -> Result<(i64, i64)> {
        let kept: Option<(i64, i64)> = tx
            .query_row(
                "SELECT seed, total_points FROM tree ORDER BY id LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some(found) = kept {
            return Ok(found);
        }
        let seed = legacy(legacy_seed).unwrap_or_else(random_seed);
        tx.execute(
            "INSERT INTO tree (id, seed, total_points, updated_at, device_id) VALUES (?1, ?2, 0, ?3, ?4)",
            params![new_id(), seed, now, device],
        )?;
        Ok((seed, 0))
    }

    pub fn get_garden(&mut self, legacy_seed: Option<f64>, now: i64) -> Result<Garden> {
        let today = (self.date_of)(now);
        let tx = self.conn.transaction()?;
        catch_up_tx(&tx, &self.device_id, &*self.date_of, now)?;
        let (seed, total_points) = Self::ensure_tree(&tx, &self.device_id, legacy_seed, now)?;
        let streak = apply_freezes(&tx, today, now)?;
        tx.commit()?;
        let titles = self.titles(now)?;
        let settings = self.settings()?;
        let animals_max = plants::animals_max_from(
            plants::animal_catalog(),
            settings.get(plants::ANIMALS_MAX_KEY).map(String::as_str),
        );
        Ok(Garden {
            seed,
            total_points,
            sections: self.sections()?,
            subjects: self.subjects(now)?,
            open_session: self.open_session()?,
            start_subject_id: self.start_subject()?.map(|(id, _)| id),
            settings,
            today: self.today(now)?,
            streak,
            goals: goals_of(&self.conn)?,
            plants: self.plants()?,
            unlocks: self.unlocks()?,
            animals_max,
            visit: self.visit(now)?,
            stretch_s: self.stretch_s(now)?,
            inbox_count: self.inbox_count()?,
            tracker: Tracker {
                on: self.tracker_on()?,
                available: self.tracker_available,
                titles,
            },
        })
    }

    /// Plants the planted sessions that have none and unlocks the animals and decorations the total
    /// already passes (`catch_up_tx`). `get_garden` and the launch's `close_open_sessions` do this
    /// first; returns how many sessions it planted.
    pub fn catch_up(&mut self, now: i64) -> Result<usize> {
        let tx = self.conn.transaction()?;
        let planted = catch_up_tx(&tx, &self.device_id, &*self.date_of, now)?;
        tx.commit()?;
        Ok(planted)
    }

    /// The lucky visitor here at `now` (spec 2.15). Reads only.
    pub fn visit(&self, now: i64) -> Result<Option<Visit>> {
        visit_tx(&self.conn, now)
    }

    /// The focused seconds of the stretch going on at `now` (spec 2.15): the planted sessions'
    /// runs as saved, then the open manual session's as its engine has them.
    pub fn stretch_s(&self, now: i64) -> Result<i64> {
        let open = open_session_tx(&self.conn)?;
        let live = self.live.as_ref().filter(|l| {
            l.engine.source == Source::Manual && open.as_ref().is_some_and(|o| o.id == l.id)
        });
        let mut runs = stretch_runs(&self.conn, now, false)?;
        runs.extend(
            live.iter()
                .flat_map(|l| &l.engine.runs)
                .map(|r| StretchRun {
                    started_at: r.started_at,
                    ended_at: r.ended_at(),
                    end: r.ended_by.map_or(End::Going, End::of),
                    adds: true,
                }),
        );
        // Until the clock's first tick a session has no run yet, and the pause before it ended
        // where it began.
        let at = live.map_or(now, |l| {
            if l.sampled || !l.engine.runs.is_empty() {
                now
            } else {
                l.engine.started_at.min(now)
            }
        });
        let catalog = visitors::visitor_catalog();
        let walked = visitors::walk(catalog, runs);
        Ok(visitors::stretch_ms(catalog, &walked, at) / 1000)
    }

    /// Live plants in slot order.
    pub fn plants(&self) -> Result<Vec<Plant>> {
        let mut st = self.conn.prepare(
            "SELECT id, COALESCE(session_id, ''), species, rarity, slot, planted_at FROM plants
             WHERE deleted_at IS NULL ORDER BY slot, id",
        )?;
        let rows = st
            .query_map([], plant_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Every unlock, by `at`, then `ref`, then `kind`.
    pub fn unlocks(&self) -> Result<Vec<Unlock>> {
        let mut st = self
            .conn
            .prepare("SELECT kind, ref, at FROM unlocks ORDER BY at, ref, kind")?;
        let rows = st
            .query_map([], |r| {
                Ok(Unlock {
                    kind: r.get(0)?,
                    r#ref: r.get(1)?,
                    at: r.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Today's counted seconds, goal and whether it is a streak day.
    pub fn today(&self, now: i64) -> Result<Today> {
        let today = (self.date_of)(now);
        let row = day_row(&self.conn, today)?;
        let goal_s = match row {
            Some(r) => r.goal_s,
            None => goals_of(&self.conn)?[streak::weekday(today)] * 60,
        };
        Ok(Today {
            date: streak::date_key(today),
            focused_s: row.map_or(0, |r| r.focused_s),
            goal_s,
            streak_day: row.is_some_and(|r| r.streak_day),
        })
    }

    /// Fills in each subject's `week` and `minutes_7d` as of `now` (see the module notes).
    fn fill_weeks(&self, subjects: &mut [Subject], now: i64) -> Result<()> {
        let today = (self.date_of)(now);
        let first = today - chrono::TimeDelta::days(6);
        let mut ms: BTreeMap<String, [i64; 7]> = BTreeMap::new();
        let mut add = |subject: &str, day: NaiveDate, len: i64| {
            let back = (today - day).num_days();
            if (0..7).contains(&back) {
                ms.entry(subject.to_string()).or_default()[back as usize] += len;
            }
        };
        // Each tick's counted seconds, on the tick's day.
        let sql = format!(
            "SELECT x.subject_id, d.date, d.focused_s FROM session_days d
             JOIN sessions x ON x.id = d.session_id
             WHERE {COUNTED_SESSION} AND x.subject_id IS NOT NULL AND d.date >= ?1 AND d.date <= ?2"
        );
        let mut st = self.conn.prepare(&sql)?;
        let rows: Vec<(String, String, i64)> = st
            .query_map([streak::date_key(first), streak::date_key(today)], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        for (subject, date, secs) in rows {
            if let Some(day) = streak::parse_date(&date) {
                add(&subject, day, secs * 1000);
            }
        }
        // Sessions from before migration 003, with no days of their own: laid out on their span.
        // A generous bound: seven local days never reach back past nine days of UTC.
        let since = now - 9 * DAY_MS;
        let sql = format!(
            "SELECT x.subject_id, x.started_at, x.focused_s FROM sessions x
             WHERE {COUNTED_SESSION} AND x.subject_id IS NOT NULL
               AND x.started_at + x.focused_s * 1000 > ?1
               AND NOT EXISTS (SELECT 1 FROM session_days d WHERE d.session_id = x.id)"
        );
        let mut st = self.conn.prepare(&sql)?;
        let spans: Vec<(String, i64, i64)> = st
            .query_map([since], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (subject, started_at, focused_s) in spans {
            let end = started_at + focused_s * 1000;
            for (day, len) in streak::split_by_day(started_at, end, &*self.date_of) {
                add(&subject, day, len);
            }
        }
        for s in subjects {
            if let Some(days) = ms.get(&s.id) {
                s.week = days.map(|m| m / 60_000);
            }
            s.minutes_7d = s.week.iter().sum();
        }
        Ok(())
    }

    pub fn sections(&self) -> Result<Vec<Section>> {
        let mut st = self.conn.prepare(
            "SELECT id, name, sort, deleted_at FROM sections WHERE deleted_at IS NULL ORDER BY sort, id",
        )?;
        let rows = st
            .query_map([], section_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Live subjects, archived ones included, in tree order.
    /// The subject Start starts when none is picked, from the composer, the tray, the hotkey and
    /// the widget alike: that of the last manual session whose subject is live (one under 10
    /// minutes counts: it is still what the user last chose), else the live subject studied
    /// last. Its id and name.
    pub fn start_subject(&self) -> Result<Option<(String, String)>> {
        let pair = |r: &Row<'_>| Ok((r.get(0)?, r.get(1)?));
        let tracked = self
            .conn
            .query_row(
                "SELECT s.id, s.name FROM sessions x JOIN subjects s ON s.id = x.subject_id
                 WHERE x.source = 'auto' AND x.status = 'open' AND x.deleted_at IS NULL
                   AND s.deleted_at IS NULL AND s.archived = 0
                 ORDER BY x.started_at DESC, x.id DESC LIMIT 1",
                [],
                pair,
            )
            .optional()?;
        if tracked.is_some() {
            return Ok(tracked);
        }
        let chosen = self
            .conn
            .query_row(
                "SELECT s.id, s.name FROM sessions x JOIN subjects s ON s.id = x.subject_id
                 WHERE x.source = 'manual' AND x.deleted_at IS NULL
                   AND s.deleted_at IS NULL AND s.archived = 0
                 ORDER BY x.started_at DESC, x.id DESC LIMIT 1",
                [],
                pair,
            )
            .optional()?;
        if chosen.is_some() {
            return Ok(chosen);
        }
        Ok(self
            .conn
            .query_row(
                &format!(
                    "SELECT s.id, s.name FROM sessions x JOIN subjects s ON s.id = x.subject_id
                     WHERE {COUNTED_SESSION} AND s.deleted_at IS NULL AND s.archived = 0
                     ORDER BY x.ended_at DESC, x.id DESC LIMIT 1"
                ),
                [],
                pair,
            )
            .optional()?)
    }

    pub fn subjects(&self, now: i64) -> Result<Vec<Subject>> {
        let sql = format!(
            "SELECT {SUBJECT_COLUMNS} FROM subjects s
             LEFT JOIN sections c ON c.id = s.section_id AND c.deleted_at IS NULL
             WHERE s.deleted_at IS NULL
             ORDER BY c.id IS NULL, c.sort, s.sort, s.id"
        );
        let mut st = self.conn.prepare(&sql)?;
        let mut rows = st
            .query_map([], subject_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        self.fill_weeks(&mut rows, now)?;
        Ok(rows)
    }

    fn subject(&self, id: &str, now: i64) -> Result<Subject> {
        let sql = format!("SELECT {SUBJECT_COLUMNS} FROM subjects s WHERE s.id = ?1");
        let mut subject = self
            .conn
            .query_row(&sql, params![id], subject_row)
            .optional()?
            .ok_or_else(|| DbError(GONE_SUBJECT.to_string()))?;
        self.fill_weeks(std::slice::from_mut(&mut subject), now)?;
        Ok(subject)
    }

    fn section(&self, id: &str) -> Result<Section> {
        self.conn
            .query_row(
                "SELECT id, name, sort, deleted_at FROM sections WHERE id = ?1",
                [id],
                section_row,
            )
            .optional()?
            .ok_or_else(|| DbError(GONE_SECTION.to_string()))
    }

    /// The open session (manual or auto) with what its memory knows beyond its row: the
    /// focused, idle and distracted time up to the last sample, an auto session's subject so far,
    /// and the last sample's class.
    pub fn open_session(&self) -> Result<Option<Session>> {
        let Some(mut s) = open_session_tx(&self.conn)? else {
            return Ok(None);
        };
        if let Some(live) = self.live.as_ref().filter(|l| l.id == s.id) {
            let e = &live.engine;
            s.focused_s = s.focused_s.max(e.focus_s());
            s.idle_s = s.idle_s.max(e.kept_idle_ms() / 1000);
            s.distracted_s = s.distracted_s.max(e.kept_distract_ms() / 1000);
            if s.source == Source::Auto {
                s.subject_id = e.subject().map(str::to_string).or(s.subject_id);
            }
            s.state = e.state;
        }
        Ok(Some(s))
    }

    // ---- sections ----

    pub fn create_section(&mut self, name: &str, now: i64) -> Result<Section> {
        let name = clean_name(name)?;
        let tx = self.conn.transaction()?;
        let sort = next_section_sort(&tx)?;
        let id = new_id();
        tx.execute(
            "INSERT INTO sections (id, name, sort, updated_at, deleted_at, device_id) VALUES (?1, ?2, ?3, ?4, NULL, ?5)",
            params![id, name, sort, now, self.device_id],
        )?;
        tx.commit()?;
        self.section(&id)
    }

    pub fn rename_section(&mut self, id: &str, name: &str, now: i64) -> Result<()> {
        let name = clean_name(name)?;
        let n = self.conn.execute(
            "UPDATE sections SET name = ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1 AND deleted_at IS NULL",
            params![id, name, now, self.device_id],
        )?;
        if n == 0 {
            return fail(GONE_SECTION);
        }
        Ok(())
    }

    /// Soft-deletes a section. Its subjects move to no section, after the subjects already
    /// there, keeping their order.
    pub fn delete_section(&mut self, id: &str, now: i64) -> Result<()> {
        let tx = self.conn.transaction()?;
        if !section_is_live(&tx, id)? {
            return fail(GONE_SECTION);
        }
        let start = next_subject_sort(&tx, None)?;
        let moving: Vec<String> = {
            let mut st = tx.prepare(
                "SELECT id FROM subjects WHERE section_id = ?1 AND deleted_at IS NULL ORDER BY sort, id",
            )?;
            st.query_map([id], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?
        };
        for (i, subject) in moving.iter().enumerate() {
            tx.execute(
                "UPDATE subjects SET section_id = NULL, sort = ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1",
                params![subject, start + i as i64, now, self.device_id],
            )?;
        }
        tx.execute(
            "UPDATE sections SET deleted_at = ?2, updated_at = ?2, device_id = ?3 WHERE id = ?1",
            params![id, now, self.device_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    // ---- subjects ----

    pub fn create_subject(
        &mut self,
        name: &str,
        section_id: Option<&str>,
        color: Option<&str>,
        now: i64,
    ) -> Result<Subject> {
        let name = clean_name(name)?;
        let color = color.map(clean_color).transpose()?;
        let tx = self.conn.transaction()?;
        if let Some(section) = section_id
            && !section_is_live(&tx, section)?
        {
            return fail(GONE_SECTION);
        }
        let color = match color {
            Some(c) => c,
            None => pick_color(&tx)?,
        };
        let sort = next_subject_sort(&tx, section_id)?;
        let id = new_id();
        tx.execute(
            "INSERT INTO subjects (id, section_id, name, color, sort, archived, points, updated_at, deleted_at, device_id)
             VALUES (?1, ?2, ?3, ?4, ?5, 0, 0, ?6, NULL, ?7)",
            params![id, section_id, name, color, sort, now, self.device_id],
        )?;
        tx.commit()?;
        self.subject(&id, now)
    }

    pub fn update_subject(&mut self, id: &str, patch: &SubjectPatch, now: i64) -> Result<Subject> {
        let name = patch.name.as_deref().map(clean_name).transpose()?;
        let color = patch.color.as_deref().map(clean_color).transpose()?;
        let tx = self.conn.transaction()?;
        let (_, current_section) = live_subject(&tx, id)?;
        if let Some(name) = name {
            tx.execute(
                "UPDATE subjects SET name = ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1",
                params![id, name, now, self.device_id],
            )?;
        }
        if let Some(color) = color {
            tx.execute(
                "UPDATE subjects SET color = ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1",
                params![id, color, now, self.device_id],
            )?;
        }
        if let Some(section) = &patch.section_id
            && *section != current_section
        {
            if let Some(s) = section
                && !section_is_live(&tx, s)?
            {
                return fail(GONE_SECTION);
            }
            // A subject that changes section goes to the end of its new one.
            let sort = next_subject_sort(&tx, section.as_deref())?;
            tx.execute(
                "UPDATE subjects SET section_id = ?2, sort = ?3, updated_at = ?4, device_id = ?5 WHERE id = ?1",
                params![id, section, sort, now, self.device_id],
            )?;
        }
        tx.commit()?;
        self.subject(id, now)
    }

    pub fn archive_subject(&mut self, id: &str, archived: bool, now: i64) -> Result<()> {
        let tx = self.conn.transaction()?;
        live_subject(&tx, id)?;
        if archived && running_on(&tx, id)? {
            return fail(BUSY);
        }
        tx.execute(
            "UPDATE subjects SET archived = ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1",
            params![id, archived as i64, now, self.device_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Soft-deletes a subject. Its points stay on its row and on the tree's total.
    pub fn delete_subject(&mut self, id: &str, now: i64) -> Result<()> {
        let tx = self.conn.transaction()?;
        live_subject(&tx, id)?;
        if running_on(&tx, id)? {
            return fail(BUSY);
        }
        tx.execute(
            "UPDATE subjects SET deleted_at = ?2, updated_at = ?2, device_id = ?3 WHERE id = ?1",
            params![id, now, self.device_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Moves `from`'s sessions, rules and points into `into`, then soft-deletes `from` (with 0
    /// points, so restoring it counts nothing twice). The tree's total is unchanged.
    pub fn merge_subjects(&mut self, from: &str, into: &str, now: i64) -> Result<Subject> {
        if from == into {
            return fail("A subject cannot merge into itself.");
        }
        let tx = self.conn.transaction()?;
        live_subject(&tx, from)?;
        live_subject(&tx, into)?;
        if running_on(&tx, from)? {
            return fail(BUSY);
        }
        let points: i64 =
            tx.query_row("SELECT points FROM subjects WHERE id = ?1", [from], |r| {
                r.get(0)
            })?;
        tx.execute(
            "UPDATE sessions SET subject_id = ?2, updated_at = ?3, device_id = ?4 WHERE subject_id = ?1",
            params![from, into, now, self.device_id],
        )?;
        tx.execute(
            "UPDATE rules SET subject_id = ?2, updated_at = ?3, device_id = ?4 WHERE subject_id = ?1",
            params![from, into, now, self.device_id],
        )?;
        tx.execute(
            "UPDATE subjects SET points = points + ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1",
            params![into, points, now, self.device_id],
        )?;
        tx.execute(
            "UPDATE subjects SET points = 0, deleted_at = ?2, updated_at = ?2, device_id = ?3 WHERE id = ?1",
            params![from, now, self.device_id],
        )?;
        tx.commit()?;
        self.subject(into, now)
    }

    /// Puts `ids` first, in the given order (sort 0..k-1), and every other live row of the same
    /// list after them in its current order (sort k..n-1). For sections the list is all live
    /// sections. For subjects it is the live subjects in `section_id` (none: in no section), and
    /// the given subjects all move into it; each list they came from is then renumbered
    /// 0..m-1 in its current order, so no gaps remain. An unknown, deleted or repeated id fails
    /// the whole call and changes nothing.
    pub fn reorder(
        &mut self,
        kind: Kind,
        ids: &[String],
        section_id: Option<&str>,
        now: i64,
    ) -> Result<()> {
        let mut seen = HashSet::new();
        if !ids.iter().all(|id| seen.insert(id.as_str())) {
            return fail("The list repeats an item.");
        }
        let tx = self.conn.transaction()?;
        match kind {
            Kind::Section => {
                for id in ids {
                    if !section_is_live(&tx, id)? {
                        return fail(GONE_SECTION);
                    }
                }
                let current: Vec<(String, i64)> = {
                    let mut st = tx.prepare(
                        "SELECT id, sort FROM sections WHERE deleted_at IS NULL ORDER BY sort, id",
                    )?;
                    st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                        .collect::<rusqlite::Result<_>>()?
                };
                let order = ids.iter().cloned().chain(
                    current
                        .iter()
                        .map(|(id, _)| id.clone())
                        .filter(|id| !seen.contains(id.as_str())),
                );
                for (i, id) in order.enumerate() {
                    let sort = i as i64;
                    if current.iter().any(|(c, s)| *c == id && *s == sort) {
                        continue;
                    }
                    tx.execute(
                        "UPDATE sections SET sort = ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1",
                        params![id, sort, now, self.device_id],
                    )?;
                }
            }
            Kind::Subject => {
                if let Some(s) = section_id
                    && !section_is_live(&tx, s)?
                {
                    return fail(GONE_SECTION);
                }
                let mut sources: Vec<Option<String>> = Vec::new();
                for id in ids {
                    let (_, from) = live_subject(&tx, id)?;
                    if from.as_deref() != section_id && !sources.contains(&from) {
                        sources.push(from);
                    }
                }
                let rest: Vec<String> = subjects_in(&tx, section_id)?
                    .into_iter()
                    .map(|(id, _)| id)
                    .filter(|id| !seen.contains(id.as_str()))
                    .collect();
                for (i, id) in ids.iter().chain(rest.iter()).enumerate() {
                    tx.execute(
                        "UPDATE subjects SET sort = ?2, section_id = ?3, updated_at = ?4, device_id = ?5
                         WHERE id = ?1 AND (sort IS NOT ?2 OR section_id IS NOT ?3)",
                        params![id, i as i64, section_id, now, self.device_id],
                    )?;
                }
                for source in &sources {
                    for (i, (id, sort)) in
                        subjects_in(&tx, source.as_deref())?.into_iter().enumerate()
                    {
                        if sort != i as i64 {
                            tx.execute(
                                "UPDATE subjects SET sort = ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1",
                                params![id, i as i64, now, self.device_id],
                            )?;
                        }
                    }
                }
            }
            Kind::Rule => p5::reorder_rules_tx(&tx, &self.device_id, ids, now)?,
        }
        tx.commit()?;
        Ok(())
    }

    // ---- sessions ----

    /// Starts a manual session. An open auto session is closed first, at its last STUDY sample
    /// (P5); a manual one refuses.
    pub fn start_session(&mut self, subject_id: &str, now: i64) -> Result<Session> {
        let sampled = self.tracking()?;
        let had_auto = match open_session_tx(&self.conn)? {
            Some(open) if open.source == Source::Manual => return fail(ALREADY_RUNNING),
            Some(_) => true,
            None => false,
        };
        let inbox_before = self.inbox_count()?;
        // A copy: self.live stays as it is on every early return (a gone or archived subject,
        // a database error), so a refused Start never forgets an open auto session.
        let mut live = self.live.clone();
        let tx = self.conn.transaction()?;
        let (archived, _) = live_subject(&tx, subject_id)?;
        if archived {
            return fail(ARCHIVED);
        }
        if had_auto && let Some(open) = open_session_tx(&tx)? {
            let memory = live.as_mut().filter(|l| l.id == open.id);
            p5::close_auto_tx(
                &tx,
                &self.device_id,
                &open,
                memory,
                engine::ended_by::MANUAL,
                now,
            )?;
        }
        let id = new_id();
        let inserted = tx.execute(
            "INSERT INTO sessions (id, subject_id, source, started_at, ended_at, status, updated_at, deleted_at, device_id)
             VALUES (?1, ?2, 'manual', ?3, NULL, 'open', ?3, NULL, ?4)",
            params![id, subject_id, now, self.device_id],
        );
        // Another process may open a session between the check above and this insert; the
        // index `one_open_session` refuses it, and that reads the same as the check.
        if let Err(rusqlite::Error::SqliteFailure(e, _)) = &inserted
            && e.code == rusqlite::ErrorCode::ConstraintViolation
        {
            return fail(ALREADY_RUNNING);
        }
        inserted?;
        tx.commit()?;
        let session = Session {
            id,
            subject_id: Some(subject_id.to_string()),
            source: Source::Manual,
            started_at: now,
            focused_s: 0,
            points: 0,
            idle_s: 0,
            distracted_s: 0,
            state: None,
        };
        self.credit = Some(Credit::fresh(&session));
        self.live = Some(LiveSession::new(&session.id, Source::Manual, now, sampled));
        // Allow 5 min was for the session it was pressed in.
        self.quiet.clear();
        self.inbox_changed(inbox_before)?;
        Ok(session)
    }

    /// Adds focused seconds to the open session, weighs the minutes now credited and credits the
    /// points now earned, to the session, its subject and the tree, and the counted seconds to
    /// the tick's day, in one transaction. `credit` is the open session's state in memory and
    /// `last_day` the date of the last tick.
    #[allow(clippy::too_many_arguments)]
    fn add_focus_tx(
        tx: &Transaction<'_>,
        device: &str,
        date_of: &dyn Fn(i64) -> NaiveDate,
        credit: Option<&Credit>,
        last_day: Option<NaiveDate>,
        secs: i64,
        run_bonus: &dyn Fn(i64) -> bool,
        now: i64,
    ) -> Result<Credited> {
        let Some(mut session) =
            open_session_tx(tx)?.filter(|s| s.source == Source::Manual && s.subject_id.is_some())
        else {
            return fail(NO_SESSION);
        };
        let mut credit = match credit {
            Some(c) if c.session_id == session.id => c.clone(),
            _ => Credit::fresh(&session),
        };
        let day = date_of(now);
        if last_day != Some(day) {
            apply_freezes(tx, day, now)?;
        }
        let prev = session.focused_s;
        session.focused_s += secs.max(0);
        let row = day_row(tx, day)?;
        let goal_s = match row {
            Some(r) => r.goal_s,
            None => goals_of(tx)?[streak::weekday(day)] * 60,
        };
        let share = credit.days.get(&day).copied().unwrap_or(DayShare {
            other_s: row.map_or(0, |r| r.focused_s),
            minutes: 0,
        });
        let weighed = growth::weigh_by(
            prev,
            session.focused_s,
            credit.milli,
            share,
            goal_s,
            run_bonus,
        );
        credit.milli = weighed.milli;
        if growth::counted(session.focused_s) {
            credit.days.insert(day, weighed.share);
        }
        let delta = growth::credit_delta(credit.milli, session.points);
        session.points += delta;
        tx.execute(
            "UPDATE sessions SET focused_s = ?2, points = ?3, updated_at = ?4, device_id = ?5 WHERE id = ?1",
            params![session.id, session.focused_s, session.points, now, device],
        )?;
        let (_, mut total) = Self::ensure_tree(tx, device, None, now)?;
        if delta > 0 {
            tx.execute(
                "UPDATE subjects SET points = points + ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1",
                params![session.subject_id, delta, now, device],
            )?;
            tx.execute(
                "UPDATE tree SET total_points = total_points + ?1, updated_at = ?2, device_id = ?3",
                params![delta, now, device],
            )?;
            total += delta;
        }
        let goal = if weighed.day_add_s > 0 {
            tx.execute(
                "INSERT INTO session_days (id, session_id, date, focused_s, updated_at, device_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(session_id, date) DO UPDATE SET
                   focused_s = focused_s + excluded.focused_s,
                   updated_at = excluded.updated_at, device_id = excluded.device_id",
                params![
                    new_id(),
                    session.id,
                    streak::date_key(day),
                    weighed.day_add_s,
                    now,
                    device
                ],
            )?;
            let goal = add_to_day(tx, day, row, goal_s, weighed.day_add_s, now, true)?;
            // The credit that takes the total to an animal's or a decoration's mark unlocks it
            // (spec 2.4, 2.5).
            unlock_by_hours(tx, device, now)?;
            goal
        } else {
            None
        };
        let tick = Tick {
            subject_id: session.subject_id.clone().unwrap_or_default(),
            points_delta: delta,
            total_points: total,
            focused_s: session.focused_s,
        };
        Ok(Credited {
            session,
            tick,
            goal,
            credit,
            day,
        })
    }

    /// A session as it stands, as a tick that credits nothing. How a session closed underneath
    /// the running clock is reported, so the window reads the garden again. None if no such row.
    pub fn session_tick(&self, id: &str) -> Result<Option<Tick>> {
        let total: i64 = self.conn.query_row(
            "SELECT COALESCE((SELECT total_points FROM tree ORDER BY id LIMIT 1), 0)",
            [],
            |r| r.get(0),
        )?;
        let tick = self
            .conn
            .query_row(
                "SELECT COALESCE(subject_id, ''), focused_s FROM sessions WHERE id = ?1",
                [id],
                |r| {
                    Ok(Tick {
                        subject_id: r.get(0)?,
                        points_delta: 0,
                        total_points: total,
                        focused_s: r.get(1)?,
                    })
                },
            )
            .optional()?;
        Ok(tick)
    }

    /// One tick of the open session: `secs` more focused seconds.
    pub fn add_focus(&mut self, secs: i64, now: i64) -> Result<Tick> {
        Ok(self.tick(secs, now)?.0)
    }

    /// One clock tick of the open manual session (the tracker off, P2): `secs` more focused
    /// seconds, extending its run. Returns the tick and the goal it reached, if any
    /// (`tilth://goal`).
    pub fn tick(&mut self, secs: i64, now: i64) -> Result<(Tick, Option<GoalReached>)> {
        if self.ensure_live(now)?.is_none() {
            return fail(NO_SESSION);
        }
        let done = self.credit_open(Feed::Clock(secs), now)?;
        Ok((done.tick, done.goal))
    }

    /// Credits the open manual session from `feed` in one transaction, as a tick. The memory
    /// must be the open session's (`ensure_live`).
    fn credit_open(&mut self, feed: Feed, now: i64) -> Result<Credited> {
        let Some(mut live) = self.live.clone() else {
            return fail(NO_SESSION);
        };
        let tx = self.conn.transaction()?;
        let done = credit_live_tx(
            &tx,
            &self.device_id,
            &*self.date_of,
            self.credit.as_ref(),
            self.last_tick_day,
            &mut live,
            feed,
            now,
        )?;
        tx.commit()?;
        self.live = Some(live);
        self.credit = Some(done.credit.clone());
        self.last_tick_day = Some(done.day);
        Ok(done)
    }

    /// The memory of the open session, picked up from its row if missing: a manual session as
    /// clock-driven (`LiveSession::resume`). An open auto session with no memory is closed where
    /// its row stands ('close'), as a launch would. Returns the open session's row, or None.
    fn ensure_live(&mut self, now: i64) -> Result<Option<Session>> {
        let Some(open) = open_session_tx(&self.conn)? else {
            self.live = None;
            return Ok(None);
        };
        if self.live.as_ref().is_some_and(|l| l.id == open.id) {
            return Ok(Some(open));
        }
        match open.source {
            Source::Manual => {
                self.live = Some(LiveSession::resume(&open));
                Ok(Some(open))
            }
            Source::Auto => {
                let before = self.inbox_count()?;
                let tx = self.conn.transaction()?;
                p5::close_auto_tx(
                    &tx,
                    &self.device_id,
                    &open,
                    None,
                    engine::ended_by::CLOSE,
                    now,
                )?;
                tx.commit()?;
                self.live = None;
                self.inbox_changed(before)?;
                Ok(None)
            }
        }
    }

    /// Closes a manual session, 'planted' from 10 minutes, else 'discarded', and ends its runs
    /// (`finish_runs_tx`). It ends at the latest of `started_at + (focused_s + idle_s +
    /// distracted_s)` (P2's `started_at + focused_s` with the tracker off) and its last run's
    /// end, or at `now` when samples drive it at Stop, so a session never ends before its own
    /// runs. A planted session plants its plant (P4), owing legendaries as of `now`'s local
    /// date, with its longest run's odds.
    #[allow(clippy::too_many_arguments)]
    fn close_tx(
        tx: &Transaction<'_>,
        device: &str,
        date_of: &dyn Fn(i64) -> NaiveDate,
        session: &Session,
        live: Option<&mut LiveSession>,
        ended_by: &'static str,
        now: i64,
    ) -> Result<(bool, Option<Planted>)> {
        let counted = growth::counted(session.focused_s);
        let sampled_until = live.as_ref().filter(|l| l.sampled).map(|_| now);
        let longest = finish_runs_tx(tx, session, live, ended_by)?;
        let last_run_end: Option<i64> = tx.query_row(
            "SELECT MAX(ended_at) FROM runs WHERE session_id = ?1",
            [&session.id],
            |r| r.get(0),
        )?;
        let ended_at = (session.started_at
            + (session.focused_s + session.idle_s + session.distracted_s) * 1000)
            .max(last_run_end.unwrap_or(i64::MIN))
            .max(sampled_until.unwrap_or(i64::MIN));
        tx.execute(
            "UPDATE sessions SET ended_at = ?2, status = ?3, longest_run_s = ?4, idle_s = ?5,
               distracted_s = ?6, updated_at = ?7, device_id = ?8
             WHERE id = ?1",
            params![
                session.id,
                ended_at,
                if counted { "planted" } else { "discarded" },
                longest,
                session.idle_s,
                session.distracted_s,
                now,
                device
            ],
        )?;
        if !counted {
            return Ok((false, None));
        }
        let sown = Sown {
            id: &session.id,
            longest_run_s: longest,
            ended_at,
        };
        let planted = plant_tx(tx, device, date_of, &sown, Some(date_of(now)), now)?;
        Ok((true, planted))
    }

    /// Stops the open session. A manual one: adds `secs` (the clock's time since the last tick;
    /// ignored for a sample-driven session, whose samples count), credits it, and closes it
    /// (`close_tx`). An open auto session closes as it would on its own, at its last STUDY
    /// sample (P5), crediting nothing. Also returns the goal that last tick reached, if any.
    pub fn stop_session(
        &mut self,
        secs: i64,
        now: i64,
    ) -> Result<(StopResult, Tick, Option<GoalReached>)> {
        let Some(open) = self.ensure_live(now)? else {
            return fail(NO_SESSION);
        };
        if open.source == Source::Auto {
            return self.stop_auto(&open, now);
        }
        let Some(mut live) = self.live.clone() else {
            return fail(NO_SESSION);
        };
        let feed = if live.sampled {
            Feed::Samples
        } else {
            Feed::Clock(secs)
        };
        let tx = self.conn.transaction()?;
        let done = credit_live_tx(
            &tx,
            &self.device_id,
            &*self.date_of,
            self.credit.as_ref(),
            self.last_tick_day,
            &mut live,
            feed,
            now,
        )?;
        let hidden = p5::hide_lock_tx(&tx, &mut live, "ignored", None)?;
        let (counted, planted) = Self::close_tx(
            &tx,
            &self.device_id,
            &*self.date_of,
            &done.session,
            Some(&mut live),
            engine::ended_by::STOP,
            now,
        )?;
        tx.commit()?;
        self.live = None;
        self.credit = None;
        self.last_tick_day = Some(done.day);
        if let Some(show) = hidden {
            self.push_lockin(false, &show, now)?;
        }
        Ok((
            StopResult {
                session: done.session,
                counted,
                planted,
            },
            done.tick,
            done.goal,
        ))
    }

    /// Closes every session left open by a quit or a crash, with the points it already had; a
    /// planted one plants its plant, silently. An auto session closes at its last STUDY sample,
    /// to the inbox from 10 focused minutes (P5). First does what P4 does on opening a garden
    /// (`catch_up_tx`), so plants from before P4 come before it. Returns how many were closed.
    pub fn close_open_sessions(&mut self, now: i64) -> Result<usize> {
        let tx = self.conn.transaction()?;
        catch_up_tx(&tx, &self.device_id, &*self.date_of, now)?;
        let mut closed = 0;
        while let Some(session) = open_session_tx(&tx)? {
            // An appearance left showing when the app quit ends with its session: 'ignored'.
            tx.execute(
                "UPDATE blocks SET response = 'ignored' WHERE session_id = ?1 AND response IS NULL",
                [&session.id],
            )?;
            match session.source {
                Source::Manual => {
                    Self::close_tx(
                        &tx,
                        &self.device_id,
                        &*self.date_of,
                        &session,
                        None,
                        engine::ended_by::RESTART,
                        now,
                    )?;
                }
                Source::Auto => {
                    p5::close_auto_tx(
                        &tx,
                        &self.device_id,
                        &session,
                        None,
                        engine::ended_by::RESTART,
                        now,
                    )?;
                }
            }
            closed += 1;
        }
        tx.commit()?;
        self.credit = None;
        self.live = None;
        Ok(closed)
    }

    // ---- settings ----

    pub fn settings(&self) -> Result<BTreeMap<String, String>> {
        let mut st = self.conn.prepare("SELECT key, value FROM settings")?;
        let rows = st
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<BTreeMap<String, String>>>()?;
        Ok(rows)
    }

    pub fn set_setting(&mut self, key: &str, value: &str, now: i64) -> Result<()> {
        let key = key.trim();
        if !setting_fits(key, value) {
            return fail("That setting is too long or empty.");
        }
        let lower = key.to_lowercase();
        if [DEVICE_KEY, p5::SEEDED_KEY, TITLES_KEY].contains(&lower.as_str())
            || desktop::is_own_setting(&lower)
        {
            return fail("That setting cannot be changed.");
        }
        let goal_day = streak::goal_weekday(key);
        let today = (self.date_of)(now);
        let value = clean_setting(key, value, today)?;
        let tx = self.conn.transaction()?;
        let (known, count): (i64, i64) = tx.query_row(
            "SELECT COUNT(*) FILTER (WHERE key = ?1), COUNT(*) FROM settings",
            [key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if known == 0 && count >= SETTINGS_MAX {
            return fail("Too many settings.");
        }
        // The days already past take a row with the goal they had, before it changes.
        if goal_day.is_some() {
            apply_freezes(&tx, today, now)?;
        }
        tx.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![key, value, now],
        )?;
        // Today's goal changed: today's row, if any, takes it. Past rows keep theirs.
        if let Some(weekday) = goal_day
            && weekday == streak::weekday(today)
            && let Some(row) = day_row(&tx, today)?
        {
            let goal_s = streak::parse_goal(&value).unwrap_or(0) * 60;
            tx.execute(
                "UPDATE daily SET goal_s = ?2, streak_day = ?3, updated_at = ?4 WHERE date = ?1",
                params![
                    streak::date_key(today),
                    goal_s,
                    streak::is_streak_day(row.focused_s, goal_s) as i64,
                    now
                ],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    // ---- trash ----

    pub fn list_trash(&self, now: i64) -> Result<Trash> {
        let sections = {
            let mut st = self.conn.prepare(
                "SELECT id, name, sort, deleted_at FROM sections WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, id",
            )?;
            st.query_map([], section_row)?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        let subjects = {
            let sql = format!(
                "SELECT {SUBJECT_COLUMNS} FROM subjects s WHERE s.deleted_at IS NOT NULL ORDER BY s.deleted_at DESC, s.id"
            );
            let mut st = self.conn.prepare(&sql)?;
            st.query_map([], subject_row)?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        let mut subjects = subjects;
        self.fill_weeks(&mut subjects, now)?;
        Ok(Trash {
            sections,
            subjects,
            rules: self.trashed_rules()?,
        })
    }

    /// Brings a row back from the trash, at the end of its list. A subject whose section is
    /// gone comes back in no section.
    pub fn restore(&mut self, kind: Kind, id: &str, now: i64) -> Result<()> {
        let tx = self.conn.transaction()?;
        match kind {
            Kind::Section => {
                let deleted: Option<Option<i64>> = tx
                    .query_row("SELECT deleted_at FROM sections WHERE id = ?1", [id], |r| {
                        r.get(0)
                    })
                    .optional()?;
                if !matches!(deleted, Some(Some(_))) {
                    return fail("That is not in the trash.");
                }
                let sort = next_section_sort(&tx)?;
                tx.execute(
                    "UPDATE sections SET deleted_at = NULL, sort = ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1",
                    params![id, sort, now, self.device_id],
                )?;
            }
            Kind::Subject => {
                let row: Option<(Option<i64>, Option<String>)> = tx
                    .query_row(
                        "SELECT deleted_at, section_id FROM subjects WHERE id = ?1",
                        [id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let Some((Some(_), section)) = row else {
                    return fail("That is not in the trash.");
                };
                let section = match section {
                    Some(s) if section_is_live(&tx, &s)? => Some(s),
                    _ => None,
                };
                let sort = next_subject_sort(&tx, section.as_deref())?;
                tx.execute(
                    "UPDATE subjects SET deleted_at = NULL, section_id = ?2, sort = ?3, updated_at = ?4, device_id = ?5
                     WHERE id = ?1",
                    params![id, section, sort, now, self.device_id],
                )?;
            }
            Kind::Rule => p5::restore_rule_tx(&tx, &self.device_id, id, now)?,
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_800_000_000_000;
    const MIN: i64 = 60;

    /// A garden in UTC, so days fall the same on every machine. T0 is Friday 2027-01-15, 08:00.
    fn db() -> Db {
        let mut db = Db::open_in_memory(T0).unwrap();
        db.set_date_of(|ms| streak::fixed_zone(ms, 0));
        db
    }

    fn total(db: &Db) -> i64 {
        db.conn()
            .query_row("SELECT total_points FROM tree", [], |r| r.get(0))
            .unwrap()
    }

    fn subject(db: &Db, id: &str) -> Subject {
        db.subjects(T0)
            .unwrap()
            .into_iter()
            .find(|s| s.id == id)
            .unwrap()
    }

    fn ids<T, F: Fn(&T) -> &str>(items: &[T], f: F) -> Vec<String> {
        items.iter().map(|i| f(i).to_string()).collect()
    }

    /// Runs a session of `minutes` on `subject`, ticking each minute, and stops it.
    fn study(db: &mut Db, subject: &str, minutes: i64, start: i64) -> StopResult {
        db.start_session(subject, start).unwrap();
        for m in 1..=minutes {
            db.add_focus(MIN, start + m * 60_000).unwrap();
        }
        db.stop_session(0, start + minutes * 60_000).unwrap().0
    }

    #[test]
    fn migrates_a_fresh_database() {
        let db = db();
        let v: i64 = db
            .conn()
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, MIGRATIONS.len() as i64);
        let tables: Vec<String> = db
            .conn()
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        for t in [
            "blocks",
            "daily",
            "events",
            "plants",
            "rules",
            "runs",
            "sections",
            "sessions",
            "session_days",
            "settings",
            "subjects",
            "tree",
            "unlocks",
        ] {
            assert!(tables.iter().any(|x| x == t), "missing table {t}");
        }
        let fk: i64 = db
            .conn()
            .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fk, 1);
    }

    #[test]
    fn migration_runs_again_without_harm() {
        let mut db = db();
        db.create_section("IB", T0).unwrap();
        migrate(&mut db.conn).unwrap();
        migrate(&mut db.conn).unwrap();
        assert_eq!(db.sections().unwrap().len(), 1);
    }

    #[test]
    fn a_garden_from_a_newer_tilth_is_refused_and_untouched() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        let newer = MIGRATIONS.len() as i64 + 1;
        conn.pragma_update(None, "user_version", newer).unwrap();
        let tables = |c: &Connection| -> i64 {
            c.query_row("SELECT COUNT(*) FROM sqlite_master", [], |r| r.get(0))
                .unwrap()
        };
        let before = tables(&conn);
        assert_eq!(migrate(&mut conn).unwrap_err().0, NEWER);
        assert_eq!(tables(&conn), before);
        let v: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, newer);

        // Opening the file says so plainly, and leaves the file as it was: no journal change,
        // no device id, not renamed.
        let dir = std::env::temp_dir().join(format!("tilth-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tilth.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "user_version", newer).unwrap();
        }
        let e = Db::open(&path, T0).err().unwrap();
        assert_eq!(e.0, format!("{OPEN_FAILED}: {NEWER}"));
        assert!(path.exists());
        let conn = Connection::open(&path).unwrap();
        let mode: String = conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        assert_eq!(mode, "delete");
        assert_eq!(tables(&conn), 0);
        drop(conn);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_file_that_is_not_a_garden_fails_plainly_and_is_kept() {
        let dir = std::env::temp_dir().join(format!("tilth-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tilth.db");
        let junk = vec![b'x'; 4096];
        std::fs::write(&path, &junk).unwrap();
        let e = Db::open(&path, T0).err().unwrap();
        assert!(e.0.starts_with("Could not open the garden: "), "{}", e.0);
        assert!(!e.0.contains("could not be saved or read"), "{}", e.0);
        assert_eq!(
            std::fs::read(&path).unwrap(),
            junk,
            "the file is left as it was"
        );
        let names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, vec![std::ffi::OsString::from("tilth.db")]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn migration_002_applies_over_a_001_garden_with_data() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(MIGRATIONS[0]).unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();
        conn.execute_batch(
            "INSERT INTO settings VALUES ('device_id', 'dev-1', 0);
             INSERT INTO subjects (id, name, color, sort, updated_at, device_id) VALUES ('s', 'Econ', '#A63A2B', 0, 0, 'old');
             INSERT INTO sessions (id, subject_id, source, started_at, focused_s, points, status, updated_at, device_id)
               VALUES ('a', 's', 'manual', 1000, 700, 11, 'open', 0, 'old'),
                      ('b', 's', 'manual', 2000, 700, 11, 'open', 0, 'old'),
                      ('c', 's', 'manual', 3000, 100, 0, 'open', 0, 'old'),
                      ('d', 's', 'manual', 500, 900, 15, 'planted', 0, 'old');",
        )
        .unwrap();
        let mut db = Db::init(conn, T0).unwrap();
        let v: i64 = db
            .conn()
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, MIGRATIONS.len() as i64);
        let rows: Vec<(String, String, Option<i64>, String)> = db
            .conn()
            .prepare("SELECT id, status, ended_at, device_id FROM sessions ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        let rows: Vec<(&str, &str, Option<i64>, &str)> = rows
            .iter()
            .map(|(a, b, c, d)| (a.as_str(), b.as_str(), *c, d.as_str()))
            .collect();
        assert_eq!(
            rows,
            vec![
                ("a", "open", None, "old"),
                ("b", "planted", Some(2000 + 700_000), "dev-1"),
                ("c", "discarded", Some(3000 + 100_000), "dev-1"),
                ("d", "planted", None, "old"),
            ]
        );
        // The launch closes the one left open, as before.
        assert_eq!(db.close_open_sessions(T0).unwrap(), 1);
        // The friendly check still answers first; the index backs it up.
        db.start_session("s", T0).unwrap();
        assert_eq!(db.start_session("s", T0).unwrap_err().0, ALREADY_RUNNING);
        let raw = db.conn().execute(
            "INSERT INTO sessions (id, subject_id, source, started_at, status, updated_at, device_id)
             VALUES ('e', 's', 'manual', 0, 'open', 0, 'x')",
            [],
        );
        assert!(raw.is_err(), "the database refuses a second open session");
        // Closed sessions are not limited.
        db.stop_session(0, T0).unwrap();
        db.start_session("s", T0).unwrap();
        db.stop_session(0, T0).unwrap();
    }

    #[test]
    fn reopening_a_file_keeps_data_and_device_id() {
        let dir = std::env::temp_dir().join(format!("tilth-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tilth.db");
        let (device, seed) = {
            let mut db = Db::open(&path, T0).unwrap();
            let mode: String = db
                .conn()
                .query_row("PRAGMA journal_mode", [], |r| r.get(0))
                .unwrap();
            assert_eq!(mode, "wal");
            db.create_subject("Econ", None, None, T0).unwrap();
            (
                db.device_id().to_string(),
                db.get_garden(None, T0).unwrap().seed,
            )
        };
        let mut db = Db::open(&path, T0 + 1).unwrap();
        assert_eq!(db.device_id(), device);
        let garden = db.get_garden(Some(5.0), T0 + 1).unwrap();
        assert_eq!(garden.seed, seed);
        assert_eq!(garden.subjects.len(), 1);
        assert_eq!(garden.settings.get(DEVICE_KEY), Some(&device));
        drop(db);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn no_column_holds_a_window_title_or_url() {
        let db = db();
        let tables: Vec<String> = db
            .conn()
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        let mut columns = 0;
        for table in tables {
            let mut st = db
                .conn()
                .prepare(&format!("PRAGMA table_info({table})"))
                .unwrap();
            let names: Vec<String> = st
                .query_map([], |r| r.get(1))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            for name in names {
                columns += 1;
                let n = name.to_lowercase();
                for banned in ["title", "url", "window", "uri", "href"] {
                    assert!(
                        !n.contains(banned),
                        "{table}.{name} looks like it could hold a {banned}"
                    );
                }
            }
        }
        assert!(columns > 50);
        // And in the schema text itself, comments aside: 'title' may only appear as a value.
        for sql in MIGRATIONS {
            for line in sql.lines().filter(|l| !l.trim_start().starts_with("--")) {
                let code = line.split("--").next().unwrap().to_lowercase();
                assert!(
                    !code.contains("url") && !code.contains("window"),
                    "schema line: {line}"
                );
                assert!(
                    !code.contains("title") || code.contains("'title'"),
                    "schema line: {line}"
                );
            }
        }
    }

    #[test]
    fn names_are_checked() {
        let mut db = db();
        assert!(db.create_section("", T0).is_err());
        assert!(db.create_section("   ", T0).is_err());
        assert!(db.create_subject(&"x".repeat(41), None, None, T0).is_err());
        let s = db
            .create_subject(&format!("  {}  ", "x".repeat(40)), None, None, T0)
            .unwrap();
        assert_eq!(s.name.chars().count(), 40);
        let cjk = db.create_subject("中文 B", None, None, T0).unwrap();
        assert_eq!(cjk.name, "中文 B");
        // 40 CJK characters fit; 41 do not, whatever their byte length.
        assert!(db.create_section(&"汉".repeat(40), T0).is_ok());
        assert!(db.create_section(&"汉".repeat(41), T0).is_err());
        assert!(db.create_section("العربية", T0).is_ok());
        let sec = db.create_section("IB", T0).unwrap();
        assert!(db.rename_section(&sec.id, "", T0).is_err());
        assert!(
            db.update_subject(
                &cjk.id,
                &SubjectPatch {
                    name: Some(" ".into()),
                    ..Default::default()
                },
                T0
            )
            .is_err()
        );
    }

    #[test]
    fn names_follow_the_shared_rules() {
        let blank = "A name is needed.";
        let control = "Names can't hold control characters.";
        let long = "Names need 1 to 40 characters.";
        assert_eq!(clean_name("").unwrap_err().0, blank);
        assert_eq!(clean_name("\u{200B}").unwrap_err().0, blank);
        assert_eq!(clean_name("\u{FEFF}").unwrap_err().0, blank);
        assert_eq!(
            clean_name(" \u{200B}\u{2060}\u{3164} ").unwrap_err().0,
            blank
        );
        assert_eq!(clean_name("a\u{0000}b").unwrap_err().0, control);
        assert_eq!(clean_name("a\nb").unwrap_err().0, control);
        assert_eq!(clean_name("a\u{009F}b").unwrap_err().0, control);
        // U+0085 is white space (trimmed) as well as a control character.
        assert_eq!(clean_name("\u{0085}Econ").unwrap(), "Econ");
        assert_eq!(clean_name("Econ\u{0085}").unwrap(), "Econ");
        assert_eq!(clean_name("\u{3000}Econ\t").unwrap(), "Econ");
        // A visible character among invisible ones is a name; the invisible ones stay.
        assert_eq!(clean_name("\u{200B}x").unwrap(), "\u{200B}x");
        assert_eq!(clean_name(&"汉".repeat(40)).unwrap().chars().count(), 40);
        assert_eq!(clean_name(&"汉".repeat(41)).unwrap_err().0, long);
        // Counted in scalar values: "e" and 39 combining accents is 40.
        let accents = |n| format!("e{}", "\u{0301}".repeat(n));
        assert!(clean_name(&accents(39)).is_ok());
        assert_eq!(clean_name(&accents(40)).unwrap_err().0, long);
        let mut db = db();
        assert_eq!(db.create_section("\u{200B}", T0).unwrap_err().0, blank);
        assert_eq!(
            db.create_subject("a\nb", None, None, T0).unwrap_err().0,
            control
        );
        assert_eq!(
            db.create_subject("\u{0085}Econ", None, None, T0)
                .unwrap()
                .name,
            "Econ"
        );
    }

    #[test]
    fn colours_are_checked_or_picked() {
        let mut db = db();
        let a = db.create_subject("A", None, Some("#1f6b52"), T0).unwrap();
        assert_eq!(a.color, "#1f6b52");
        // The least used pigment, earliest first; "#1f6b52" is PIGMENTS[2] in any letter case.
        let b = db.create_subject("B", None, None, T0).unwrap();
        assert_eq!(b.color, PIGMENTS[0]);
        assert_eq!(
            db.create_subject("C", None, None, T0).unwrap().color,
            PIGMENTS[1]
        );
        assert_eq!(
            db.create_subject("D", None, None, T0).unwrap().color,
            PIGMENTS[3]
        );
        assert!(db.create_subject("C", None, Some("red"), T0).is_err());
        assert!(db.create_subject("C", None, Some("#12345g"), T0).is_err());
        let a = db
            .update_subject(
                &a.id,
                &SubjectPatch {
                    color: Some("#000000".into()),
                    ..Default::default()
                },
                T0,
            )
            .unwrap();
        assert_eq!(a.color, "#000000");
        // Surrounding white space is trimmed, as in the dev store's `cleanColor`.
        let e = db
            .create_subject("E", None, Some(" #A63A2B\t"), T0)
            .unwrap();
        assert_eq!(e.color, "#A63A2B");
        assert_eq!(
            db.create_subject("F", None, Some("red"), T0).unwrap_err().0,
            "Colours look like #A63A2B."
        );
    }

    #[test]
    fn a_freed_colour_is_picked_again() {
        let mut db = db();
        let a = db.create_subject("A", None, None, T0).unwrap();
        let b = db.create_subject("B", None, None, T0).unwrap();
        let c = db.create_subject("C", None, None, T0).unwrap();
        assert_eq!(
            [a.color.as_str(), b.color.as_str(), c.color.as_str()],
            [PIGMENTS[0], PIGMENTS[1], PIGMENTS[2]]
        );
        db.delete_subject(&b.id, T0).unwrap();
        assert_eq!(
            db.create_subject("D", None, None, T0).unwrap().color,
            PIGMENTS[1]
        );
        // An archived subject still holds its colour.
        db.archive_subject(&c.id, true, T0).unwrap();
        assert_eq!(
            db.create_subject("E", None, None, T0).unwrap().color,
            PIGMENTS[3]
        );
    }

    #[test]
    fn colours_wrap_to_the_least_used() {
        let mut db = db();
        let mut made = Vec::new();
        for (i, pigment) in PIGMENTS.iter().enumerate() {
            let s = db.create_subject(&format!("S{i}"), None, None, T0).unwrap();
            assert_eq!(s.color, *pigment);
            made.push(s);
        }
        // All used once: the ninth wraps to the first.
        assert_eq!(
            db.create_subject("S8", None, None, T0).unwrap().color,
            PIGMENTS[0]
        );
        db.delete_subject(&made[5].id, T0).unwrap();
        assert_eq!(
            db.create_subject("S9", None, None, T0).unwrap().color,
            PIGMENTS[5]
        );
        assert_eq!(
            db.create_subject("S10", None, None, T0).unwrap().color,
            PIGMENTS[1]
        );
    }

    #[test]
    fn crud_sections_and_subjects() {
        let mut db = db();
        let ib = db.create_section("IB", T0).unwrap();
        let sat = db.create_section("SAT", T0).unwrap();
        assert_eq!((ib.sort, sat.sort), (0, 1));
        db.rename_section(&ib.id, "IB Diploma", T0).unwrap();
        assert_eq!(db.sections().unwrap()[0].name, "IB Diploma");
        let econ = db.create_subject("Econ", Some(&ib.id), None, T0).unwrap();
        let math = db
            .create_subject("Math AA", Some(&ib.id), None, T0)
            .unwrap();
        let loose = db.create_subject("Piano", None, None, T0).unwrap();
        assert_eq!(econ.section_id.as_deref(), Some(ib.id.as_str()));
        assert_eq!((econ.sort, math.sort, loose.sort), (0, 1, 0));
        assert!(db.create_subject("X", Some("nope"), None, T0).is_err());
        // Tree order: sections in order, subjects in order, loose subjects last.
        let order = ids(&db.subjects(T0).unwrap(), |s| &s.id);
        assert_eq!(
            order,
            vec![econ.id.clone(), math.id.clone(), loose.id.clone()]
        );
        let moved = db
            .update_subject(
                &loose.id,
                &SubjectPatch {
                    section_id: Some(Some(sat.id.clone())),
                    ..Default::default()
                },
                T0,
            )
            .unwrap();
        assert_eq!(moved.section_id.as_deref(), Some(sat.id.as_str()));
        let renamed = db
            .update_subject(
                &econ.id,
                &SubjectPatch {
                    name: Some("Economics".into()),
                    ..Default::default()
                },
                T0,
            )
            .unwrap();
        assert_eq!(renamed.name, "Economics");
        // A missing sectionId leaves it; null moves it out.
        let patch: SubjectPatch = serde_json::from_str(r#"{"name":"Econ HL"}"#).unwrap();
        assert_eq!(
            db.update_subject(&econ.id, &patch, T0)
                .unwrap()
                .section_id
                .as_deref(),
            Some(ib.id.as_str())
        );
        let patch: SubjectPatch = serde_json::from_str(r#"{"sectionId":null}"#).unwrap();
        assert_eq!(
            db.update_subject(&econ.id, &patch, T0).unwrap().section_id,
            None
        );
        assert!(
            db.update_subject("nope", &SubjectPatch::default(), T0)
                .is_err()
        );
    }

    #[test]
    fn soft_delete_and_restore() {
        let mut db = db();
        let ib = db.create_section("IB", T0).unwrap();
        let econ = db.create_subject("Econ", Some(&ib.id), None, T0).unwrap();
        db.delete_subject(&econ.id, T0 + 1).unwrap();
        assert!(db.subjects(T0).unwrap().is_empty());
        // Still in the table: never hard-deleted.
        let rows: i64 = db
            .conn()
            .query_row("SELECT COUNT(*) FROM subjects", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 1);
        let trash = db.list_trash(T0).unwrap();
        assert_eq!(trash.subjects.len(), 1);
        assert_eq!(trash.subjects[0].deleted_at, Some(T0 + 1));
        assert!(db.delete_subject(&econ.id, T0).is_err());
        db.restore(Kind::Subject, &econ.id, T0 + 2).unwrap();
        assert_eq!(
            subject(&db, &econ.id).section_id.as_deref(),
            Some(ib.id.as_str())
        );
        assert!(db.restore(Kind::Subject, &econ.id, T0).is_err());

        db.delete_section(&ib.id, T0 + 3).unwrap();
        assert!(db.sections().unwrap().is_empty());
        assert_eq!(
            db.list_trash(T0).unwrap().sections[0].deleted_at,
            Some(T0 + 3)
        );
        db.restore(Kind::parse("sections").unwrap(), &ib.id, T0 + 4)
            .unwrap();
        assert_eq!(db.sections().unwrap().len(), 1);
        // Its subject moved out when it was deleted and stays out.
        assert_eq!(subject(&db, &econ.id).section_id, None);

        // A subject whose section is gone comes back in no section.
        let sat = db.create_section("SAT", T0).unwrap();
        let verbal = db
            .create_subject("Verbal", Some(&sat.id), None, T0)
            .unwrap();
        db.delete_subject(&verbal.id, T0).unwrap();
        db.delete_section(&sat.id, T0).unwrap();
        db.restore(Kind::Subject, &verbal.id, T0).unwrap();
        assert_eq!(subject(&db, &verbal.id).section_id, None);
        assert!(Kind::parse("plants").is_err());
    }

    #[test]
    fn delete_section_keeps_its_subjects_in_order() {
        let mut db = db();
        let ib = db.create_section("IB", T0).unwrap();
        let loose = db.create_subject("Piano", None, None, T0).unwrap();
        let a = db.create_subject("A", Some(&ib.id), None, T0).unwrap();
        let b = db.create_subject("B", Some(&ib.id), None, T0).unwrap();
        let c = db.create_subject("C", Some(&ib.id), None, T0).unwrap();
        db.reorder(
            Kind::Subject,
            &[c.id.clone(), a.id.clone(), b.id.clone()],
            Some(&ib.id),
            T0,
        )
        .unwrap();
        db.delete_section(&ib.id, T0).unwrap();
        let subjects = db.subjects(T0).unwrap();
        assert_eq!(ids(&subjects, |s| &s.id), vec![loose.id, c.id, a.id, b.id]);
        assert!(subjects.iter().all(|s| s.section_id.is_none()));
        assert_eq!(
            subjects.iter().map(|s| s.sort).collect::<Vec<_>>(),
            vec![0, 1, 2, 3]
        );
        assert!(db.delete_section(&ib.id, T0).is_err());
    }

    #[test]
    fn reorder_sections_and_subjects() {
        let mut db = db();
        let a = db.create_section("A", T0).unwrap();
        let b = db.create_section("B", T0).unwrap();
        let c = db.create_section("C", T0).unwrap();
        db.reorder(
            Kind::Section,
            &[c.id.clone(), a.id.clone(), b.id.clone()],
            None,
            T0,
        )
        .unwrap();
        assert_eq!(
            ids(&db.sections().unwrap(), |s| &s.id),
            vec![c.id.clone(), a.id.clone(), b.id.clone()]
        );
        assert!(
            db.reorder(Kind::Section, &[a.id.clone(), a.id.clone()], None, T0)
                .is_err()
        );
        assert!(
            db.reorder(Kind::Section, &["nope".to_string()], None, T0)
                .is_err()
        );

        let x = db.create_subject("X", Some(&a.id), None, T0).unwrap();
        let y = db.create_subject("Y", Some(&a.id), None, T0).unwrap();
        let z = db.create_subject("Z", Some(&b.id), None, T0).unwrap();
        // Drag X from A into B, ahead of Z.
        db.reorder(
            Kind::Subject,
            &[x.id.clone(), z.id.clone()],
            Some(&b.id),
            T0,
        )
        .unwrap();
        let xs = subject(&db, &x.id);
        assert_eq!(
            (xs.section_id.as_deref(), xs.sort),
            (Some(b.id.as_str()), 0)
        );
        assert_eq!(subject(&db, &z.id).sort, 1);
        db.reorder(Kind::Subject, std::slice::from_ref(&y.id), Some(&a.id), T0)
            .unwrap();
        // Sections C, A, B: so Y (in A) leads, then X and Z (in B).
        assert_eq!(
            ids(&db.subjects(T0).unwrap(), |s| &s.id),
            vec![y.id.clone(), x.id.clone(), z.id.clone()]
        );
        // No section given: they move out of every section.
        db.reorder(Kind::Subject, std::slice::from_ref(&z.id), None, T0)
            .unwrap();
        assert_eq!(subject(&db, &z.id).section_id, None);
        assert!(
            db.reorder(Kind::Subject, std::slice::from_ref(&z.id), Some("nope"), T0)
                .is_err()
        );
        // A failed reorder changes nothing.
        assert!(
            db.reorder(
                Kind::Subject,
                &[x.id.clone(), "nope".to_string()],
                Some(&a.id),
                T0
            )
            .is_err()
        );
        assert_eq!(
            subject(&db, &x.id).section_id.as_deref(),
            Some(b.id.as_str())
        );
    }

    fn sorts(db: &Db, section: Option<&str>) -> Vec<(String, i64)> {
        subjects_in(db.conn(), section).unwrap()
    }

    #[test]
    fn reorder_a_partial_list_keeps_the_rest_in_order() {
        let mut db = db();
        let s = db.create_section("S", T0).unwrap();
        let t = db.create_section("T", T0).unwrap();
        let a = db.create_subject("A", Some(&s.id), None, T0).unwrap();
        let b = db.create_subject("B", Some(&s.id), None, T0).unwrap();
        let c = db.create_subject("C", Some(&t.id), None, T0).unwrap();
        let d = db.create_subject("D", Some(&t.id), None, T0).unwrap();
        let loose = db.create_subject("L", None, None, T0).unwrap();
        // Drag C alone into S, to the top: C0, A1, B2; T closes up to D0.
        db.reorder(Kind::Subject, std::slice::from_ref(&c.id), Some(&s.id), T0)
            .unwrap();
        assert_eq!(
            sorts(&db, Some(&s.id)),
            vec![(c.id.clone(), 0), (a.id.clone(), 1), (b.id.clone(), 2)]
        );
        assert_eq!(sorts(&db, Some(&t.id)), vec![(d.id.clone(), 0)]);
        // From two lists at once, into no section: both sources close up.
        db.reorder(Kind::Subject, &[a.id.clone(), d.id.clone()], None, T0)
            .unwrap();
        assert_eq!(
            sorts(&db, None),
            vec![(a.id.clone(), 0), (d.id.clone(), 1), (loose.id.clone(), 2)]
        );
        assert_eq!(
            sorts(&db, Some(&s.id)),
            vec![(c.id.clone(), 0), (b.id.clone(), 1)]
        );
        assert!(sorts(&db, Some(&t.id)).is_empty());
        // Within one list: B to the top.
        db.reorder(Kind::Subject, std::slice::from_ref(&b.id), Some(&s.id), T0)
            .unwrap();
        assert_eq!(
            sorts(&db, Some(&s.id)),
            vec![(b.id.clone(), 0), (c.id.clone(), 1)]
        );
        // A deleted subject is never renumbered or moved, and naming it fails the call.
        db.delete_subject(&c.id, T0).unwrap();
        let before = sorts(&db, None);
        assert_eq!(
            db.reorder(Kind::Subject, &[loose.id.clone(), c.id.clone()], None, T0)
                .unwrap_err()
                .0,
            GONE_SUBJECT
        );
        assert!(
            db.reorder(
                Kind::Subject,
                &[loose.id.clone(), loose.id.clone()],
                None,
                T0
            )
            .is_err()
        );
        assert_eq!(sorts(&db, None), before);
        assert_eq!(subject_section(&db, &c.id), Some(s.id.clone()));
    }

    fn subject_section(db: &Db, id: &str) -> Option<String> {
        db.conn()
            .query_row("SELECT section_id FROM subjects WHERE id = ?1", [id], |r| {
                r.get(0)
            })
            .unwrap()
    }

    #[test]
    fn reorder_a_partial_list_of_sections() {
        let mut db = db();
        let a = db.create_section("A", T0).unwrap();
        let b = db.create_section("B", T0).unwrap();
        let c = db.create_section("C", T0).unwrap();
        let d = db.create_section("D", T0).unwrap();
        db.reorder(Kind::Section, std::slice::from_ref(&c.id), None, T0)
            .unwrap();
        let got: Vec<(String, i64)> = db
            .sections()
            .unwrap()
            .into_iter()
            .map(|s| (s.id, s.sort))
            .collect();
        assert_eq!(
            got,
            vec![
                (c.id.clone(), 0),
                (a.id.clone(), 1),
                (b.id.clone(), 2),
                (d.id.clone(), 3)
            ]
        );
        // A deleted section leaves a gap that the next reorder closes, and cannot be named.
        db.delete_section(&a.id, T0).unwrap();
        db.reorder(Kind::Section, &[d.id.clone(), b.id.clone()], None, T0)
            .unwrap();
        let got: Vec<(String, i64)> = db
            .sections()
            .unwrap()
            .into_iter()
            .map(|s| (s.id, s.sort))
            .collect();
        assert_eq!(
            got,
            vec![(d.id.clone(), 0), (b.id.clone(), 1), (c.id.clone(), 2)]
        );
        assert_eq!(
            db.reorder(Kind::Section, &[c.id.clone(), a.id.clone()], None, T0)
                .unwrap_err()
                .0,
            GONE_SECTION
        );
        assert_eq!(db.sections().unwrap()[0].id, d.id);
    }

    #[test]
    fn the_ten_minute_rule() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        db.get_garden(None, T0).unwrap();
        db.start_session(&econ.id, T0).unwrap();
        for m in 1..=9 {
            let tick = db.add_focus(MIN, T0 + m * 60_000).unwrap();
            assert_eq!(tick.points_delta, 0, "minute {m}");
            assert_eq!(tick.focused_s, m * MIN);
        }
        assert_eq!(total(&db), 0);
        let tick = db.add_focus(MIN, T0 + 600_000).unwrap();
        assert_eq!(
            (tick.points_delta, tick.total_points, tick.focused_s),
            (10, 10, 600)
        );
        assert_eq!(tick.subject_id, econ.id);
        let tick = db.add_focus(MIN, T0 + 660_000).unwrap();
        assert_eq!((tick.points_delta, tick.total_points), (1, 11));
        // A short tick earns nothing until the minute is whole.
        let tick = db.add_focus(30, T0 + 690_000).unwrap();
        assert_eq!(tick.points_delta, 0);
        let tick = db.add_focus(30, T0 + 720_000).unwrap();
        assert_eq!(tick.points_delta, 1);
        assert_eq!(subject(&db, &econ.id).points, 12);
        let (stop, _, _) = db.stop_session(0, T0 + 720_000).unwrap();
        assert!(stop.counted);
        assert_eq!(stop.session.points, 12);
    }

    #[test]
    fn a_short_session_is_discarded_and_counts_nothing() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        let stop = study(&mut db, &econ.id, 9, T0);
        assert!(!stop.counted);
        assert_eq!(stop.session.focused_s, 9 * MIN);
        let (status, ended): (String, i64) = db
            .conn()
            .query_row(
                "SELECT status, ended_at FROM sessions WHERE id = ?1",
                [&stop.session.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((status.as_str(), ended), ("discarded", T0 + 9 * 60_000));
        assert_eq!(subject(&db, &econ.id).points, 0);
        let stop = study(&mut db, &econ.id, 10, T0 + DAY_MS);
        assert!(stop.counted);
        assert_eq!(subject(&db, &econ.id).points, 10);
    }

    #[test]
    fn stop_adds_the_time_since_the_last_tick() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        db.start_session(&econ.id, T0).unwrap();
        db.add_focus(9 * MIN, T0 + 540_000).unwrap();
        let (stop, tick, _) = db.stop_session(75, T0 + 615_000).unwrap();
        assert_eq!(stop.session.focused_s, 615);
        assert!(stop.counted);
        assert_eq!((tick.points_delta, tick.total_points), (10, 10));
        assert!(db.open_session().unwrap().is_none());
        assert!(db.stop_session(0, T0).is_err());
        assert!(db.add_focus(60, T0).is_err());
    }

    #[test]
    fn one_open_session_at_a_time() {
        let mut db = db();
        let a = db.create_subject("A", None, None, T0).unwrap();
        let b = db.create_subject("B", None, None, T0).unwrap();
        let s = db.start_session(&a.id, T0).unwrap();
        assert!(db.start_session(&b.id, T0).is_err());
        assert!(db.start_session(&a.id, T0).is_err());
        assert_eq!(db.open_session().unwrap().map(|o| o.id), Some(s.id));
        db.stop_session(0, T0).unwrap();
        assert!(db.start_session(&b.id, T0).is_ok());
    }

    #[test]
    fn archived_or_deleted_subjects_cannot_start() {
        let mut db = db();
        let a = db.create_subject("A", None, None, T0).unwrap();
        db.archive_subject(&a.id, true, T0).unwrap();
        assert!(
            subject(&db, &a.id).archived,
            "an archived subject keeps its branch"
        );
        assert_eq!(
            db.start_session(&a.id, T0).unwrap_err().0,
            "That subject is archived."
        );
        db.archive_subject(&a.id, false, T0).unwrap();
        assert!(db.start_session(&a.id, T0).is_ok());
        // The running subject cannot be archived, deleted or merged away.
        let b = db.create_subject("B", None, None, T0).unwrap();
        assert!(db.archive_subject(&a.id, true, T0).is_err());
        assert!(db.delete_subject(&a.id, T0).is_err());
        assert!(db.merge_subjects(&a.id, &b.id, T0).is_err());
        db.stop_session(0, T0).unwrap();
        db.delete_subject(&b.id, T0).unwrap();
        assert!(db.start_session(&b.id, T0).is_err());
        assert!(db.start_session("nope", T0).is_err());
    }

    #[test]
    fn total_points_never_drop() {
        let mut db = db();
        let a = db.create_subject("A", None, None, T0).unwrap();
        let b = db.create_subject("B", None, None, T0).unwrap();
        // 30 minutes: 25 plain and 5 with the run bonus, 31.25 points, so 31.
        study(&mut db, &a.id, 30, T0);
        study(&mut db, &b.id, 20, T0 + DAY_MS);
        assert_eq!(total(&db), 51);
        db.archive_subject(&a.id, true, T0).unwrap();
        assert_eq!(total(&db), 51);
        db.delete_subject(&a.id, T0).unwrap();
        assert_eq!(total(&db), 51);
        assert_eq!(
            db.list_trash(T0).unwrap().subjects[0].points,
            31,
            "the deleted row keeps its points"
        );
        db.delete_subject(&b.id, T0).unwrap();
        assert_eq!(db.get_garden(None, T0).unwrap().total_points, 51);
        db.restore(Kind::Subject, &a.id, T0).unwrap();
        assert_eq!(total(&db), 51);
    }

    #[test]
    fn merge_moves_sessions_and_points() {
        let mut db = db();
        let from = db.create_subject("Mandarin", None, None, T0).unwrap();
        let into = db.create_subject("Chinese B", None, None, T0).unwrap();
        study(&mut db, &from.id, 15, T0);
        study(&mut db, &into.id, 20, T0 + DAY_MS);
        let merged = db
            .merge_subjects(&from.id, &into.id, T0 + 2 * DAY_MS)
            .unwrap();
        assert_eq!(merged.points, 35);
        assert_eq!(total(&db), 35);
        let moved: i64 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM sessions WHERE subject_id = ?1",
                [&into.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(moved, 2);
        assert!(db.subjects(T0).unwrap().iter().all(|s| s.id != from.id));
        let trashed = &db.list_trash(T0).unwrap().subjects[0];
        assert_eq!((trashed.id.as_str(), trashed.points), (from.id.as_str(), 0));
        assert!(db.merge_subjects(&into.id, &into.id, T0).is_err());
        assert!(db.merge_subjects(&from.id, &into.id, T0).is_err());
    }

    /// The running subject cannot be merged away, but another subject can merge into it; the
    /// session keeps running. The dev store follows the same rule and the same messages.
    #[test]
    fn merge_and_the_running_session() {
        let mut db = db();
        let a = db.create_subject("A", None, None, T0).unwrap();
        let b = db.create_subject("B", None, None, T0).unwrap();
        study(&mut db, &a.id, 12, T0);
        let open = db.start_session(&b.id, T0 + DAY_MS).unwrap();
        db.add_focus(MIN, T0 + DAY_MS + 60_000).unwrap();
        assert_eq!(
            db.merge_subjects(&b.id, &a.id, T0 + DAY_MS).unwrap_err().0,
            BUSY
        );
        let merged = db
            .merge_subjects(&a.id, &b.id, T0 + DAY_MS + 60_000)
            .unwrap();
        assert_eq!(merged.points, 12);
        assert_eq!(db.open_session().unwrap().unwrap().id, open.id);
        // The open session keeps ticking for B and is credited at 10 minutes.
        for m in 2..=10 {
            db.add_focus(MIN, T0 + DAY_MS + m * 60_000).unwrap();
        }
        assert_eq!(subject(&db, &b.id).points, 22);
        assert_eq!(total(&db), 22);
        assert_eq!(
            db.merge_subjects(&b.id, &b.id, T0).unwrap_err().0,
            "A subject cannot merge into itself."
        );
        assert_eq!(
            db.merge_subjects(&a.id, &b.id, T0).unwrap_err().0,
            GONE_SUBJECT
        );
    }

    #[test]
    fn restart_closes_an_open_session_with_its_points() {
        let dir = std::env::temp_dir().join(format!("tilth-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tilth.db");
        let (session, econ) = {
            let mut db = Db::open(&path, T0).unwrap();
            let econ = db.create_subject("Econ", None, None, T0).unwrap();
            db.get_garden(None, T0).unwrap();
            let s = db.start_session(&econ.id, T0).unwrap();
            for m in 1..=12 {
                db.add_focus(MIN, T0 + m * 60_000).unwrap();
            }
            // The app quits (or crashes) here without stopping.
            (s, econ)
        };
        let mut db = Db::open(&path, T0 + 3_600_000).unwrap();
        assert_eq!(db.close_open_sessions(T0 + 3_600_000).unwrap(), 1);
        assert!(db.open_session().unwrap().is_none());
        let (status, ended, points): (String, i64, i64) = db
            .conn()
            .query_row(
                "SELECT status, ended_at, points FROM sessions WHERE id = ?1",
                [&session.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            (status.as_str(), ended, points),
            ("planted", T0 + 12 * 60_000, 12)
        );
        let garden = db.get_garden(None, T0 + 3_600_000).unwrap();
        assert_eq!(garden.total_points, 12);
        assert_eq!(garden.subjects[0].points, 12);
        assert_eq!(garden.subjects[0].id, econ.id);
        assert_eq!(db.close_open_sessions(T0).unwrap(), 0);

        // An unfinished short one is discarded, and a new session can start.
        db.start_session(&econ.id, T0 + 4_000_000).unwrap();
        db.add_focus(5 * MIN, T0 + 4_300_000).unwrap();
        db.close_open_sessions(T0 + 5_000_000).unwrap();
        let discarded: i64 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM sessions WHERE status = 'discarded'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(discarded, 1);
        assert!(db.start_session(&econ.id, T0 + 5_000_000).is_ok());
        drop(db);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_tree_seed_is_kept() {
        let mut db = db();
        let g = db.get_garden(Some(123_456.0), T0).unwrap();
        assert_eq!((g.seed, g.total_points), (123_456, 0));
        assert_eq!(db.get_garden(Some(7.0), T0).unwrap().seed, 123_456);
        assert_eq!(db.get_garden(None, T0).unwrap().seed, 123_456);
        // Bad legacy seeds are ignored for a random u32.
        for bad in [-1.0, 1.5, f64::NAN, 5e9] {
            let mut db = Db::open_in_memory(T0).unwrap();
            let seed = db.get_garden(Some(bad), T0).unwrap().seed;
            assert!((0..=u32::MAX as i64).contains(&seed));
        }
        let mut db = Db::open_in_memory(T0).unwrap();
        assert_eq!(
            db.get_garden(Some(u32::MAX as f64), T0).unwrap().seed,
            u32::MAX as i64
        );
    }

    #[test]
    fn garden_lists_recent_minutes_and_the_open_session() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        let math = db.create_subject("Math", None, None, T0).unwrap();
        let now = T0 + 10 * DAY_MS;
        study(&mut db, &econ.id, 40, T0); // 10 days ago: outside the week
        study(&mut db, &econ.id, 25, now - DAY_MS);
        study(&mut db, &econ.id, 5, now - DAY_MS + 3_600_000); // discarded: not counted
        db.start_session(&math.id, now - 15 * 60_000).unwrap();
        db.add_focus(15 * MIN, now).unwrap();
        let g = db.get_garden(None, now).unwrap();
        let e = g.subjects.iter().find(|s| s.id == econ.id).unwrap();
        // 40 minutes earn 43 points (25 + 15 x 1.25 = 43.75), 25 minutes earn 25.
        assert_eq!((e.minutes_7d, e.points), (25, 68));
        assert_eq!(e.week, [0, 25, 0, 0, 0, 0, 0]);
        assert_eq!(e.last_studied_at, Some(now - DAY_MS + 25 * 60_000));
        let m = g.subjects.iter().find(|s| s.id == math.id).unwrap();
        assert_eq!((m.minutes_7d, m.last_studied_at), (15, Some(now)));
        assert_eq!(m.week, [15, 0, 0, 0, 0, 0, 0]);
        let open = g.open_session.unwrap();
        assert_eq!(
            (open.subject_id.as_deref(), open.focused_s, open.points),
            (Some(math.id.as_str()), 900, 15)
        );
        assert_eq!(g.total_points, 83);
        // A session that straddles the week's first midnight counts only its part inside: the
        // week of Friday 2027-01-22 starts at Saturday 2027-01-16, 00:00 UTC.
        let mut db2 = Db::open_in_memory(T0).unwrap();
        db2.set_date_of(|ms| streak::fixed_zone(ms, 0));
        let s = db2.create_subject("S", None, None, T0).unwrap();
        let saturday = T0 + 16 * 3_600_000;
        study(&mut db2, &s.id, 60, saturday - 20 * 60_000);
        let friday = T0 + 7 * DAY_MS;
        let s = db2.subjects(friday).unwrap().remove(0);
        // Minute 10 (23:50) puts 600 s on Friday, minutes 11 to 19 Friday too; minute 20 ticks at
        // midnight, so 41 minutes lie on Saturday.
        assert_eq!((s.minutes_7d, s.week), (41, [0, 0, 0, 0, 0, 0, 41]));
        // A day later it has left the week.
        assert_eq!(db2.subjects(friday + DAY_MS).unwrap()[0].minutes_7d, 0);
    }

    #[test]
    fn an_open_session_counts_toward_the_week_from_ten_minutes() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        db.start_session(&econ.id, T0).unwrap();
        db.add_focus(300, T0 + 300_000).unwrap();
        let s = subject(&db, &econ.id);
        assert_eq!((s.minutes_7d, s.last_studied_at), (0, None));
        db.add_focus(360, T0 + 660_000).unwrap();
        let s = db.subjects(T0 + 660_000).unwrap().remove(0);
        assert_eq!((s.minutes_7d, s.last_studied_at), (11, Some(T0 + 660_000)));
        // A short open session beside planted ones adds nothing either.
        db.stop_session(0, T0 + 660_000).unwrap();
        db.start_session(&econ.id, T0 + DAY_MS).unwrap();
        db.add_focus(300, T0 + DAY_MS + 300_000).unwrap();
        let s = db.subjects(T0 + DAY_MS + 300_000).unwrap().remove(0);
        assert_eq!((s.minutes_7d, s.last_studied_at), (11, Some(T0 + 660_000)));
    }

    fn day(db: &Db, date: &str) -> Option<Day> {
        day_row(db.conn(), streak::parse_date(date).unwrap()).unwrap()
    }

    /// Ticks the open session once a minute from minute `from` to `to` (1-based) of a session
    /// started at `start`, and returns each tick's goal, by minute.
    fn tick_minutes(
        db: &mut Db,
        start: i64,
        from: i64,
        to: i64,
    ) -> Vec<(i64, Option<GoalReached>)> {
        (from..=to)
            .map(|m| (m, db.tick(MIN, start + m * 60_000).unwrap().1))
            .collect()
    }

    fn goals_at(ticks: &[(i64, Option<GoalReached>)]) -> Vec<i64> {
        ticks
            .iter()
            .filter(|(_, g)| g.is_some())
            .map(|(m, _)| *m)
            .collect()
    }

    #[test]
    fn a_day_counts_only_counted_sessions() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        // A stop under 10 minutes adds nothing to the day.
        study(&mut db, &econ.id, 9, T0);
        assert_eq!(day(&db, "2027-01-15"), None);
        let today = db.today(T0 + 600_000).unwrap();
        assert_eq!(
            today,
            Today {
                date: "2027-01-15".into(),
                focused_s: 0,
                goal_s: 7200,
                streak_day: false
            }
        );
        // An open session adds nothing before its 10th minute, then all 600 s at once, then
        // each tick's seconds.
        let start = T0 + 3_600_000;
        db.start_session(&econ.id, start).unwrap();
        db.add_focus(300, start + 300_000).unwrap();
        assert_eq!(day(&db, "2027-01-15"), None);
        db.add_focus(330, start + 630_000).unwrap();
        assert_eq!(day(&db, "2027-01-15").unwrap().focused_s, 630);
        db.add_focus(30, start + 660_000).unwrap();
        let (stop, _, _) = db.stop_session(45, start + 705_000).unwrap();
        assert_eq!((stop.session.focused_s, stop.session.points), (705, 11));
        assert_eq!(
            day(&db, "2027-01-15").unwrap(),
            Day {
                focused_s: 705,
                goal_s: 7200,
                streak_day: false,
                freeze_used: false
            }
        );
        assert_eq!(db.today(start + 705_000).unwrap().focused_s, 705);
    }

    #[test]
    fn the_run_bonus_and_the_goal_bonus_in_a_session() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        // Friday's goal is 30 minutes.
        db.set_setting("goal.5", "30", T0).unwrap();
        db.start_session(&econ.id, T0).unwrap();
        let ticks = tick_minutes(&mut db, T0, 1, 40);
        // The goal is reached on minute 30's tick, and only then.
        assert_eq!(goals_at(&ticks), vec![30]);
        assert_eq!(
            ticks[29].1,
            Some(GoalReached {
                date: "2027-01-15".into(),
                focused_s: 1800,
                goal_s: 1800
            })
        );
        // 25 plain, 26..30 run (1250), 31..40 both (1375): 45 points.
        let (stop, tick, goal) = db.stop_session(0, T0 + 40 * 60_000).unwrap();
        assert_eq!(
            (stop.session.points, tick.total_points, goal),
            (45, 45, None)
        );
        assert_eq!(subject(&db, &econ.id).points, 45);
        let row = day(&db, "2027-01-15").unwrap();
        assert_eq!(
            (row.focused_s, row.goal_s, row.streak_day),
            (2400, 1800, true)
        );
    }

    #[test]
    fn the_ten_minute_backlog_is_weighed_one_by_one() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        db.set_setting("goal.5", "20", T0).unwrap();
        study(&mut db, &econ.id, 15, T0);
        assert!(!day(&db, "2027-01-15").unwrap().streak_day);
        // The next session's backlog: minutes 1..5 before the goal (15 + 5 = 20 minutes),
        // 6..10 after it: 10.5 points, so 10, and the goal is met on minute 10's tick.
        let start = T0 + 3_600_000;
        db.start_session(&econ.id, start).unwrap();
        let ticks = tick_minutes(&mut db, start, 1, 10);
        assert_eq!(goals_at(&ticks), vec![10]);
        assert_eq!(db.open_session().unwrap().unwrap().points, 10);
        // Then 1100 a minute: 11.6, 12.7, 13.8, 14.9, 16.0.
        let mut points = Vec::new();
        for m in 11..=15 {
            db.add_focus(MIN, start + m * 60_000).unwrap();
            points.push(db.open_session().unwrap().unwrap().points);
        }
        assert_eq!(points, vec![11, 12, 13, 14, 16]);
        assert_eq!(total(&db), 15 + 16);
    }

    #[test]
    fn a_session_across_local_midnight() {
        let mut db = db();
        // India: UTC+5:30. Friday 2027-01-15 ends at 18:30 UTC.
        db.set_date_of(|ms| streak::fixed_zone(ms, 330));
        let midnight = T0 + 37_800_000;
        assert_eq!(streak::date_key(db.date_of(midnight - 1)), "2027-01-15");
        assert_eq!(streak::date_key(db.date_of(midnight)), "2027-01-16");
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        let math = db.create_subject("Math", None, None, T0).unwrap();
        db.set_setting("goal.5", "20", T0).unwrap();
        db.set_setting("goal.6", "10", T0).unwrap();
        // 15 minutes of Math on Friday evening.
        study(&mut db, &math.id, 15, midnight - 3_600_000);
        // Econ from 23:45 to 00:15. Minute 10 (23:55): the backlog, 5 plain and 5 with Friday's
        // goal bonus; minutes 11..14 Friday, bonus; minute 15 lands at 00:00, Saturday.
        let start = midnight - 15 * 60_000;
        db.start_session(&econ.id, start).unwrap();
        let ticks = tick_minutes(&mut db, start, 1, 30);
        // Friday's goal on minute 10, Saturday's (10 minutes of Saturday) on minute 24.
        assert_eq!(goals_at(&ticks), vec![10, 24]);
        assert_eq!(ticks[9].1.as_ref().unwrap().date, "2027-01-15");
        assert_eq!(ticks[23].1.as_ref().unwrap().date, "2027-01-16");
        let fri = day(&db, "2027-01-15").unwrap();
        let sat = day(&db, "2027-01-16").unwrap();
        assert_eq!(
            (fri.focused_s, fri.goal_s, fri.streak_day),
            (900 + 840, 1200, true)
        );
        assert_eq!(
            (sat.focused_s, sat.goal_s, sat.streak_day),
            (960, 600, true)
        );
        // Friday: 5 x 1000 + 9 x 1100; Saturday: 15..24 plain but 25 (10 minutes already that
        // day), 26..30 both: 5000 + 9900 + 10 x 1000 + 1100 + 5 x 1375 = 32875.
        let (stop, _, _) = db.stop_session(0, start + 30 * 60_000).unwrap();
        assert_eq!(stop.session.points, 32);
        // The week puts each minute on the day of the tick that counted it, as the days do:
        // Friday 840 s (14 minutes), Saturday 960 s (16 minutes).
        let g = db.get_garden(None, start + 30 * 60_000).unwrap();
        let e = g.subjects.iter().find(|s| s.id == econ.id).unwrap();
        assert_eq!(e.week, [16, 14, 0, 0, 0, 0, 0]);
        assert_eq!(e.minutes_7d, 30);
        let m = g.subjects.iter().find(|s| s.id == math.id).unwrap();
        assert_eq!(m.week, [0, 15, 0, 0, 0, 0, 0]);
        assert_eq!(
            g.today,
            Today {
                date: "2027-01-16".into(),
                focused_s: 960,
                goal_s: 600,
                streak_day: true
            }
        );
        // Friday and Saturday are both streak days.
        assert_eq!((g.streak.current, g.streak.best), (2, 2));
    }

    #[test]
    fn goals_are_checked_and_change_today_not_the_past() {
        let mut db = db();
        let bad = "A goal is 0 to 1440 minutes.";
        for value in [
            "1441",
            "-1",
            "+5",
            "abc",
            "",
            " 60",
            "60 ",
            "1.5",
            "99999999999999999999",
        ] {
            assert_eq!(
                db.set_setting("goal.1", value, T0).unwrap_err().0,
                bad,
                "{value:?}"
            );
        }
        assert!(!db.settings().unwrap().contains_key("goal.1"));
        db.set_setting(" goal.1 ", "060", T0).unwrap();
        assert_eq!(
            db.settings().unwrap().get("goal.1").map(String::as_str),
            Some("60")
        );
        db.set_setting("goal.7", "1440", T0).unwrap();
        db.set_setting("goal.6", "0", T0).unwrap();
        // Other keys are not goals.
        db.set_setting("goal.8", "lots", T0).unwrap();
        db.set_setting("goal.10", "lots", T0).unwrap();
        assert_eq!(
            db.get_garden(None, T0).unwrap().goals,
            [60, 120, 120, 120, 120, 0, 1440]
        );

        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        study(&mut db, &econ.id, 30, T0 - DAY_MS); // Thursday
        study(&mut db, &econ.id, 30, T0); // Friday, today
        // Lowering today's goal below today's time makes a streak day, with no goal event.
        db.set_setting("goal.5", "30", T0 + 3_600_000).unwrap();
        let fri = day(&db, "2027-01-15").unwrap();
        assert_eq!((fri.goal_s, fri.streak_day), (1800, true));
        // Thursday's row keeps its goal, whatever Thursday's goal becomes.
        db.set_setting("goal.4", "10", T0 + 3_600_000).unwrap();
        let thu = day(&db, "2027-01-14").unwrap();
        assert_eq!((thu.goal_s, thu.streak_day), (7200, false));
        // A rest day: goal 0 is never a streak day, and gives no bonus.
        db.set_setting("goal.5", "0", T0 + 3_600_000).unwrap();
        let fri = day(&db, "2027-01-15").unwrap();
        assert_eq!((fri.goal_s, fri.streak_day), (0, false));
        let stop = study(&mut db, &econ.id, 20, T0 + 2 * 3_600_000);
        assert_eq!(stop.session.points, 20);
        assert!(!day(&db, "2027-01-15").unwrap().streak_day);
        let g = db.get_garden(None, T0 + 3 * 3_600_000).unwrap();
        assert_eq!((g.today.goal_s, g.today.streak_day), (0, false));
        // A new day takes the goal as it is set then.
        db.set_setting("goal.6", "15", T0).unwrap();
        study(&mut db, &econ.id, 15, T0 + DAY_MS);
        let sat = day(&db, "2027-01-16").unwrap();
        assert_eq!((sat.goal_s, sat.streak_day), (900, true));
    }

    #[test]
    fn the_goal_event_fires_once_a_date_from_ticks_or_stop() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        db.set_setting("goal.5", "10", T0).unwrap();
        db.set_setting("goal.6", "10", T0).unwrap();
        // Stop's own last tick reaches the goal.
        db.start_session(&econ.id, T0).unwrap();
        assert!(goals_at(&tick_minutes(&mut db, T0, 1, 9)).is_empty());
        let (_, _, goal) = db.stop_session(MIN, T0 + 600_000).unwrap();
        assert_eq!(
            goal,
            Some(GoalReached {
                date: "2027-01-15".into(),
                focused_s: 600,
                goal_s: 600
            })
        );
        // Already a streak day: nothing more today.
        let start = T0 + 3_600_000;
        db.start_session(&econ.id, start).unwrap();
        assert!(goals_at(&tick_minutes(&mut db, start, 1, 12)).is_empty());
        db.stop_session(0, start + 12 * 60_000).unwrap();
        // Raising the goal undoes the streak day; reaching it again sends nothing a second time.
        db.set_setting("goal.5", "60", start).unwrap();
        assert!(!day(&db, "2027-01-15").unwrap().streak_day);
        let start = T0 + 2 * 3_600_000;
        db.start_session(&econ.id, start).unwrap();
        let ticks = tick_minutes(&mut db, start, 1, 40);
        assert!(goals_at(&ticks).is_empty());
        db.stop_session(0, start + 40 * 60_000).unwrap();
        assert!(day(&db, "2027-01-15").unwrap().streak_day);
        // The next date has its own.
        let start = T0 + DAY_MS;
        db.start_session(&econ.id, start).unwrap();
        assert_eq!(goals_at(&tick_minutes(&mut db, start, 1, 12)), vec![10]);
        let sent: i64 = db
            .conn()
            .query_row("SELECT COUNT(*) FROM events WHERE type = 'goal'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(sent, 2);
    }

    #[test]
    fn a_lowered_goal_sends_nothing_and_a_later_reach_sends_once() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        study(&mut db, &econ.id, 20, T0);
        // Lowered below today's 20 minutes: a streak day, no event.
        db.set_setting("goal.5", "15", T0 + 3_600_000).unwrap();
        assert!(day(&db, "2027-01-15").unwrap().streak_day);
        // Raised again: no longer one. Reaching it now is the date's first event.
        db.set_setting("goal.5", "25", T0 + 3_600_000).unwrap();
        let start = T0 + 2 * 3_600_000;
        db.start_session(&econ.id, start).unwrap();
        let ticks = tick_minutes(&mut db, start, 1, 10);
        assert_eq!(goals_at(&ticks), vec![10]);
    }

    /// Monday 2027-01-04, 00:00 UTC.
    const MON4: i64 = T0 - 11 * DAY_MS - 8 * 3_600_000;

    #[test]
    fn the_week_follows_the_ticks_after_a_capped_gap() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, MON4).unwrap();
        db.set_setting("goal.2", "30", MON4).unwrap();
        // Monday 22:00 to 22:20, then the machine sleeps; the first tick on Tuesday at 08:00
        // counts the capped 120 s, then 20 more minutes.
        let start = MON4 + 22 * 3_600_000;
        db.start_session(&econ.id, start).unwrap();
        tick_minutes(&mut db, start, 1, 20);
        let tue = MON4 + DAY_MS + 8 * 3_600_000;
        db.tick(120, tue).unwrap();
        for m in 1..=20 {
            db.tick(MIN, tue + m * 60_000).unwrap();
        }
        let end = tue + 20 * 60_000;
        let (stop, _, _) = db.stop_session(0, end).unwrap();
        assert_eq!(stop.session.focused_s, 2520);
        assert_eq!(day(&db, "2027-01-04").unwrap().focused_s, 1200);
        assert_eq!(day(&db, "2027-01-05").unwrap().focused_s, 1320);
        let g = db.get_garden(None, end).unwrap();
        assert_eq!(g.today.focused_s, 1320);
        let e = &g.subjects[0];
        // The week agrees with the days: 22 minutes today, 20 yesterday.
        assert_eq!((e.week, e.minutes_7d), ([22, 20, 0, 0, 0, 0, 0], 42));
        // A week later the Monday has left the week; Tuesday is index 6.
        let later = db.subjects(end + 6 * DAY_MS).unwrap().remove(0);
        assert_eq!(later.week, [0, 0, 0, 0, 0, 0, 22]);
        // Merged into another subject, the days go with the sessions.
        let math = db.create_subject("Math", None, None, end).unwrap();
        db.merge_subjects(&econ.id, &math.id, end).unwrap();
        let m = db.subjects(end).unwrap().remove(0);
        assert_eq!(
            (m.id.as_str(), m.week[0], m.week[1]),
            (math.id.as_str(), 22, 20)
        );
    }

    #[test]
    fn a_session_from_before_session_days_is_laid_on_its_span() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        // A planted P2 session with no session_days rows: 30 minutes from Thursday 23:45.
        let start = T0 - 8 * 3_600_000 - 15 * 60_000;
        db.conn()
            .execute(
                "INSERT INTO sessions (id, subject_id, source, started_at, ended_at, focused_s, points, status, updated_at, device_id)
                 VALUES ('p2', ?1, 'manual', ?2, ?3, 1800, 30, 'planted', ?2, 'old')",
                params![econ.id, start, start + 1_800_000],
            )
            .unwrap();
        let s = db.subjects(T0).unwrap().remove(0);
        assert_eq!(s.week, [15, 15, 0, 0, 0, 0, 0]);
        // A session with days of its own reads them, and the two add up.
        study(&mut db, &econ.id, 12, T0);
        let s = db.subjects(T0 + 12 * 60_000).unwrap().remove(0);
        assert_eq!((s.week[0], s.week[1], s.minutes_7d), (27, 15, 42));
    }

    /// Ten minutes of `subject` on each day, `days` after Monday 2027-01-04, at 10:00.
    fn study_days(db: &mut Db, subject: &str, days: &[i64]) {
        for &d in days {
            study(db, subject, 10, MON4 + d * DAY_MS + 10 * 3_600_000);
        }
    }

    #[test]
    fn a_goal_change_never_rewrites_a_past_day() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, MON4).unwrap();
        for d in 1..=6 {
            db.set_setting(&format!("goal.{d}"), "10", MON4).unwrap();
        }
        db.set_setting("goal.7", "0", MON4).unwrap();
        // Mon to Sat of week 1 and Mon to Fri of week 2; Sunday is a rest day, Sat 16 missed.
        study_days(&mut db, &econ.id, &[0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11]);
        let mon18 = MON4 + 14 * DAY_MS + 9 * 3_600_000;
        let g = db.get_garden(None, mon18).unwrap();
        assert_eq!((g.streak.current, g.streak.best), (11, 11));
        let freezes: Vec<String> = db
            .conn()
            .prepare("SELECT date FROM daily WHERE freeze_used = 1 ORDER BY date")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(freezes, vec!["2027-01-16".to_string()]);
        // Every past day from the first counted one has a row, with the goal it had.
        for date in ["2027-01-10", "2027-01-17"] {
            let d = day(&db, date).unwrap();
            assert_eq!(
                (d.focused_s, d.goal_s, d.freeze_used),
                (0, 0, false),
                "{date}"
            );
        }
        // Sundays now have a goal: the past Sundays keep theirs, so nothing changes.
        db.set_setting("goal.7", "60", mon18).unwrap();
        let again = db.get_garden(None, mon18).unwrap();
        assert_eq!(again.streak, g.streak);
        assert_eq!(day(&db, "2027-01-10").unwrap().goal_s, 0);
        assert!(!day(&db, "2027-01-10").unwrap().freeze_used);
        assert_eq!(again.goals[6], 60);
    }

    #[test]
    fn a_goal_change_pins_the_days_passed_first() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, MON4).unwrap();
        for d in 1..=6 {
            db.set_setting(&format!("goal.{d}"), "10", MON4).unwrap();
        }
        db.set_setting("goal.7", "0", MON4).unwrap();
        // The week's freeze is used on Wednesday 6; Saturday 9 is met.
        study_days(&mut db, &econ.id, &[0, 1, 3, 4, 5]);
        assert!(day(&db, "2027-01-06").unwrap().freeze_used);
        // Monday 11 at 09:00: nothing has run since Saturday, so Sunday 10 has no row yet.
        let mon11 = MON4 + 7 * DAY_MS + 9 * 3_600_000;
        assert!(day(&db, "2027-01-10").is_none());
        // Giving Sundays a goal first pins Sunday 10 as the rest day it was: no break.
        db.set_setting("goal.7", "30", mon11).unwrap();
        let d = day(&db, "2027-01-10").unwrap();
        assert_eq!((d.goal_s, d.freeze_used), (0, false));
        let g = db.get_garden(None, mon11).unwrap();
        assert_eq!((g.streak.current, g.streak.best), (5, 5));
        // Any other setting writes no rows.
        let rows = |db: &Db| -> i64 {
            db.conn()
                .query_row("SELECT COUNT(*) FROM daily", [], |r| r.get(0))
                .unwrap()
        };
        let before = rows(&db);
        db.set_setting("motion", "paused", mon11 + 2 * DAY_MS)
            .unwrap();
        assert_eq!(rows(&db), before);
    }

    #[test]
    fn the_streak_with_freezes() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        for d in 1..=7 {
            db.set_setting(&format!("goal.{d}"), "10", T0).unwrap();
        }
        // Mon 11, Tue 12 met, Wed 13 missed, Thu 14 met; today is Friday 15.
        for back in [4, 3, 1] {
            study(&mut db, &econ.id, 10, T0 - back * DAY_MS);
        }
        let g = db.get_garden(None, T0).unwrap();
        assert_eq!(
            g.streak,
            Streak {
                current: 3,
                best: 3,
                freeze_left: 0
            }
        );
        assert_eq!(
            day(&db, "2027-01-13").unwrap(),
            Day {
                focused_s: 0,
                goal_s: 600,
                streak_day: false,
                freeze_used: true
            }
        );
        // Asking again changes nothing.
        assert_eq!(db.get_garden(None, T0).unwrap().streak, g.streak);
        study(&mut db, &econ.id, 10, T0);
        assert_eq!(db.get_garden(None, T0).unwrap().streak.current, 4);
        // Sat 16 and Sun 17 missed: the week's freeze is used, so the streak breaks.
        study(&mut db, &econ.id, 10, T0 + 3 * DAY_MS); // Mon 18
        let g = db.get_garden(None, T0 + 3 * DAY_MS).unwrap();
        assert_eq!(
            g.streak,
            Streak {
                current: 1,
                best: 4,
                freeze_left: 1
            }
        );
        // Tue 19 missed. The first tick on Wed 20 works out the freeze before any get_garden.
        let wed = T0 + 5 * DAY_MS;
        db.start_session(&econ.id, wed).unwrap();
        db.add_focus(MIN, wed + 60_000).unwrap();
        assert!(day(&db, "2027-01-19").unwrap().freeze_used);
        // Sat 16 has a row from the walk (its goal kept), but no freeze: the week's was used.
        assert_eq!(
            day(&db, "2027-01-16").unwrap(),
            Day {
                focused_s: 0,
                goal_s: 600,
                streak_day: false,
                freeze_used: false
            },
            "no freeze with the week's used"
        );
        db.stop_session(0, wed + 60_000).unwrap();
        let g = db.get_garden(None, wed + 60_000).unwrap();
        assert_eq!(
            g.streak,
            Streak {
                current: 1,
                best: 4,
                freeze_left: 0
            }
        );
    }

    #[test]
    fn a_new_garden_has_no_streak() {
        let mut db = db();
        let g = db.get_garden(None, T0).unwrap();
        assert_eq!(
            g.streak,
            Streak {
                current: 0,
                best: 0,
                freeze_left: 1
            }
        );
        assert_eq!(g.goals, streak::DEFAULT_GOALS);
        assert_eq!(g.today.date, "2027-01-15");
        let rows: i64 = db
            .conn()
            .query_row("SELECT COUNT(*) FROM daily", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 0);
    }

    #[test]
    fn closing_a_session_writes_its_run() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        let planted = study(&mut db, &econ.id, 12, T0);
        let discarded = study(&mut db, &econ.id, 5, T0 + 3_600_000);
        let left = db.start_session(&econ.id, T0 + 7_200_000).unwrap();
        db.add_focus(3 * MIN, T0 + 7_380_000).unwrap();
        db.close_open_sessions(T0 + 9_000_000).unwrap();
        let runs: Vec<(String, i64, i64, String)> = db
            .conn()
            .prepare(
                "SELECT session_id, started_at, ended_at, ended_by FROM runs ORDER BY started_at",
            )
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(
            runs,
            vec![
                (planted.session.id.clone(), T0, T0 + 720_000, "stop".into()),
                (
                    discarded.session.id.clone(),
                    T0 + 3_600_000,
                    T0 + 3_900_000,
                    "stop".into()
                ),
                (
                    left.id.clone(),
                    T0 + 7_200_000,
                    T0 + 7_380_000,
                    "restart".into()
                ),
            ]
        );
        let longest: Vec<i64> = db
            .conn()
            .prepare("SELECT longest_run_s FROM sessions ORDER BY started_at")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(longest, vec![720, 300, 180]);
        let id: String = db
            .conn()
            .query_row("SELECT id FROM runs LIMIT 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(Uuid::parse_str(&id).unwrap().get_version_num(), 7);
    }

    #[test]
    fn without_its_memory_a_session_carries_on_from_its_points() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        db.start_session(&econ.id, T0).unwrap();
        tick_minutes(&mut db, T0, 1, 26);
        assert_eq!(db.open_session().unwrap().unwrap().points, 26);
        assert_eq!(db.credit.as_ref().unwrap().milli, 26_250);
        // The quarter point is lost with the memory; the rest carries on.
        db.credit = None;
        tick_minutes(&mut db, T0, 27, 29);
        assert_eq!(db.credit.as_ref().unwrap().milli, 29_750);
        assert_eq!(db.open_session().unwrap().unwrap().points, 29);
    }

    #[test]
    fn serialises_the_p3_fields() {
        let mut db = db();
        let econ = db.create_subject("Econ", None, None, T0).unwrap();
        db.set_setting("goal.5", "10", T0).unwrap();
        db.start_session(&econ.id, T0).unwrap();
        let ticks = tick_minutes(&mut db, T0, 1, 10);
        let goal = serde_json::to_value(ticks[9].1.clone().unwrap()).unwrap();
        assert_eq!(
            goal,
            serde_json::json!({ "date": "2027-01-15", "focusedS": 600, "goalS": 600 })
        );
        let json = serde_json::to_value(db.get_garden(None, T0 + 600_000).unwrap()).unwrap();
        assert_eq!(
            json["today"],
            serde_json::json!({ "date": "2027-01-15", "focusedS": 600, "goalS": 600, "streakDay": true })
        );
        assert_eq!(
            json["streak"],
            serde_json::json!({ "current": 1, "best": 1, "freezeLeft": 1 })
        );
        assert_eq!(
            json["goals"],
            serde_json::json!([120, 120, 120, 120, 10, 60, 60])
        );
        assert_eq!(
            json["subjects"][0]["week"],
            serde_json::json!([10, 0, 0, 0, 0, 0, 0])
        );
        assert_eq!(json["subjects"][0]["minutes7d"], 10);
    }

    #[test]
    fn settings_round_trip() {
        let mut db = db();
        db.set_setting("motion", "paused", T0).unwrap();
        db.set_setting("motion", "on", T0 + 1).unwrap();
        let s = db.settings().unwrap();
        assert_eq!(s.get("motion").map(String::as_str), Some("on"));
        assert!(s.contains_key(DEVICE_KEY));
        assert!(db.set_setting(DEVICE_KEY, "x", T0).is_err());
        assert!(db.set_setting("Device_ID", "x", T0).is_err());
        assert!(db.set_setting(" DEVICE_ID ", "x", T0).is_err());
        assert!(db.set_setting("", "x", T0).is_err());
        assert!(db.set_setting(&"k".repeat(65), "x", T0).is_err());
    }

    #[test]
    fn settings_are_capped() {
        let mut db = db();
        // The device id and `rules.seeded` are two of the 200.
        assert_eq!(db.settings().unwrap().len(), 2);
        for i in 2..SETTINGS_MAX {
            db.set_setting(&format!("k{i}"), "x", T0).unwrap();
        }
        assert_eq!(db.settings().unwrap().len() as i64, SETTINGS_MAX);
        assert_eq!(
            db.set_setting("one-more", "x", T0).unwrap_err().0,
            "Too many settings."
        );
        assert!(!db.settings().unwrap().contains_key("one-more"));
        // A key already kept can still change.
        db.set_setting("k2", "y", T0).unwrap();
        assert_eq!(
            db.settings().unwrap().get("k2").map(String::as_str),
            Some("y")
        );
    }

    #[test]
    fn rows_carry_sync_fields() {
        let mut db = db();
        let sec = db.create_section("IB", T0).unwrap();
        let sub = db.create_subject("Econ", Some(&sec.id), None, T0).unwrap();
        study(&mut db, &sub.id, 10, T0);
        db.get_garden(None, T0).unwrap();
        for table in ["sections", "subjects", "sessions", "tree", "session_days"] {
            let (id, device): (String, String) = db
                .conn()
                .query_row(
                    &format!("SELECT id, device_id FROM {table} LIMIT 1"),
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            assert_eq!(
                Uuid::parse_str(&id).unwrap().get_version_num(),
                7,
                "{table}.id"
            );
            assert_eq!(device, db.device_id());
        }
    }

    #[test]
    fn serialises_camel_case() {
        let mut db = db();
        let sub = db.create_subject("Econ", None, None, T0).unwrap();
        db.start_session(&sub.id, T0).unwrap();
        let json = serde_json::to_value(db.get_garden(Some(1.0), T0).unwrap()).unwrap();
        assert!(json.get("totalPoints").is_some());
        assert!(json["openSession"].get("focusedS").is_some());
        assert!(json["openSession"].get("subjectId").is_some());
        let s = &json["subjects"][0];
        for key in [
            "sectionId",
            "minutes7d",
            "lastStudiedAt",
            "archived",
            "points",
        ] {
            assert!(s.get(key).is_some(), "{key}");
        }
        assert!(s.get("deletedAt").is_none());
        let tick = serde_json::to_value(db.add_focus(60, T0).unwrap()).unwrap();
        for key in ["subjectId", "pointsDelta", "totalPoints", "focusedS"] {
            assert!(tick.get(key).is_some(), "{key}");
        }
    }
}

#[cfg(test)]
#[path = "db_p4_tests.rs"]
mod p4_tests;

#[cfg(test)]
#[path = "db_p5_tests.rs"]
mod p5_tests;

#[cfg(test)]
#[path = "db_visitor_tests.rs"]
mod visitor_tests;
