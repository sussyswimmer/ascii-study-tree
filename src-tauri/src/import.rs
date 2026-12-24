//! Reading back the file that `stats::export` makes (CLAUDE.md 2.11 "Import").
//!
//! The file is untrusted. Nothing in it is ever put into SQL: tables and columns are named by the
//! schema that this Tilth's own migrations make, and every value is bound. Nothing of it reaches
//! the garden's own file: `Export::build` makes a whole new database, which the caller swaps in.
//!
//! Rules `[DEFAULT, 2026-12-23]`:
//! - At most `MAX_BYTES` of text and `MAX_ROWS` rows, counted while reading.
//! - `app` is "tilth", and `schema` is one this Tilth knows. The tables and their columns must be
//!   exactly those of that schema, which the migrations up to it make; the rest of the migrations
//!   then bring the rows up.
//! - A value is a whole number, text or null, as its column's type says; the schema's NOT NULL,
//!   CHECK, UNIQUE and foreign keys all hold; ids are never empty; and numbers stay in the range
//!   their column can mean (`range`), so nothing is made to draw or count for ever.
//! - Names, colours, rules and settings pass the checks they pass when typed in. A plant is a
//!   species in the catalogue, and slots run 0 to n-1. Dates are real. A closed session has an end.
//! - Last, the new garden is opened as a launch opens it, and everything the window asks for is
//!   read once. A file that fails any of this is refused whole.
//! - Not taken from the file: the device's own settings (`is_device_setting`), and when the
//!   garden was last seen.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashSet};
use std::fmt;

use chrono::NaiveDate;
use rusqlite::types::{Assign, ToSql};
use rusqlite::{Connection, params, params_from_iter};
use serde::de::{DeserializeSeed, Error as _, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};

use crate::db::{self, DEVICE_KEY, Db, DbError, Result, SCHEMA, TOUR_KEY};
use crate::plants::{self, Rarity};
use crate::{seen, stats, streak};

/// The most text an import holds, in bytes. Five busy years export to about a third of it.
pub const MAX_BYTES: usize = 64 * 1024 * 1024;
/// The most rows, over all tables.
pub const MAX_ROWS: usize = 1_000_000;
/// The most values in one row: more than any table has columns.
const MAX_CELLS: usize = 64;
/// The latest moment a row may name: the end of the year 9999, Unix ms.
const TIME_MAX: i64 = 253_402_300_799_999;
/// The longest a session can have gone on, in seconds: ten years.
const SPAN_MAX_S: i64 = 3650 * 86_400;

pub const TOO_BIG: &str = "That file is too big for Tilth.";
pub const NOT_EXPORT: &str = "That is not a Tilth export.";
pub const NEWER: &str = "That file is from a newer Tilth. Update Tilth first.";
pub const NOT_WHOLE: &str = "That file does not hold a whole garden.";

/// A row that breaks the schema, in a table of the schema.
fn bad_row(table: &str) -> DbError {
    DbError(format!("Tilth can't use a row of {table} in that file."))
}

/// What `check_import` returns.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    /// The local date it was exported, `YYYY-MM-DD`.
    pub exported_on: String,
    /// Subjects not removed, archived ones included.
    pub subjects: i64,
    /// Planted sessions.
    pub sessions: i64,
    /// All counted focused time.
    pub focused_s: i64,
}

/// One value of a row.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Value {
    Null,
    Int(i64),
    Text(String),
}

impl ToSql for Value {
    fn to_sql(&self, a: Assign<'_>) -> rusqlite::Result<()> {
        match self {
            Value::Null => a.assign_null(),
            Value::Int(n) => a.assign_int(*n),
            Value::Text(t) => t.to_sql(a),
        }
    }
}

impl<'de> Deserialize<'de> for Value {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Value, D::Error> {
        struct One;
        impl<'de> Visitor<'de> for One {
            type Value = Value;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a whole number, text or null")
            }
            fn visit_unit<E>(self) -> std::result::Result<Value, E> {
                Ok(Value::Null)
            }
            fn visit_i64<E>(self, n: i64) -> std::result::Result<Value, E> {
                Ok(Value::Int(n))
            }
            fn visit_u64<E: serde::de::Error>(self, n: u64) -> std::result::Result<Value, E> {
                i64::try_from(n).map(Value::Int).map_err(E::custom)
            }
            fn visit_str<E>(self, t: &str) -> std::result::Result<Value, E> {
                Ok(Value::Text(t.to_string()))
            }
            fn visit_string<E>(self, t: String) -> std::result::Result<Value, E> {
                Ok(Value::Text(t))
            }
        }
        d.deserialize_any(One)
    }
}

