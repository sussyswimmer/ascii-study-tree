//! Opening the garden's file at launch, its backups, and what to do when it will not open
//! (CLAUDE.md 2.11 "Backups", "Recovery").
//!
//! Rules `[DEFAULT, 2026-12-23]`:
//! - Files, all in the app data folder: the garden `tilth.db` (SQLite in WAL mode, so with a
//!   `-wal` and a `-shm` beside it while it is open); `backups/tilth-<why>-<YYYY-MM-DD>-<Unix
//!   ms>.db`, `why` being `daily`, `migration` or `import`; `tilth-damaged-<YYYY-MM-DD>-<Unix
//!   ms>.db`, a file that would not open, set aside with its `-wal` and `-shm` and never
//!   deleted; and `tilth-incoming.db`, a new garden being made (an import, or a backup being
//!   restored), which a launch clears away.
//! - A backup is `VACUUM INTO` a temporary name, synced, then renamed, so a file with a backup's
//!   name is always whole. Reading every page, it fails on a damaged garden rather than copy it.
//!   The newest 7 daily ones and the last 3 of each other kind are kept. Pruning only ever
//!   touches files named as above, of the kind just made.
//! - An import makes the new garden's own daily backup at once, in the place of that day's, whose
//!   garden the import's backup holds as it last was. So recovery offers the garden the user
//!   chose, not the one it replaced.
//! - At launch the file is checked (`PRAGMA quick_check`) before anything is written to it. A
//!   daily backup that fails, or the one before a migration, is reported and the garden opens
//!   all the same (each migration is one transaction); one before an import stops the import.
//! - A garden file that is missing or empty while there are backups, or a file set aside, was
//!   not a first launch: that is a garden that cannot be opened, never a silent new one. So a
//!   crash halfway through a recovery asks again.
//! - `recover` first tries to open the file once more, whatever was asked: a file another
//!   program held for a moment needs neither a backup nor a new garden.
//! - A fault that is not in the file (another program holds it, the disk is full, Tilth may not
//!   write there: `PASSING`) sets nothing aside: the garden is whole, and newer than any backup.
//!   No backup is on offer then (`Trouble::Busy`), and `recover` fails with the reason for as
//!   long as it lasts; `again` only tries to open the file once more. A
//!   disk that cannot read the file is a fault in it.
//! - A garden from a newer Tilth is never touched, and has no backup on offer.
//! - A new file is swapped in by one rename, once both files are whole in themselves
//!   (`Db::to_one_file`: no `-wal` is left for SQLite to lay over the wrong file), so a crash at
//!   any point leaves one garden or the other.

use std::path::{Path, PathBuf};

use chrono::NaiveDate;
use rusqlite::config::DbConfig;
use rusqlite::{Connection, ErrorCode, OpenFlags, ffi};
use serde::Serialize;

use crate::db::{self, Db, SCHEMA, local_date};
use crate::streak::{date_key, parse_date};

/// The garden's file, in the app data folder.
pub const DB_FILE: &str = "tilth.db";
const FOLDER: &str = "backups";
const INCOMING: &str = "tilth-incoming.db";
const DAMAGED: &str = "tilth-damaged-";
/// What SQLite keeps beside a database.
const SIDES: [&str; 3] = ["-wal", "-shm", "-journal"];

/// The error of every data command while the garden cannot be opened.
pub const SHUT: &str = "The garden is not open.";
pub const NOT_SHUT: &str = "The garden is open.";
pub const NO_BACKUP: &str = "There is no backup to restore.";
pub const BAD_CHOICE: &str = "Unknown action.";
pub const NEWER: &str = "This garden was made by a newer Tilth. Update Tilth to open it.";
const GONE: &str = "The garden's file is missing.";
const EMPTY: &str = "The garden's file is empty.";
const NOT_ALLOWED: &str = "Tilth is not allowed to change the garden's file.";
const DAMAGE: &str = "The garden's file is damaged.";
const HELD: &str = "Another program is using the garden's file.";
const FULL: &str = "The disk is full.";
const BAD_DISK: &str = "The disk could not be read or written.";

