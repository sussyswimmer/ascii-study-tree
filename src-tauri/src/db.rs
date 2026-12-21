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
//!   minutes, else 'discarded'. Stopping a session closes it the same way. Plants rows are P4.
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

use std::collections::{BTreeMap, HashSet};
use std::fmt;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Deserializer, Serialize};
use uuid::Uuid;

use crate::growth;

/// Migrations in order. Migration n sets `PRAGMA user_version` to n.
const MIGRATIONS: &[&str] = &[
    include_str!("../migrations/001_init.sql"),
    include_str!("../migrations/002_one_open_session.sql"),
];

/// Longest name, in characters.
pub const NAME_MAX: usize = 40;
const KEY_MAX: usize = 64;
const VALUE_MAX: usize = 4096;
/// Most settings keys kept, the device id included. `[DEFAULT]`
pub const SETTINGS_MAX: i64 = 200;
const DAY_MS: i64 = 86_400_000;
/// The settings key that holds this install's device id. Made once, never changed.
pub const DEVICE_KEY: &str = "device_id";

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

fn fail<T>(msg: &str) -> Result<T> {
    Err(DbError(msg.to_string()))
}

const GONE_SECTION: &str = "That section is gone.";
const GONE_SUBJECT: &str = "That subject is gone.";
const BUSY: &str = "Stop the session first.";
/// The error when no session is open. The clock in `commands.rs` stops when it sees this.
pub const NO_SESSION: &str = "No session is running.";
const ALREADY_RUNNING: &str = "A session is already running.";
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
    /// Focused minutes in the last 7 days, from planted sessions and from the open session once
    /// it has 10 focused minutes (it is then certain to be planted). Discarded sessions, and an
    /// open one under 10 minutes, add nothing. Feeds leaf density in P3.
    #[serde(rename = "minutes7d")]
    pub minutes_7d: i64,
    /// When this subject's latest planted session ended, or how far the open session has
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
    pub subject_id: String,
    pub started_at: i64,
    pub focused_s: i64,
    pub points: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Garden {
    pub seed: i64,
    pub total_points: i64,
    pub sections: Vec<Section>,
    pub subjects: Vec<Subject>,
    pub open_session: Option<Session>,
    pub settings: BTreeMap<String, String>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StopResult {
    pub session: Session,
    /// Whether the session reached 10 focused minutes.
    pub counted: bool,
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
}

impl Kind {
    /// "section" or "sections", "subject" or "subjects".
    pub fn parse(kind: &str) -> Result<Kind> {
        match kind {
            "section" | "sections" => Ok(Kind::Section),
            "subject" | "subjects" => Ok(Kind::Subject),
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
    let have = schema_version(conn)?;
    for (i, sql) in MIGRATIONS.iter().enumerate() {
        let version = i as i64 + 1;
        if version <= have {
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

pub struct Db {
    conn: Connection,
    device_id: String,
}

// The sessions that feed `minutes_7d` and `last_studied_at`: planted ones, and the open one once
// it has the 10 minutes that make it count (the 600 below is `growth::MIN_SESSION_S`).
const _: () = assert!(growth::MIN_SESSION_S == 600);
const SUBJECT_COLUMNS: &str =
    "s.id, s.section_id, s.name, s.color, s.sort, s.archived, s.points, s.deleted_at,
  COALESCE((SELECT SUM(MIN(x.focused_s, MAX(0, (x.started_at + x.focused_s * 1000 - ?1) / 1000)))
    FROM sessions x WHERE x.subject_id = s.id AND x.deleted_at IS NULL
      AND (x.status = 'planted' OR (x.status = 'open' AND x.focused_s >= 600))), 0),
  (SELECT MAX(COALESCE(x.ended_at, x.started_at + x.focused_s * 1000))
    FROM sessions x WHERE x.subject_id = s.id AND x.deleted_at IS NULL
      AND (x.status = 'planted' OR (x.status = 'open' AND x.focused_s >= 600)))";

fn subject_row(r: &Row<'_>) -> rusqlite::Result<Subject> {
    let seconds_7d: i64 = r.get(8)?;
    Ok(Subject {
        id: r.get(0)?,
        section_id: r.get(1)?,
        name: r.get(2)?,
        color: r.get(3)?,
        sort: r.get(4)?,
        archived: r.get::<_, i64>(5)? != 0,
        points: r.get(6)?,
        deleted_at: r.get(7)?,
        minutes_7d: growth::minutes(seconds_7d),
        last_studied_at: r.get(9)?,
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
    Ok(Session {
        id: r.get(0)?,
        subject_id: r.get(1)?,
        started_at: r.get(2)?,
        focused_s: r.get(3)?,
        points: r.get(4)?,
    })
}

const SESSION_COLUMNS: &str = "id, subject_id, started_at, focused_s, points";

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

fn running_on(tx: &Connection, subject_id: &str) -> Result<bool> {
    Ok(open_session_tx(tx)?.is_some_and(|s| s.subject_id == subject_id))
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

    fn init(mut conn: Connection, now: i64) -> Result<Db> {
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
        Ok(Db { conn, device_id })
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
        let tx = self.conn.transaction()?;
        let (seed, total_points) = Self::ensure_tree(&tx, &self.device_id, legacy_seed, now)?;
        tx.commit()?;
        Ok(Garden {
            seed,
            total_points,
            sections: self.sections()?,
            subjects: self.subjects(now)?,
            open_session: self.open_session()?,
            settings: self.settings()?,
        })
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
    pub fn subjects(&self, now: i64) -> Result<Vec<Subject>> {
        let sql = format!(
            "SELECT {SUBJECT_COLUMNS} FROM subjects s
             LEFT JOIN sections c ON c.id = s.section_id AND c.deleted_at IS NULL
             WHERE s.deleted_at IS NULL
             ORDER BY c.id IS NULL, c.sort, s.sort, s.id"
        );
        let mut st = self.conn.prepare(&sql)?;
        let rows = st
            .query_map([now - 7 * DAY_MS], subject_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    fn subject(&self, id: &str, now: i64) -> Result<Subject> {
        let sql = format!("SELECT {SUBJECT_COLUMNS} FROM subjects s WHERE s.id = ?2");
        self.conn
            .query_row(&sql, params![now - 7 * DAY_MS, id], subject_row)
            .optional()?
            .ok_or_else(|| DbError(GONE_SUBJECT.to_string()))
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

    pub fn open_session(&self) -> Result<Option<Session>> {
        open_session_tx(&self.conn)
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
        }
        tx.commit()?;
        Ok(())
    }

    // ---- sessions ----

    pub fn start_session(&mut self, subject_id: &str, now: i64) -> Result<Session> {
        let tx = self.conn.transaction()?;
        if open_session_tx(&tx)?.is_some() {
            return fail(ALREADY_RUNNING);
        }
        let (archived, _) = live_subject(&tx, subject_id)?;
        if archived {
            return fail("That subject is archived.");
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
        Ok(Session {
            id,
            subject_id: subject_id.to_string(),
            started_at: now,
            focused_s: 0,
            points: 0,
        })
    }

    /// Adds focused seconds to the open session and credits any points now earned, to the
    /// session, its subject and the tree, in one transaction.
    fn add_focus_tx(
        tx: &Transaction<'_>,
        device: &str,
        secs: i64,
        now: i64,
    ) -> Result<(Session, Tick)> {
        let Some(mut session) = open_session_tx(tx)? else {
            return fail(NO_SESSION);
        };
        session.focused_s += secs.max(0);
        let delta = growth::credit_delta(session.focused_s, session.points);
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
        let tick = Tick {
            subject_id: session.subject_id.clone(),
            points_delta: delta,
            total_points: total,
            focused_s: session.focused_s,
        };
        Ok((session, tick))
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
        let tx = self.conn.transaction()?;
        let (_, tick) = Self::add_focus_tx(&tx, &self.device_id, secs, now)?;
        tx.commit()?;
        Ok(tick)
    }

    fn close_tx(tx: &Transaction<'_>, device: &str, session: &Session, now: i64) -> Result<bool> {
        let counted = growth::counted(session.focused_s);
        tx.execute(
            "UPDATE sessions SET ended_at = ?2, status = ?3, updated_at = ?4, device_id = ?5 WHERE id = ?1",
            params![
                session.id,
                session.started_at + session.focused_s * 1000,
                if counted { "planted" } else { "discarded" },
                now,
                device
            ],
        )?;
        Ok(counted)
    }

    /// Stops the running session: adds `secs` (the time since the last tick), credits it, and
    /// closes the session at `started_at + focused_s`.
    pub fn stop_session(&mut self, secs: i64, now: i64) -> Result<(StopResult, Tick)> {
        let tx = self.conn.transaction()?;
        let (session, tick) = Self::add_focus_tx(&tx, &self.device_id, secs, now)?;
        let counted = Self::close_tx(&tx, &self.device_id, &session, now)?;
        tx.commit()?;
        Ok((StopResult { session, counted }, tick))
    }

    /// Closes every session left open by a quit or a crash, with the points it already had.
    /// Returns how many were closed.
    pub fn close_open_sessions(&mut self, now: i64) -> Result<usize> {
        let tx = self.conn.transaction()?;
        let mut closed = 0;
        while let Some(session) = open_session_tx(&tx)? {
            Self::close_tx(&tx, &self.device_id, &session, now)?;
            closed += 1;
        }
        tx.commit()?;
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
        if key.is_empty() || key.chars().count() > KEY_MAX || value.chars().count() > VALUE_MAX {
            return fail("That setting is too long or empty.");
        }
        if key.to_lowercase() == DEVICE_KEY {
            return fail("That setting cannot be changed.");
        }
        let tx = self.conn.transaction()?;
        let (known, count): (i64, i64) = tx.query_row(
            "SELECT COUNT(*) FILTER (WHERE key = ?1), COUNT(*) FROM settings",
            [key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if known == 0 && count >= SETTINGS_MAX {
            return fail("Too many settings.");
        }
        tx.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![key, value, now],
        )?;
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
            st.query_map([now - 7 * DAY_MS], subject_row)?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        Ok(Trash { sections, subjects })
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

    fn db() -> Db {
        Db::open_in_memory(T0).unwrap()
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
            "blocks", "daily", "events", "plants", "rules", "runs", "sections", "sessions",
            "settings", "subjects", "tree", "unlocks",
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
        assert_eq!(v, 2);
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
        let (stop, _) = db.stop_session(0, T0 + 720_000).unwrap();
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
        let (stop, tick) = db.stop_session(75, T0 + 615_000).unwrap();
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
        study(&mut db, &a.id, 30, T0);
        study(&mut db, &b.id, 20, T0 + DAY_MS);
        assert_eq!(total(&db), 50);
        db.archive_subject(&a.id, true, T0).unwrap();
        assert_eq!(total(&db), 50);
        db.delete_subject(&a.id, T0).unwrap();
        assert_eq!(total(&db), 50);
        assert_eq!(
            db.list_trash(T0).unwrap().subjects[0].points,
            30,
            "the deleted row keeps its points"
        );
        db.delete_subject(&b.id, T0).unwrap();
        assert_eq!(db.get_garden(None, T0).unwrap().total_points, 50);
        db.restore(Kind::Subject, &a.id, T0).unwrap();
        assert_eq!(total(&db), 50);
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
        assert_eq!((e.minutes_7d, e.points), (25, 65));
        assert_eq!(e.last_studied_at, Some(now - DAY_MS + 25 * 60_000));
        let m = g.subjects.iter().find(|s| s.id == math.id).unwrap();
        assert_eq!((m.minutes_7d, m.last_studied_at), (15, Some(now)));
        let open = g.open_session.unwrap();
        assert_eq!(
            (open.subject_id.as_str(), open.focused_s, open.points),
            (math.id.as_str(), 900, 15)
        );
        assert_eq!(g.total_points, 80);
        // A session that straddles the week's edge counts only its part inside.
        let mut db2 = Db::open_in_memory(T0).unwrap();
        let s = db2.create_subject("S", None, None, T0).unwrap();
        study(&mut db2, &s.id, 60, T0);
        let edge = T0 + 7 * DAY_MS + 20 * 60_000;
        assert_eq!(db2.subjects(edge).unwrap()[0].minutes_7d, 40);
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
        // The device id is one of the 200.
        for i in 1..SETTINGS_MAX {
            db.set_setting(&format!("k{i}"), "x", T0).unwrap();
        }
        assert_eq!(db.settings().unwrap().len() as i64, SETTINGS_MAX);
        assert_eq!(
            db.set_setting("one-more", "x", T0).unwrap_err().0,
            "Too many settings."
        );
        assert!(!db.settings().unwrap().contains_key("one-more"));
        // A key already kept can still change.
        db.set_setting("k1", "y", T0).unwrap();
        assert_eq!(
            db.settings().unwrap().get("k1").map(String::as_str),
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
        for table in ["sections", "subjects", "sessions", "tree"] {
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