/// A row: its values by column.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
struct Row(Vec<(String, Value)>);

impl Row {
    fn get(&self, column: &str) -> Option<&Value> {
        self.0.iter().find(|(c, _)| c == column).map(|(_, v)| v)
    }

    /// A whole number, or None for null or no such column.
    fn int(&self, column: &str) -> Option<i64> {
        match self.get(column) {
            Some(Value::Int(n)) => Some(*n),
            _ => None,
        }
    }

    fn text(&self, column: &str) -> Option<&str> {
        match self.get(column) {
            Some(Value::Text(t)) => Some(t),
            _ => None,
        }
    }
}

impl<'de> Deserialize<'de> for Row {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Row, D::Error> {
        struct Cells;
        impl<'de> Visitor<'de> for Cells {
            type Value = Row;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a row")
            }
            fn visit_map<A: MapAccess<'de>>(
                self,
                mut map: A,
            ) -> std::result::Result<Row, A::Error> {
                let mut cells = Vec::new();
                while let Some(cell) = map.next_entry()? {
                    if cells.len() == MAX_CELLS {
                        return Err(A::Error::custom("too many values in a row"));
                    }
                    cells.push(cell);
                }
                Ok(Row(cells))
            }
        }
        d.deserialize_map(Cells)
    }
}

type Tables = BTreeMap<String, Vec<Row>>;

/// What the reader has seen so far: how many rows, and the table it is in, for the message when
/// one of its rows cannot be read.
#[derive(Default)]
struct Progress {
    rows: Cell<usize>,
    table: RefCell<Option<String>>,
}

/// Reads `tables`, counting rows as they come.
struct TablesSeed<'p>(&'p Progress);

impl<'de> DeserializeSeed<'de> for TablesSeed<'_> {
    type Value = Tables;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> std::result::Result<Tables, D::Error> {
        d.deserialize_map(self)
    }
}

impl<'de> Visitor<'de> for TablesSeed<'_> {
    type Value = Tables;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("tables")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> std::result::Result<Tables, A::Error> {
        let mut tables = Tables::new();
        while let Some(name) = map.next_key::<String>()? {
            *self.0.table.borrow_mut() = Some(name.clone());
            let rows = map.next_value_seed(RowsSeed(self.0))?;
            *self.0.table.borrow_mut() = None;
            if tables.insert(name, rows).is_some() {
                return Err(A::Error::custom("a table is there twice"));
            }
        }
        Ok(tables)
    }
}

struct RowsSeed<'p>(&'p Progress);

impl<'de> DeserializeSeed<'de> for RowsSeed<'_> {
    type Value = Vec<Row>;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> std::result::Result<Vec<Row>, D::Error> {
        d.deserialize_seq(self)
    }
}

impl<'de> Visitor<'de> for RowsSeed<'_> {
    type Value = Vec<Row>;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a list of rows")
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<Vec<Row>, A::Error> {
        let mut rows = Vec::new();
        while let Some(row) = seq.next_element()? {
            self.0.rows.set(self.0.rows.get() + 1);
            if self.0.rows.get() > MAX_ROWS {
                return Err(A::Error::custom("too many rows"));
            }
            rows.push(row);
        }
        Ok(rows)
    }
}

/// The whole file, for its `tables` alone.
struct FileSeed<'p>(&'p Progress);

impl<'de> DeserializeSeed<'de> for FileSeed<'_> {
    type Value = Tables;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> std::result::Result<Tables, D::Error> {
        d.deserialize_map(self)
    }
}

impl<'de> Visitor<'de> for FileSeed<'_> {
    type Value = Tables;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("an export")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> std::result::Result<Tables, A::Error> {
        let mut tables = None;
        while let Some(key) = map.next_key::<String>()? {
            if key == "tables" {
                tables = Some(map.next_value_seed(TablesSeed(self.0))?);
            } else {
                map.next_value::<IgnoredAny>()?;
            }
        }
        tables.ok_or_else(|| A::Error::custom("no tables"))
    }
}