/// Faults that are not in the garden's file: the code, how SQLite words it (`sqlite3_errstr`; all
/// that is left of the code in a `DbError`), and how Tilth does.
const PASSING: [(ErrorCode, &str, &str); 7] = [
    (ErrorCode::DatabaseBusy, "database is locked", HELD),
    (ErrorCode::DatabaseLocked, "database table is locked", HELD),
    (
        ErrorCode::FileLockingProtocolFailed,
        "locking protocol",
        HELD,
    ),
    (ErrorCode::DiskFull, "database or disk is full", FULL),
    (ErrorCode::SystemIoFailure, "disk I/O error", BAD_DISK),
    (
        ErrorCode::CannotOpen,
        "unable to open database file",
        NOT_ALLOWED,
    ),
    (
        ErrorCode::ReadOnly,
        "attempt to write a readonly database",
        NOT_ALLOWED,
    ),
];

/// Why a backup was made.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    Daily,
    Migration,
    Import,
}

impl Why {
    const ALL: [Why; 3] = [Why::Daily, Why::Migration, Why::Import];

    fn name(self) -> &'static str {
        match self {
            Why::Daily => "daily",
            Why::Migration => "migration",
            Why::Import => "import",
        }
    }

    /// How many are kept.
    fn keep(self) -> usize {
        match self {
            Why::Daily => 7,
            Why::Migration | Why::Import => 3,
        }
    }
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Trouble {
    /// Damaged, missing or empty.
    Damaged,
    /// The file itself is not at fault (`PASSING`), so it stays where it is until it opens.
    Busy,
    /// Made by a newer Tilth.
    Newer,
}

/// What `get_recovery` returns while the garden cannot be opened.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct Recovery {
    pub kind: Trouble,
    /// Why, in plain words: one sentence.
    pub reason: String,
    /// The newest backup that opens.
    pub backup: Option<BackupDate>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct BackupDate {
    /// The local date it was made, `YYYY-MM-DD`.
    pub date: String,
}

/// A backup file, as its name tells it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Backup {
    path: PathBuf,
    why: Why,
    date: NaiveDate,
    at: i64,
}

/// `path` with `side` after its whole name.
fn beside(path: &Path, side: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(side);
    PathBuf::from(name)
}

/// Makes a rename in `dir` last through a power cut. Windows keeps its own journal of names and
/// cannot open a folder this way.
fn sync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Err(e) = std::fs::File::open(dir).and_then(|d| d.sync_all()) {
        eprintln!("tilth: the folder could not be synced: {e}");
    }
    #[cfg(not(unix))]
    let _ = dir;
}

/// Syncs a file's bytes. Opened to write, which Windows asks for.
fn sync_file(path: &Path) -> std::io::Result<()> {
    std::fs::OpenOptions::new()
        .write(true)
        .open(path)?
        .sync_all()
}

/// The date and the Unix ms at the end of a name: `YYYY-MM-DD-<ms>`.
fn parse_stamp(text: &str) -> Option<(NaiveDate, i64)> {
    let date = parse_date(text.get(..10)?)?;
    let ms = text.get(10..)?.strip_prefix('-')?;
    if ms.is_empty() || !ms.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((date, ms.parse().ok()?))
}

fn parse_name(name: &str) -> Option<(Why, NaiveDate, i64)> {
    let rest = name.strip_prefix("tilth-")?.strip_suffix(".db")?;
    Why::ALL.into_iter().find_map(|why| {
        let stamp = rest.strip_prefix(why.name())?.strip_prefix('-')?;
        parse_stamp(stamp).map(|(date, at)| (why, date, at))
    })
}

/// Every backup in `dir`, newest first.
fn backups(dir: &Path) -> Vec<Backup> {
    let mut found: Vec<Backup> = std::fs::read_dir(dir.join(FOLDER))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let (why, date, at) = parse_name(entry.file_name().to_str()?)?;
            Some(Backup {
                path: entry.path(),
                why,
                date,
                at,
            })
        })
        .collect();
    found.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| b.path.cmp(&a.path)));
    found
}

/// The first of `make(at)`, `make(at + 1)` and on that is not taken.
fn free_name(at: i64, make: impl Fn(i64) -> PathBuf) -> PathBuf {
    let mut at = at.max(0);
    loop {
        let path = make(at);
        if !path.exists() {
            return path;
        }
        at += 1;
    }
}

