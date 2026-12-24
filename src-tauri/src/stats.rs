//! The Stats screen's rows, and exports (CLAUDE.md 2.10 "How P6 counts", "How P6 shows stats").
//!
//! This file only reads: which rows count is decided here, and every sum, bin and average is
//! worked out in `src/state/stats-rules.ts` from what `read` gives.
//!
//! Rules `[DEFAULT, 2026-12-22]`:
//! - Counted sessions: planted ones, and the open manual one once its row has 10 focused minutes.
//!   Sessions in the inbox, discarded, soft-deleted or auto and still open are left out, with
//!   their days, runs and blocked attempts.
//! - The open session is as its last save (tick) left it: its focused, idle and distracted time
//!   and its days are written together, so its days still add up to `daily`. Its `ended_at` is
//!   that save's moment, or its last run's end if later.
//! - A session's days are its `session_days` rows. One with none (from before migration 003) is
//!   laid out on `[started_at, started_at + focused_s)` and split at local midnights, as a
//!   subject's week is, in whole seconds that add up to its focused time.
//! - Deleted sections, subjects and rules are given too, marked, so their time keeps its name.
//! - The export holds every table of the database, every row and column, soft-deleted rows
//!   included. No window title is in it, because none is stored.
//! - Files are made with `create_new`, so saving never overwrites one, however two saves race.

use std::collections::HashMap;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use chrono::NaiveDate;
use rusqlite::types::ValueRef;
use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::db::{self, Db, DbError, Result};
use crate::engine::{self, Source, Span};
use crate::growth;
use crate::streak;

/// The setting that holds the date the term began.
pub const TERM_KEY: &str = "stats.term";
pub const BAD_TERM: &str = "Pick a date up to today.";
pub const BAD_FILE_NAME: &str = "Not a valid file name.";
pub const NO_FOLDER: &str = "There is no folder to save to.";