/// Everything about the file but its rows. A key given twice is refused.
#[derive(Deserialize)]
struct Head {
    app: String,
    schema: i64,
    #[serde(rename = "exportedAt")]
    exported_at: i64,
    #[allow(dead_code)]
    tables: IgnoredAny,
}

/// An export read, its rows not yet checked.
pub struct Export {
    schema: i64,
    exported_at: i64,
    tables: Tables,
}

/// Reads an export's text.
pub fn read(text: &str) -> Result<Export> {
    if text.len() > MAX_BYTES {
        return db::fail(TOO_BIG);
    }
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    // What it is comes first, so a newer Tilth's file is told as that, whatever its rows hold.
    let head: Head = match serde_json::from_str(text) {
        Ok(head) => head,
        Err(_) => return db::fail(NOT_EXPORT),
    };
    if head.app != "tilth" || head.schema < 1 || !(0..=TIME_MAX).contains(&head.exported_at) {
        return db::fail(NOT_EXPORT);
    }
    if head.schema > SCHEMA {
        return db::fail(NEWER);
    }
    let progress = Progress::default();
    let mut json = serde_json::Deserializer::from_str(text);
    let tables = match FileSeed(&progress).deserialize(&mut json) {
        Ok(tables) => tables,
        Err(_) if progress.rows.get() > MAX_ROWS => return db::fail(TOO_BIG),
        Err(_) => {
            // Named only when it is a table of ours: no text of the file is repeated.
            let table = progress.table.into_inner();
            let known = columns_at(head.schema)?;
            return Err(match table {
                Some(t) if known.contains_key(&t) => bad_row(&t),
                _ => DbError(NOT_WHOLE.to_string()),
            });
        }
    };
    Ok(Export {
        schema: head.schema,
        exported_at: head.exported_at,
        tables,
    })
}

/// A column as the schema declares it.
struct Column {
    name: String,
    text: bool,
    /// NOT NULL, or part of the primary key, which SQLite would let be null.
    needed: bool,
    key: bool,
}

type Schema = BTreeMap<String, Vec<Column>>;

/// The tables of schema `version` and their columns, as the migrations up to it make them.
fn columns_at(version: i64) -> Result<Schema> {
    let mut conn = Connection::open_in_memory()?;
    db::migrate_to(&mut conn, version)?;
    columns_of(&conn)
}

fn columns_of(conn: &Connection) -> Result<Schema> {
    let mut st = conn.prepare(
        "SELECT t.name, c.name, c.type, c.\"notnull\", c.pk
         FROM sqlite_master t, pragma_table_info(t.name) c
         WHERE t.type = 'table' AND t.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY t.name, c.cid",
    )?;
    let mut schema = Schema::new();
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        let key = r.get::<_, i64>(4)? > 0;
        let column = Column {
            name: r.get(1)?,
            text: r.get::<_, String>(2)? == "TEXT",
            needed: key || r.get(3)?,
            key,
        };
        schema.entry(r.get(0)?).or_default().push(column);
    }
    Ok(schema)
}

/// The numbers a column can mean. Shared by name across tables; the twin is `RANGES` in
/// `src/state/import-rules.ts`.
fn range(column: &str) -> (i64, i64) {
    match column {
        "at" | "started_at" | "ended_at" | "last_study_at" | "planted_at" | "responded_at"
        | "updated_at" | "deleted_at" => (0, TIME_MAX),
        "focused_s" | "idle_s" | "distracted_s" | "longest_run_s" => (0, SPAN_MAX_S),
        "goal_s" => (0, 86_400),
        "points" | "total_points" => (0, 100_000_000),
        "archived" | "enabled" | "streak_day" | "freeze_used" => (0, 1),
        "sort" | "slot" => (0, 1_000_000_000),
        "seed" => (0, u32::MAX as i64),
        // What JavaScript holds exactly.
        _ => (-9_007_199_254_740_991, 9_007_199_254_740_991),
    }
}

/// Whether a value fits its column.
fn fits(value: &Value, column: &Column) -> bool {
    match value {
        Value::Null => !column.needed,
        Value::Int(n) => {
            let (low, high) = range(&column.name);
            !column.text && (low..=high).contains(n)
        }
        Value::Text(t) => column.text && !(column.key && t.is_empty()),
    }
}