/// Copies the open garden to a new backup, then drops the oldest past what is kept, and any other
/// daily one of the same day. The error is for the log, not for the user.
pub fn make(conn: &Connection, dir: &Path, why: Why, now: i64) -> Result<PathBuf, String> {
    let folder = dir.join(FOLDER);
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let today = local_date(now);
    let part = folder.join("tilth-backup.part");
    remove_db(&part).map_err(|e| e.to_string())?;
    let made = (|| {
        let to = part.to_str().ok_or("the folder's name is not Unicode")?;
        conn.execute("VACUUM INTO ?1", [to])
            .map_err(|e| e.to_string())?;
        // SQLite leaves the syncing of such a copy to the caller.
        sync_file(&part).map_err(|e| e.to_string())?;
        let date = date_key(today);
        let path = free_name(now, |at| {
            folder.join(format!("tilth-{}-{date}-{at}.db", why.name()))
        });
        std::fs::rename(&part, &path).map_err(|e| e.to_string())?;
        Ok(path)
    })();
    let path = match made {
        Ok(path) => path,
        Err(e) => {
            let _ = remove_db(&part);
            return Err(e);
        }
    };
    sync_dir(&folder);
    let (mut others, same_day): (Vec<_>, Vec<_>) = backups(dir)
        .into_iter()
        .filter(|b| b.why == why && b.path != path)
        .partition(|b| why != Why::Daily || b.date != today);
    let past = others.split_off(others.len().min(why.keep() - 1));
    for old in same_day.into_iter().chain(past) {
        if let Err(e) = std::fs::remove_file(&old.path) {
            eprintln!("tilth: an old backup could not be removed: {e}");
        }
    }
    Ok(path)
}

/// Removes a database file made here and what lies beside it. Only ever called on
/// `tilth-incoming.db` and a backup being written.
fn remove_db(path: &Path) -> std::io::Result<()> {
    let sides = SIDES.iter().map(|side| beside(path, side));
    for file in std::iter::once(path.to_path_buf()).chain(sides) {
        match std::fs::remove_file(&file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
    }
    Ok(())
}

/// Where a new garden is made before it takes the garden's place, cleared of any left behind.
pub fn incoming(dir: &Path) -> std::io::Result<PathBuf> {
    let path = dir.join(INCOMING);
    remove_db(&path)?;
    Ok(path)
}

/// Puts `tilth-incoming.db` in the garden's place with one rename. Both must be closed and in
/// one file each (`Db::to_one_file`).
pub fn swap_in(dir: &Path) -> std::io::Result<()> {
    let incoming = dir.join(INCOMING);
    sync_file(&incoming)?;
    std::fs::rename(&incoming, dir.join(DB_FILE))?;
    sync_dir(dir);
    Ok(())
}

/// Whether a garden was kept here before: any backup, or any file set aside.
fn has_history(dir: &Path) -> bool {
    !backups(dir).is_empty()
        || std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().starts_with(DAMAGED))
}

/// Why SQLite could not open or read the file.
fn failed(dir: &Path, e: &rusqlite::Error) -> Recovery {
    // The file's own bytes could not be read: it is as good as damaged.
    let unreadable = [
        ffi::SQLITE_IOERR_READ,
        ffi::SQLITE_IOERR_SHORT_READ,
        ffi::SQLITE_IOERR_DATA,
        ffi::SQLITE_IOERR_CORRUPTFS,
    ];
    let extended = e.sqlite_error().map_or(0, |e| e.extended_code.into());
    let code = e.sqlite_error_code();
    if unreadable.contains(&extended) {
        return damaged(dir, BAD_DISK.to_string());
    }
    if let Some((.., words)) = PASSING.iter().find(|(c, ..)| Some(*c) == code) {
        return passing(words.to_string());
    }
    let reason = match code {
        Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase) => DAMAGE.to_string(),
        _ => format!("The garden's file could not be read ({e})."),
    };
    damaged(dir, reason)
}