/// What `get_stats` returns.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StatsData {
    pub now: i64,
    /// The local date, `YYYY-MM-DD`.
    pub today: String,
    pub sections: Vec<StatsSection>,
    pub subjects: Vec<StatsSubject>,
    pub rules: Vec<StatsRule>,
    /// Counted sessions, by `started_at` then id.
    pub sessions: Vec<StatsSession>,
    /// The `daily` rows by date, and today and every past day since the first counted one even
    /// when they have none.
    pub daily: Vec<StatsDay>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StatsSection {
    pub id: String,
    pub name: String,
    pub sort: i64,
    pub deleted: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StatsSubject {
    pub id: String,
    pub section_id: Option<String>,
    pub name: String,
    pub color: String,
    pub sort: i64,
    pub archived: bool,
    pub deleted: bool,
    pub points: i64,
}

/// A block rule, or a rule of another kind that has blocked attempts from when it was one.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StatsRule {
    pub id: String,
    pub label: String,
    pub deleted: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StatsSession {
    pub id: String,
    pub subject_id: String,
    pub source: Source,
    pub open: bool,
    pub started_at: i64,
    pub ended_at: i64,
    pub focused_s: i64,
    pub idle_s: i64,
    pub distracted_s: i64,
    /// Counted focused seconds on each local day, by date.
    pub days: Vec<(String, i64)>,
    /// `started_at`, `ended_at` and `ended_by` of each run, by `started_at`.
    pub runs: Vec<(i64, i64, Option<String>)>,
    /// Blocked attempts, by `at`.
    pub blocks: Vec<StatsBlock>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StatsBlock {
    pub rule_id: String,
    pub at: i64,
    /// "back", "allow5", "ignored", or null while the overlay shows.
    pub response: Option<String>,
    /// When its button was pressed; null if none was, or from before migration 006.
    pub responded_at: Option<i64>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StatsDay {
    pub date: String,
    pub focused_s: i64,
    pub goal_s: i64,
    pub streak_day: bool,
    pub freeze_used: bool,
}

/// Every row the Stats screen needs, as of `now`. Seven queries whatever the garden's size:
/// runs, days and blocked attempts are each read once and handed to their sessions here.
pub fn read(db: &Db, now: i64) -> Result<StatsData> {
    let (mut sessions, saved_at) = sessions(db)?;
    let by_id: HashMap<String, usize> = sessions
        .iter()
        .enumerate()
        .map(|(i, s)| (s.id.clone(), i))
        .collect();
    let conn = db.conn();

    let mut st =
        conn.prepare("SELECT session_id, date, focused_s FROM session_days ORDER BY date")?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        if let Some(&i) = r.get_ref(0)?.as_str().ok().and_then(|id| by_id.get(id)) {
            sessions[i].days.push((r.get(1)?, r.get(2)?));
        }
    }

    let mut st = conn.prepare(
        "SELECT session_id, started_at, ended_at, ended_by FROM runs ORDER BY started_at, id",
    )?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        if let Some(&i) = r.get_ref(0)?.as_str().ok().and_then(|id| by_id.get(id)) {
            sessions[i].runs.push((r.get(1)?, r.get(2)?, r.get(3)?));
        }
    }

    let mut st = conn.prepare(
        "SELECT session_id, rule_id, at, response, responded_at FROM blocks ORDER BY at, id",
    )?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        if let Some(&i) = r.get_ref(0)?.as_str().ok().and_then(|id| by_id.get(id)) {
            sessions[i].blocks.push(StatsBlock {
                rule_id: r.get(1)?,
                at: r.get(2)?,
                response: r.get(3)?,
                responded_at: r.get(4)?,
            });
        }
    }

    for s in &mut sessions {
        if s.days.is_empty() {
            let span = Span {
                started_at: s.started_at,
                ended_at: s.started_at + s.focused_s * 1000,
            };
            s.days =
                engine::seconds_by_day(&[span], s.focused_s, s.started_at, &|ms| db.date_of(ms))
                    .into_iter()
                    .map(|(day, secs)| (streak::date_key(day), secs))
                    .collect();
        }
        if s.open {
            let spent = s.started_at + (s.focused_s + s.idle_s + s.distracted_s) * 1000;
            let last_run = s.runs.iter().map(|r| r.1).max().unwrap_or(s.started_at);
            s.ended_at = saved_at.unwrap_or(s.started_at).max(spent).max(last_run);
        }
    }

    Ok(StatsData {
        now,
        today: streak::date_key(db.date_of(now)),
        sections: sections(db)?,
        subjects: subjects(db)?,
        rules: rules(db)?,
        sessions,
        daily: daily(db, now)?,
    })
}

// The 600 below is `growth::MIN_SESSION_S`.
const _: () = assert!(growth::MIN_SESSION_S == 600);

/// The counted sessions, with no days, runs or blocks yet, and when the open one was last saved
/// (each tick stamps its row's `updated_at`).
fn sessions(db: &Db) -> Result<(Vec<StatsSession>, Option<i64>)> {
    let mut st = db.conn().prepare(
        "SELECT id, COALESCE(subject_id, ''), source, status = 'open', started_at,
           COALESCE(ended_at, started_at + focused_s * 1000), focused_s, idle_s, distracted_s, updated_at
         FROM sessions
         WHERE deleted_at IS NULL
           AND (status = 'planted' OR (status = 'open' AND source = 'manual' AND focused_s >= 600))
         ORDER BY started_at, id",
    )?;
    let mut saved_at = None;
    let mut out = Vec::new();
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        let source: Option<String> = r.get(2)?;
        let open = r.get(3)?;
        if open {
            saved_at = Some(r.get(9)?);
        }
        out.push(StatsSession {
            id: r.get(0)?,
            subject_id: r.get(1)?,
            source: source
                .as_deref()
                .and_then(Source::parse)
                .unwrap_or(Source::Manual),
            open,
            started_at: r.get(4)?,
            ended_at: r.get(5)?,
            focused_s: r.get(6)?,
            idle_s: r.get(7)?,
            distracted_s: r.get(8)?,
            days: Vec::new(),
            runs: Vec::new(),
            blocks: Vec::new(),
        });
    }
    Ok((out, saved_at))
}