/// Whether a date is real and written as the garden writes it, from 1970 on.
fn is_date(text: &str) -> bool {
    streak::parse_date(text).is_some_and(|d| {
        streak::date_key(d) == text && text >= "1970-01-01" && text.as_bytes()[4] == b'-'
    })
}

/// Whether a row's end lies within ten years of its start (either way: a clock can be set back).
fn near(row: &Row) -> bool {
    match (row.int("started_at"), row.int("ended_at")) {
        (Some(a), Some(b)) => (b - a).abs() <= SPAN_MAX_S * 1000,
        _ => true,
    }
}

/// What a row must hold beyond its columns' types: whatever the garden checks when it writes one,
/// where reading it back would otherwise fail or run away.
fn makes_sense(table: &str, row: &Row) -> bool {
    let clean = |name: &str| db::clean_name(name).is_ok_and(|kept| kept == name);
    match table {
        "sections" => row.text("name").is_some_and(clean),
        "subjects" => {
            row.text("name").is_some_and(clean)
                && row
                    .text("color")
                    .is_some_and(|c| db::clean_color(c).is_ok_and(|kept| kept == c))
        }
        "rules" => {
            let text = |column| row.text(column).unwrap_or_default();
            db::is_rule(
                text("kind"),
                text("match_on"),
                text("pattern"),
                text("label"),
                row.text("flag"),
            ) && (row.text("kind") != Some("map") || row.text("subject_id").is_some())
        }
        "sessions" => {
            row.text("source").is_some()
                && (row.text("status") == Some("open") || row.int("ended_at").is_some())
                && near(row)
        }
        "runs" => near(row),
        "plants" => {
            let species = row.text("species").unwrap_or_default();
            let known = &plants::species_catalog().species;
            row.text("rarity").and_then(Rarity::parse).is_some()
                && known.iter().any(|s| s.id == species)
        }
        "unlocks" => row.text("kind").is_some(),
        "daily" | "session_days" => row.text("date").is_some_and(is_date),
        "settings" => {
            let key = row.text("key").unwrap_or_default();
            let value = row.text("value").unwrap_or_default();
            // One of a device's own is not taken, so what it holds is no matter. A term may have
            // begun where the file comes from and not here yet.
            db::setting_fits(key, value)
                && (is_device_setting(key)
                    || db::clean_setting(key, value, NaiveDate::MAX)
                        .is_ok_and(|kept| kept == value))
        }
        _ => true,
    }
}

/// What only a table's rows together can break.
fn hold_together(table: &str, rows: &[Row]) -> bool {
    match table {
        "tree" => rows.len() <= 1,
        "settings" => rows.len() as i64 <= db::SETTINGS_MAX,
        "plants" => {
            let slots: HashSet<i64> = rows.iter().filter_map(|r| r.int("slot")).collect();
            // Migration 004 refuses a session's second plant; a file from before it is told here.
            let sessions: Vec<&str> = rows.iter().filter_map(|r| r.text("session_id")).collect();
            slots.len() == rows.len()
                && slots.iter().all(|s| *s < rows.len() as i64)
                && sessions.iter().collect::<HashSet<_>>().len() == sessions.len()
        }
        // As is something found twice.
        "unlocks" => {
            let found: HashSet<_> = rows
                .iter()
                .map(|r| (r.text("kind"), r.text("ref")))
                .collect();
            found.len() == rows.len()
        }
        _ => true,
    }
}

/// A setting that belongs to this computer and stays when a garden is imported: its id, its
/// hotkeys, whether its widget shows, what it has already told the person at it (the tour, the
/// tray), the last day it looked at the streak, and whether macOS ever let it read titles.
fn is_device_setting(key: &str) -> bool {
    let own = [
        DEVICE_KEY,
        TOUR_KEY,
        "widget.on",
        "close.told",
        "notify.streak.day",
        db::TITLES_KEY,
    ];
    own.contains(&key) || key.starts_with("hotkey.")
}