/// Why a file that is sound could not be opened, from the database's own message.
fn not_settled(dir: &Path, e: String) -> Recovery {
    match PASSING.iter().find(|(_, said, _)| e.contains(said)) {
        Some((.., words)) => passing(words.to_string()),
        None => damaged(dir, e),
    }
}

/// The garden cannot be opened now, for `reason`, though nothing is wrong with its file.
fn passing(reason: String) -> Recovery {
    Recovery {
        kind: Trouble::Busy,
        reason,
        backup: None,
    }
}

/// The garden cannot be opened, for `reason`, with the newest backup that opens.
fn damaged(dir: &Path, reason: String) -> Recovery {
    Recovery {
        kind: Trouble::Damaged,
        reason,
        backup: newest_that_opens(dir).map(|b| BackupDate {
            date: date_key(b.date),
        }),
    }
}

fn version_of(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row("PRAGMA user_version", [], |r| r.get(0))
}

/// Whether the whole file holds together. The first thing wrong is enough.
fn is_sound(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0))
        .map(|answer| answer == "ok")
}

/// The newest backup this Tilth can open, of any kind. Each is read whole, and none is changed.
fn newest_that_opens(dir: &Path) -> Option<Backup> {
    let opens = |path: &Path| -> rusqlite::Result<bool> {
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let conn = Connection::open_with_flags(path, flags)?;
        Ok((1..=SCHEMA).contains(&version_of(&conn)?)
            && is_sound(&conn)?
            && conn.query_row("SELECT COUNT(*) FROM settings", [], |r| r.get::<_, i64>(0))? > 0)
    };
    backups(dir)
        .into_iter()
        .find(|b| opens(&b.path).unwrap_or(false))
}

/// Checks the garden's file as it stands and gives its schema version (0: nothing in it yet).
/// Copies one with migrations to come to the backups first. Changes nothing the file
/// or its `-wal` holds.
fn check(dir: &Path, path: &Path, now: i64) -> Result<i64, Recovery> {
    let look = || -> rusqlite::Result<(Connection, i64, bool)> {
        let flags = OpenFlags::default() & !OpenFlags::SQLITE_OPEN_CREATE;
        let conn = Connection::open_with_flags(path, flags)?;
        // Closing it folds nothing of its -wal in: a damaged garden is kept as it was found, and a
        // newer one left alone.
        conn.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
        conn.pragma_update(None, "busy_timeout", 5000)?;
        let version = version_of(&conn)?;
        if version > SCHEMA {
            return Ok((conn, version, true));
        }
        let sound = is_sound(&conn)?;
        Ok((conn, version, sound))
    };
    let (conn, version, sound) = look().map_err(|e| failed(dir, &e))?;
    if version > SCHEMA {
        return Err(Recovery {
            kind: Trouble::Newer,
            reason: NEWER.to_string(),
            backup: None,
        });
    }
    if !sound {
        return Err(damaged(dir, DAMAGE.to_string()));
    }
    // SQLite opens a file it may not write all the same, to read.
    if conn.is_readonly("main").unwrap_or(false) {
        return Err(passing(NOT_ALLOWED.to_string()));
    }
    if (1..SCHEMA).contains(&version)
        && let Err(e) = make(&conn, dir, Why::Migration, now)
    {
        eprintln!("tilth: no backup was made before the update: {e}");
    }
    Ok(version)
}

/// Opens the garden's file, or makes a first one, and closes what a quit left open. Whether it
/// is new comes with it.
fn open(dir: &Path, now: i64) -> Result<(Db, bool), Recovery> {
    let path = dir.join(DB_FILE);
    let there = path
        .try_exists()
        .map_err(|e| passing(format!("The garden's file could not be read ({e}).")))?;
    let version = if there { check(dir, &path, now)? } else { 0 };
    if version == 0 && has_history(dir) {
        return Err(damaged(dir, if there { EMPTY } else { GONE }.to_string()));
    }
    let db = settle(&path, now).map_err(|e| not_settled(dir, e))?;
    Ok((db, version == 0))
}

/// Opens a file known to be good (or makes it) as a launch does: a session left open by a quit
/// or a crash ends with the points it had earned, and plants its plant if it counted.
fn settle(path: &Path, now: i64) -> Result<Db, String> {
    let open = || -> db::Result<Db> {
        let mut db = Db::open(path, now)?;
        db.close_open_sessions(now)?;
        Ok(db)
    };
    open().map_err(|e| e.0)
}