/// Every section in its order, deleted ones last.
fn sections(db: &Db) -> Result<Vec<StatsSection>> {
    let mut st = db.conn().prepare(
        "SELECT id, name, sort, deleted_at IS NOT NULL AS gone FROM sections ORDER BY gone, sort, id",
    )?;
    let rows = st
        .query_map([], |r| {
            Ok(StatsSection {
                id: r.get(0)?,
                name: r.get(1)?,
                sort: r.get(2)?,
                deleted: r.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

/// Every subject by its place in its own section, deleted ones last.
fn subjects(db: &Db) -> Result<Vec<StatsSubject>> {
    let mut st = db.conn().prepare(
        "SELECT id, section_id, name, color, sort, archived <> 0, deleted_at IS NOT NULL AS gone, points
         FROM subjects ORDER BY gone, sort, id",
    )?;
    let rows = st
        .query_map([], |r| {
            Ok(StatsSubject {
                id: r.get(0)?,
                section_id: r.get(1)?,
                name: r.get(2)?,
                color: r.get(3)?,
                sort: r.get(4)?,
                archived: r.get(5)?,
                deleted: r.get(6)?,
                points: r.get(7)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

/// Every block rule in rule order, deleted ones last. A rule since changed to another kind is
/// kept while a blocked attempt points to it, so the attempt has a label.
fn rules(db: &Db) -> Result<Vec<StatsRule>> {
    let mut st = db.conn().prepare(
        "SELECT id, label, deleted_at IS NOT NULL AS gone FROM rules
         WHERE kind = 'block' OR id IN (SELECT rule_id FROM blocks)
         ORDER BY gone, sort, id",
    )?;
    let rows = st
        .query_map([], |r| {
            Ok(StatsRule {
                id: r.get(0)?,
                label: r.get(1)?,
                deleted: r.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

/// The `daily` rows, as `get_garden` would leave them, with nothing written: a past day with no
/// row yet has the goal of its weekday now, and a missed day the streak spends a freeze on has
/// it. So the streak here is the garden's, however long the garden has not been read.
fn daily(db: &Db, now: i64) -> Result<Vec<StatsDay>> {
    let mut days = db::all_days(db.conn())?;
    let today = db.date_of(now);
    let goals = db::goals_of(db.conn())?;
    for date in streak::unrowed(&days, today) {
        days.insert(
            date,
            streak::Day {
                focused_s: 0,
                goal_s: goals[streak::weekday(date)] * 60,
                streak_day: false,
                freeze_used: false,
            },
        );
    }
    for date in streak::walk(&days, &goals, today).freezes {
        if let Some(day) = days.get_mut(&date) {
            day.freeze_used = true;
        }
    }
    if let std::collections::btree_map::Entry::Vacant(e) = days.entry(today) {
        let t = db.today(now)?;
        e.insert(streak::Day {
            focused_s: t.focused_s,
            goal_s: t.goal_s,
            streak_day: t.streak_day,
            freeze_used: false,
        });
    }
    Ok(days
        .into_iter()
        .map(|(date, d)| StatsDay {
            date: streak::date_key(date),
            focused_s: d.focused_s,
            goal_s: d.goal_s,
            streak_day: d.streak_day,
            freeze_used: d.freeze_used,
        })
        .collect())
}

/// `stats.term` as kept: a real date written `YYYY-MM-DD`, not after `today`, or "" for none.
pub fn parse_term(value: &str, today: NaiveDate) -> Option<String> {
    if value.is_empty() {
        return Some(String::new());
    }
    // Digits only: chrono alone would also read a sign or a space in the year.
    if value.bytes().any(|b| !b.is_ascii_digit() && b != b'-') {
        return None;
    }
    let date = streak::parse_date(value)?;
    (date <= today && streak::date_key(date) == value).then(|| value.to_string())
}

/// The whole dataset as JSON: `{ app, schema, exportedAt, tables: { name: [{ column: value }] } }`.
pub fn export(db: &Db, now: i64) -> Result<Vec<u8>> {
    let conn = db.conn();
    let schema: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    // SQLite keeps names that start with sqlite_ for its own tables.
    let names: Vec<String> = conn
        .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
             ORDER BY name",
        )?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut tables = Map::new();
    for name in names {
        let mut st = conn.prepare(&format!("SELECT * FROM \"{}\"", name.replace('"', "\"\"")))?;
        let columns: Vec<String> = st.column_names().map(str::to_string).collect();
        let mut list = Vec::new();
        let mut rows = st.query([])?;
        while let Some(r) = rows.next()? {
            let mut row = Map::new();
            for (i, column) in columns.iter().enumerate() {
                let value = match r.get_ref(i)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(n) => n.into(),
                    ValueRef::Real(x) => x.into(),
                    // No column holds a blob; one would be kept as text.
                    ValueRef::Text(b) | ValueRef::Blob(b) => {
                        String::from_utf8_lossy(b).into_owned().into()
                    }
                };
                row.insert(column.clone(), value);
            }
            list.push(Value::Object(row));
        }
        tables.insert(name, Value::Array(list));
    }
    let all = json!({ "app": "tilth", "schema": schema, "exportedAt": now, "tables": tables });
    serde_json::to_vec(&all)
        .map_err(|e| DbError(format!("The garden could not be exported ({e}).")))
}

pub fn export_name(date: NaiveDate) -> String {
    format!("tilth-export-{}.json", streak::date_key(date))
}

/// Whether `name` is `tilth-`, then one or more of a-z, 0-9 and `-`, then `.csv`. No folder, no
/// other dot and no capital can pass, so it names one file in the folder it is saved to.
fn is_csv_name(name: &str) -> bool {
    name.strip_prefix("tilth-")
        .and_then(|rest| rest.strip_suffix(".csv"))
        .is_some_and(|stem| {
            !stem.is_empty()
                && stem
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

/// A CSV file's bytes: a UTF-8 byte order mark (one, should `text` carry its own), then `text`.
/// Refuses a name that is not a bare `tilth-*.csv`.
pub fn csv_file(name: &str, text: &str) -> Result<Vec<u8>> {
    if !is_csv_name(name) {
        return Err(DbError(BAD_FILE_NAME.to_string()));
    }
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    Ok(format!("\u{FEFF}{text}").into_bytes())
}

/// The first of `folders` that is there.
pub fn first_folder(folders: impl IntoIterator<Item = Option<PathBuf>>) -> Result<PathBuf> {
    folders
        .into_iter()
        .flatten()
        .find(|dir| dir.is_dir())
        .ok_or_else(|| DbError(NO_FOLDER.to_string()))
}

fn not_saved(e: std::io::Error) -> DbError {
    DbError(format!("The file could not be saved ({e})."))
}

/// Saves `bytes` as a new file `name` in `dir`, or as "name (2).ext", "name (3).ext" and on when
/// that is taken. Returns its path. A file that could not be written whole is removed.
pub fn save_new(dir: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf> {
    // Synced, so a full disk is reported here and not lost at close.
    save_with(dir, name, |file| {
        file.write_all(bytes)?;
        file.sync_all()
    })
}

/// `save_new` with the writing given, so a test can have it fail partway.
fn save_with(
    dir: &Path,
    name: &str,
    write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>,
) -> Result<PathBuf> {
    let (stem, ext) = name.rsplit_once('.').unwrap_or((name, ""));
    let mut path = dir.join(name);
    let mut n = 1;
    let mut file = loop {
        match std::fs::File::create_new(&path) {
            Ok(file) => break file,
            // Windows says "access is denied", not "already exists", when the name is a folder's.
            Err(e)
                if e.kind() == ErrorKind::AlreadyExists
                    || (e.kind() == ErrorKind::PermissionDenied && path.is_dir()) =>
            {
                n += 1;
                path = dir.join(format!("{stem} ({n}).{ext}"));
            }
            Err(e) => return Err(not_saved(e)),
        }
    };
    if let Err(e) = write(&mut file) {
        drop(file);
        let _ = std::fs::remove_file(&path);
        return Err(not_saved(e));
    }
    Ok(path)
}

#[cfg(test)]
#[path = "stats_tests.rs"]
mod tests;