impl Export {
    /// The garden this file holds, made in `conn`, an empty database, and opened as `device`'s.
    /// It has been read through once, so what the window asks for next will not fail.
    pub fn build(&self, mut conn: Connection, device: &str, now: i64) -> Result<Db> {
        // The rows come in the alphabet's order of tables; foreign keys are checked at the end.
        conn.pragma_update(None, "foreign_keys", "OFF")?;
        db::migrate_to(&mut conn, self.schema)?;
        let schema = columns_of(&conn)?;
        if !schema.keys().eq(self.tables.keys()) {
            return db::fail(NOT_WHOLE);
        }
        let tx = conn.transaction()?;
        for (table, columns) in &schema {
            let rows = &self.tables[table];
            if !hold_together(table, rows) {
                return Err(bad_row(table));
            }
            let names: Vec<String> = columns.iter().map(|c| format!("\"{}\"", c.name)).collect();
            let marks = vec!["?"; columns.len()].join(", ");
            let mut insert = tx.prepare(&format!(
                "INSERT INTO \"{table}\" ({}) VALUES ({marks})",
                names.join(", ")
            ))?;
            for row in rows {
                let values: Option<Vec<&Value>> = columns
                    .iter()
                    .map(|c| row.get(&c.name).filter(|v| fits(v, c)))
                    .collect();
                // As many values as columns, each column among them: nothing is there twice.
                let values = values
                    .filter(|v| v.len() == row.0.len() && makes_sense(table, row))
                    .ok_or_else(|| bad_row(table))?;
                insert.execute(params_from_iter(values)).map_err(|e| {
                    match e.sqlite_error_code() {
                        Some(rusqlite::ErrorCode::ConstraintViolation) => bad_row(table),
                        _ => e.into(),
                    }
                })?;
            }
        }
        // This device's own, and no word of when the garden was seen elsewhere.
        let keys: Vec<String> = tx
            .prepare("SELECT key FROM settings")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for key in keys.iter().filter(|k| is_device_setting(k)) {
            tx.execute("DELETE FROM settings WHERE key = ?1", [key])?;
        }
        tx.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
            params![DEVICE_KEY, device, now],
        )?;
        tx.execute("DELETE FROM events WHERE type = ?1", [seen::SEEN])?;
        tx.commit()?;
        // A row that points to one that is not there: its table comes with it.
        let broken: Option<String> = conn
            .prepare("SELECT \"table\" FROM pragma_foreign_key_check LIMIT 1")?
            .query_map([], |r| r.get(0))?
            .next()
            .transpose()?;
        if let Some(table) = broken {
            return Err(bad_row(&table));
        }
        let mut db = Db::init(conn, now)?;
        let sound: String = db
            .conn()
            .query_row("PRAGMA integrity_check(1)", [], |r| r.get(0))?;
        if sound != "ok" {
            return db::fail(NOT_WHOLE);
        }
        db.close_open_sessions(now)?;
        read_through(&mut db, now).map_err(|_| DbError(NOT_WHOLE.to_string()))?;
        Ok(db)
    }

    /// Checks the whole file and says what is in it, changing nothing.
    pub fn check(&self, now: i64) -> Result<Summary> {
        let db = self.build(Connection::open_in_memory()?, "import", now)?;
        let count = |sql: &str| db.conn().query_row(sql, [], |r| r.get::<_, i64>(0));
        Ok(Summary {
            exported_on: streak::date_key(db.date_of(self.exported_at)),
            subjects: count("SELECT COUNT(*) FROM subjects WHERE deleted_at IS NULL")?,
            sessions: count(
                "SELECT COUNT(*) FROM sessions WHERE status = 'planted' AND deleted_at IS NULL",
            )?,
            focused_s: count("SELECT COALESCE(SUM(focused_s), 0) FROM daily")?,
        })
    }
}

/// Reads all that the window reads on opening, and what its panels ask for.
fn read_through(db: &mut Db, now: i64) -> Result<()> {
    db.get_garden(None, now)?;
    db.list_rules()?;
    db.list_inbox()?;
    db.list_trash(now)?;
    stats::read(db, now)?;
    Ok(())
}

/// Gives the garden in `new` this device's own settings from the one it replaces, and marks it
/// seen, so no what's-new card tells of it.
pub fn settle_in(new: &mut Db, old: &Db, now: i64) -> Result<()> {
    for (key, value) in old.settings()? {
        if is_device_setting(&key) {
            new.conn().execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value, now],
            )?;
        }
    }
    seen::mark(new, now)
}

#[cfg(test)]
#[path = "import_tests.rs"]
mod tests;