/// The launch: opens the garden and makes the day's backup.
pub fn launch(dir: &Path, now: i64) -> Result<Db, Recovery> {
    if let Err(e) = incoming(dir) {
        eprintln!("tilth: a half-made garden could not be cleared away: {e}");
    }
    let (db, new) = open(dir, now)?;
    if !new {
        daily(&db, dir, now);
    }
    Ok(db)
}

/// Makes the day's backup of a garden just opened, if the day has none yet.
fn daily(db: &Db, dir: &Path, now: i64) {
    let today = local_date(now);
    let made = |b: &Backup| b.why == Why::Daily && b.date == today;
    if !backups(dir).iter().any(made)
        && let Err(e) = make(db.conn(), dir, Why::Daily, now)
    {
        eprintln!("tilth: today's backup was not made: {e}");
    }
}

/// Sets the garden's file aside under a name of its own, with what lies beside it. Nothing to do
/// when there is none.
fn set_aside(dir: &Path, now: i64) -> std::io::Result<()> {
    let path = dir.join(DB_FILE);
    let date = date_key(local_date(now));
    let to = free_name(now, |at| dir.join(format!("{DAMAGED}{date}-{at}.db")));
    // The garden's own file first: were the -wal to go first and the power with it, the file left
    // could open, as it was some time ago.
    for side in ["", "-wal", "-shm", "-journal"] {
        match std::fs::rename(beside(&path, side), beside(&to, side)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
    }
    sync_dir(dir);
    Ok(())
}

/// What the user chose in the recovery window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Choice {
    Restore,
    New,
    /// Only open the file there is once more.
    Again,
}

impl Choice {
    pub fn parse(action: &str) -> Option<Choice> {
        match action {
            "restore" => Some(Choice::Restore),
            "new" => Some(Choice::New),
            "again" => Some(Choice::Again),
            _ => None,
        }
    }
}

fn not_restored(why: &str) -> String {
    format!(
        "The backup could not be restored ({}).",
        why.trim_end_matches('.')
    )
}

/// Opens the garden again, from its newest good backup or as a new one, with the file that would
/// not open set aside. If the file opens after all, it is used and nothing else is done; if the
/// fault is not in it, nothing is done at all.
pub fn recover(dir: &Path, choice: Choice, now: i64) -> Result<Db, String> {
    match open(dir, now) {
        Ok((db, new)) => {
            if !new {
                daily(&db, dir, now);
            }
            return Ok(db);
        }
        Err(r) if r.kind != Trouble::Damaged || choice == Choice::Again => return Err(r.reason),
        Err(_) => {}
    }
    let kept = |e: std::io::Error| format!("The garden's file could not be set aside ({e}).");
    match choice {
        Choice::Restore => {
            let backup = newest_that_opens(dir).ok_or(NO_BACKUP)?;
            let copied = || -> Result<(), String> {
                let to = incoming(dir).map_err(|e| e.to_string())?;
                std::fs::copy(&backup.path, &to).map_err(|e| e.to_string())?;
                // Opened whole, migrations and all, before anything else is moved.
                let db = settle(&to, now)?;
                db.to_one_file().map_err(|e| e.0)
            };
            if let Err(e) = copied() {
                let _ = incoming(dir);
                return Err(not_restored(&e));
            }
            set_aside(dir, now).map_err(kept)?;
            swap_in(dir).map_err(|e| not_restored(&e.to_string()))?;
        }
        Choice::New => set_aside(dir, now).map_err(kept)?,
        // Answered above, one way or the other.
        Choice::Again => return Err(SHUT.to_string()),
    }
    let db = settle(&dir.join(DB_FILE), now)?;
    if choice == Choice::Restore {
        daily(&db, dir, now);
    }
    Ok(db)
}

/// How the garden stands after a `recover` that failed partway.
pub fn look_again(dir: &Path, now: i64) -> Result<Db, Recovery> {
    open(dir, now).map(|(db, _)| db)
}

#[cfg(test)]
#[path = "backup_tests.rs"]
mod tests;
