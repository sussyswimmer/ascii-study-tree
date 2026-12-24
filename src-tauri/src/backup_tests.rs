//! The launch, backups, and every way back from a garden that will not open.

use std::fs;

use super::*;
use crate::commands::AppState;

/// Friday 2027-01-15, 08:00 UTC. Dates here are the system's own, as the app names its files.
const T0: i64 = 1_800_000_000_000;
const HOUR: i64 = 3_600_000;
const DAY: i64 = 24 * HOUR;

/// A folder of its own, removed when the test ends well.
struct Folder(PathBuf);

impl Folder {
    fn new() -> Folder {
        let dir = std::env::temp_dir().join(format!("tilth-backup-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(&dir).unwrap();
        Folder(dir)
    }
    fn db(&self) -> PathBuf {
        self.0.join(DB_FILE)
    }
    /// The names in the folder that start with `start`, sorted.
    fn names(&self, start: &str) -> Vec<String> {
        names(&self.0, start)
    }
    /// The gardens set aside, without what lies beside them.
    fn aside(&self) -> Vec<String> {
        let mut all = self.names(DAMAGED);
        all.retain(|n| n.ends_with(".db"));
        all
    }
    fn backups(&self, why: &str) -> Vec<String> {
        names(&self.0.join(FOLDER), &format!("tilth-{why}-"))
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

fn names(dir: &Path, start: &str) -> Vec<String> {
    let mut out: Vec<String> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .filter(|n| n.starts_with(start))
        .collect();
    out.sort();
    out
}

/// Why a launch leaves the garden shut.
fn shut(dir: &Path, now: i64) -> Recovery {
    launch(dir, now).err().expect("a garden that is shut")
}

/// Why a recovery fails.
fn refused(dir: &Path, choice: Choice, now: i64) -> String {
    recover(dir, choice, now).err().expect("a refusal")
}

/// A garden with one subject, `name`.
fn grow(dir: &Path, name: &str) {
    let mut db = launch(dir, T0).unwrap();
    db.create_subject(name, None, None, T0).unwrap();
}

fn subjects(db: &Db) -> Vec<String> {
    db.conn()
        .prepare("SELECT name FROM subjects ORDER BY name")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

/// Overwrites the middle of a file's pages, its header left as it was.
fn damage(path: &Path) {
    let mut bytes = fs::read(path).unwrap();
    let end = bytes.len();
    bytes[4096..end].fill(0x5a);
    fs::write(path, bytes).unwrap();
}

fn on(ms: i64) -> String {
    date_key(local_date(ms))
}

#[test]
fn a_first_launch_makes_a_garden_and_no_backup() {
    let f = Folder::new();
    let db = launch(&f.0, T0).unwrap();
    assert_eq!(subjects(&db), Vec::<String>::new());
    assert_eq!(f.backups(""), Vec::<String>::new());
    drop(db);
    // The next launch is of a garden there is.
    drop(launch(&f.0, T0 + 1).unwrap());
    assert_eq!(
        f.backups("daily"),
        [format!("tilth-daily-{}-{}.db", on(T0), T0 + 1)]
    );
}

#[test]
fn one_backup_a_day_and_the_newest_seven_stay() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    for day in 1..=10 {
        for launch_no in 0..3 {
            drop(launch(&f.0, T0 + day * DAY + launch_no * 60_000).unwrap());
        }
    }
    let kept: Vec<String> = (4..=10)
        .map(|d| T0 + d * DAY)
        .map(|at| format!("tilth-daily-{}-{at}.db", on(at)))
        .collect();
    assert_eq!(f.backups("daily"), kept);
    // Each is whole in one file.
    let one = Connection::open(f.0.join(FOLDER).join(&kept[0])).unwrap();
    assert!(is_sound(&one).unwrap());
    let n: i64 = one
        .query_row("SELECT COUNT(*) FROM subjects", [], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 1);
    assert_eq!(f.names("tilth"), ["tilth.db"]);
}

#[test]
fn three_of_each_other_kind_stay_and_other_files_are_let_be() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    let folder = f.0.join(FOLDER);
    fs::create_dir_all(&folder).unwrap();
    let mine = [
        "tilth-daily-notes.db",
        "tilth-import-2027-01-15.db",
        "tilth-import-2027-02-31-5.db",
        "my tilth-import-2020-01-01-1.db",
        "tilth-import-2020-01-01-1.db.bak",
    ];
    for name in mine {
        fs::write(folder.join(name), "mine").unwrap();
    }
    let db = launch(&f.0, T0 + DAY).unwrap();
    for i in 0..5 {
        make(db.conn(), &f.0, Why::Import, T0 + i).unwrap();
        make(db.conn(), &f.0, Why::Migration, T0 + i).unwrap();
    }
    // The same moment twice makes two.
    let a = make(db.conn(), &f.0, Why::Import, T0 + 9).unwrap();
    let b = make(db.conn(), &f.0, Why::Import, T0 + 9).unwrap();
    assert_ne!(a, b);
    let of = |why| {
        backups(&f.0)
            .into_iter()
            .filter(|b| b.why == why)
            .map(|b| b.at - T0)
            .collect::<Vec<_>>()
    };
    assert_eq!(of(Why::Import), [10, 9, 4]);
    assert_eq!(of(Why::Migration), [4, 3, 2]);
    assert_eq!(of(Why::Daily), [DAY]);
    for name in mine {
        assert_eq!(fs::read(folder.join(name)).unwrap(), b"mine");
    }
}

#[test]
fn a_garden_is_copied_before_it_is_migrated() {
    let f = Folder::new();
    let mut conn = Connection::open(f.db()).unwrap();
    db::migrate_to(&mut conn, SCHEMA - 1).unwrap();
    conn.execute(
        "INSERT INTO settings (key, value, updated_at) VALUES ('device_id', 'here', 0)",
        [],
    )
    .unwrap();
    drop(conn);
    let db = launch(&f.0, T0).unwrap();
    assert_eq!(db.device_id(), "here");
    assert_eq!(version_of(db.conn()).unwrap(), SCHEMA);
    let copies = f.backups("migration");
    assert_eq!(copies.len(), 1);
    let copy = Connection::open(f.0.join(FOLDER).join(&copies[0])).unwrap();
    assert_eq!(version_of(&copy).unwrap(), SCHEMA - 1);
    drop(db);
    // No migration, no copy.
    drop(launch(&f.0, T0 + 5).unwrap());
    assert_eq!(f.backups("migration").len(), 1);
}

#[test]
fn a_backup_that_cannot_be_made_does_not_stop_the_launch() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    fs::write(f.0.join(FOLDER), "a file where the folder goes").unwrap();
    let db = launch(&f.0, T0 + DAY).unwrap();
    assert_eq!(subjects(&db), ["Econ"]);
}

#[test]
fn a_damaged_garden_is_restored_from_its_newest_good_backup_and_kept() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    drop(launch(&f.0, T0 + DAY).unwrap());
    let mut db = launch(&f.0, T0 + 2 * DAY).unwrap();
    db.create_subject("Later", None, None, T0).unwrap();
    drop(db);
    // The newest backup is damaged too, and one is from a newer Tilth.
    damage(&f.0.join(FOLDER).join(&f.backups("daily")[1]));
    let newer =
        f.0.join(FOLDER)
            .join(format!("tilth-import-2027-02-01-{}.db", T0 + 9 * DAY));
    let conn = Connection::open(&newer).unwrap();
    conn.pragma_update(None, "user_version", SCHEMA + 1)
        .unwrap();
    drop(conn);
    damage(&f.db());
    let bytes = fs::read(f.db()).unwrap();

    let why = shut(&f.0, T0 + 3 * DAY);
    assert_eq!(
        serde_json::to_value(&why).unwrap(),
        serde_json::json!({
            "kind": "damaged",
            "reason": "The garden's file is damaged.",
            "backup": { "date": on(T0 + DAY) }
        })
    );
    // Asking touched nothing.
    assert_eq!(fs::read(f.db()).unwrap(), bytes);

    let now = T0 + 3 * DAY;
    let db = recover(&f.0, Choice::Restore, now).unwrap();
    assert_eq!(subjects(&db), ["Econ"]);
    drop(db);
    let made = |list: &[String]| list.iter().filter(|n| n.contains(&on(now))).count();
    assert_eq!(made(&f.backups("daily")), 1, "the day has its backup");
    let aside = f.aside();
    assert_eq!(aside, [format!("tilth-damaged-{}-{now}.db", on(now))]);
    assert_eq!(fs::read(f.0.join(&aside[0])).unwrap(), bytes);
    assert_eq!(f.names(INCOMING), Vec::<String>::new());
    assert_eq!(subjects(&launch(&f.0, now + 1).unwrap()), ["Econ"]);
}

#[test]
fn a_new_garden_sets_the_old_file_aside() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    damage(&f.db());
    let why = shut(&f.0, T0 + DAY);
    assert_eq!((why.kind, why.backup), (Trouble::Damaged, None));
    assert_eq!(refused(&f.0, Choice::Restore, T0 + DAY), NO_BACKUP);
    // Trying again never sets a damaged file aside.
    assert_eq!(refused(&f.0, Choice::Again, T0 + DAY), why.reason);
    assert!(f.db().exists() && f.aside().is_empty());
    let db = recover(&f.0, Choice::New, T0 + DAY).unwrap();
    assert_eq!(subjects(&db), Vec::<String>::new());
    assert_eq!(f.aside().len(), 1);
    drop(db);
    assert!(launch(&f.0, T0 + DAY).is_ok());
}

#[test]
fn what_is_not_a_database_is_told_as_damaged() {
    let f = Folder::new();
    let junk = "not a garden ".repeat(500);
    fs::write(f.db(), &junk).unwrap();
    let why = shut(&f.0, T0);
    assert_eq!(why.reason, DAMAGE);
    assert_eq!(fs::read_to_string(f.db()).unwrap(), junk);
}

#[test]
fn a_garden_from_a_newer_tilth_is_left_alone() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    drop(launch(&f.0, T0 + DAY).unwrap());
    // Left as a crash leaves it: the last writes still in the -wal.
    let conn = Connection::open(f.db()).unwrap();
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)
        .unwrap();
    conn.pragma_update(None, "user_version", SCHEMA + 1)
        .unwrap();
    drop(conn);
    let wal = beside(&f.db(), "-wal");
    let before = (fs::read(f.db()).unwrap(), fs::read(&wal).unwrap());
    assert!(!before.1.is_empty());
    let why = shut(&f.0, T0 + 2 * DAY);
    assert_eq!(
        why,
        Recovery {
            kind: Trouble::Newer,
            reason: NEWER.into(),
            backup: None,
        }
    );
    for choice in [Choice::Restore, Choice::New, Choice::Again] {
        assert_eq!(refused(&f.0, choice, T0 + 2 * DAY), NEWER);
    }
    assert_eq!((fs::read(f.db()).unwrap(), fs::read(&wal).unwrap()), before);
    assert_eq!(f.backups("daily").len(), 1);
    assert_eq!(f.aside(), Vec::<String>::new());
}

#[test]
fn a_garden_that_vanished_is_not_a_first_launch() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    drop(launch(&f.0, T0 + DAY).unwrap());
    fs::remove_file(f.db()).unwrap();
    let why = shut(&f.0, T0 + 2 * DAY);
    assert_eq!(why.reason, GONE);
    assert_eq!(why.backup, Some(BackupDate { date: on(T0 + DAY) }));
    assert!(!f.db().exists());
    fs::write(f.db(), "").unwrap();
    assert_eq!(shut(&f.0, T0 + 2 * DAY).reason, EMPTY);
    let db = recover(&f.0, Choice::Restore, T0 + 2 * DAY).unwrap();
    assert_eq!(subjects(&db), ["Econ"]);
}

#[test]
fn a_crash_at_any_step_of_a_recovery_leaves_a_way_back() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    drop(launch(&f.0, T0 + DAY).unwrap());
    damage(&f.db());
    let now = T0 + 2 * DAY;
    // After the copy, before anything moved.
    fs::write(f.0.join(INCOMING), "half a copy").unwrap();
    assert_eq!(shut(&f.0, now).reason, DAMAGE);
    assert_eq!(f.names(INCOMING), Vec::<String>::new());
    // After the old file was set aside, before the new one came.
    set_aside(&f.0, now).unwrap();
    let why = shut(&f.0, now);
    assert_eq!(why.reason, GONE);
    assert!(why.backup.is_some());
    assert_eq!(
        subjects(&recover(&f.0, Choice::Restore, now).unwrap()),
        ["Econ"]
    );
    assert_eq!(f.aside().len(), 1);
}

#[test]
fn what_lies_beside_a_damaged_file_goes_with_it() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    damage(&f.db());
    fs::write(beside(&f.db(), "-wal"), "old writes").unwrap();
    let db = recover(&f.0, Choice::New, T0).unwrap();
    assert_eq!(subjects(&db), Vec::<String>::new());
    let aside = f.names(DAMAGED);
    assert!(
        aside.iter().any(|n| n.ends_with(".db")) && aside.iter().any(|n| n.ends_with(".db-wal"))
    );
}

#[test]
fn a_file_that_opens_after_all_is_used_as_it_is() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    drop(launch(&f.0, T0 + DAY).unwrap());
    let moved = f.0.join("elsewhere.db");
    fs::rename(f.db(), &moved).unwrap();
    assert!(launch(&f.0, T0 + 2 * DAY).is_err());
    fs::rename(&moved, f.db()).unwrap();
    // Even when a new garden was asked for.
    let db = recover(&f.0, Choice::New, T0 + 2 * DAY).unwrap();
    assert_eq!(subjects(&db), ["Econ"]);
    assert_eq!(f.aside(), Vec::<String>::new());
}

/// Another program holds the garden, which is newer than its backup: it is not swapped for one.
#[test]
fn a_garden_another_program_holds_is_left_where_it_is() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    let now = T0 + DAY;
    let mut db = launch(&f.0, now).unwrap();
    let id = db.create_subject("Newer work", None, None, now).unwrap().id;
    // Left open, so that the next launch has something to write.
    db.start_session(&id, now).unwrap();
    drop(db);
    // Kept from being read at all, then only from being written: the first is met by the check,
    // the second once the file was found sound.
    for lock in [
        "PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; UPDATE tree SET seed = seed;",
        "BEGIN IMMEDIATE;",
    ] {
        let other = Connection::open(f.db()).unwrap();
        other.execute_batch(lock).unwrap();
        let why = shut(&f.0, now);
        assert_eq!((why.reason.as_str(), &why.backup), (HELD, &None), "{lock}");
        assert_eq!(why.kind, Trouble::Busy, "{lock}");
        for choice in [Choice::Restore, Choice::New, Choice::Again] {
            assert_eq!(refused(&f.0, choice, now), HELD, "{lock}");
        }
        assert_eq!(f.aside(), Vec::<String>::new());
        assert_eq!(f.names(INCOMING), Vec::<String>::new());
    }
    // Let go, any choice opens the garden there is.
    let today = |f: &Folder| {
        let all = f.backups("daily");
        all.iter().filter(|n| n.contains(&on(now))).count()
    };
    for name in f.backups("daily") {
        fs::remove_file(f.0.join(FOLDER).join(name)).unwrap();
    }
    let db = recover(&f.0, Choice::Again, now).unwrap();
    assert_eq!(subjects(&db), ["Econ", "Newer work"]);
    drop(db);
    assert_eq!(today(&f), 1, "opened late, backed up all the same");
    let db = recover(&f.0, Choice::Restore, now).unwrap();
    assert_eq!(subjects(&db), ["Econ", "Newer work"]);
}

#[test]
fn only_a_fault_in_the_file_offers_a_backup() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    drop(launch(&f.0, T0 + DAY).unwrap());
    let sql = |code| rusqlite::Error::SqliteFailure(ffi::Error::new(code), None);
    for (code, words) in [
        (ffi::SQLITE_BUSY, HELD),
        (ffi::SQLITE_LOCKED, HELD),
        (ffi::SQLITE_PROTOCOL, HELD),
        (ffi::SQLITE_FULL, FULL),
        (ffi::SQLITE_IOERR, BAD_DISK),
        (ffi::SQLITE_IOERR_WRITE, BAD_DISK),
        (ffi::SQLITE_CANTOPEN, NOT_ALLOWED),
        (ffi::SQLITE_READONLY, NOT_ALLOWED),
    ] {
        assert_eq!(failed(&f.0, &sql(code)), passing(words.to_string()));
        // SAFETY: sqlite3_errstr takes any code and gives a constant, NUL-ended text.
        let said = unsafe { std::ffi::CStr::from_ptr(ffi::sqlite3_errstr(code)) };
        let e = format!("Could not open the garden: {}.", said.to_str().unwrap());
        assert_eq!(not_settled(&f.0, e), passing(words.to_string()));
    }
    for (code, words) in [
        (ffi::SQLITE_CORRUPT, DAMAGE),
        (ffi::SQLITE_NOTADB, DAMAGE),
        (ffi::SQLITE_IOERR_READ, BAD_DISK),
        (ffi::SQLITE_IOERR_SHORT_READ, BAD_DISK),
    ] {
        let why = failed(&f.0, &sql(code));
        assert_eq!(why.reason, words);
        assert!(why.backup.is_some() && why.kind == Trouble::Damaged);
    }
    assert!(
        not_settled(&f.0, "no such table: settings".into())
            .backup
            .is_some()
    );
}

#[test]
fn an_older_backup_is_migrated_as_it_is_restored() {
    let f = Folder::new();
    grow(&f.0, "New");
    let folder = f.0.join(FOLDER);
    fs::create_dir_all(&folder).unwrap();
    let old = folder.join(format!("tilth-migration-2027-01-14-{}.db", T0 - DAY));
    let mut conn = Connection::open(&old).unwrap();
    db::migrate_to(&mut conn, 3).unwrap();
    conn.execute_batch(
        "INSERT INTO settings (key, value, updated_at) VALUES ('device_id', 'here', 0);
         INSERT INTO subjects (id, name, color, sort, updated_at, device_id) VALUES ('s', 'Old', '#000000', 0, 0, 'here');",
    )
    .unwrap();
    drop(conn);
    damage(&f.db());
    let db = recover(&f.0, Choice::Restore, T0).unwrap();
    assert_eq!(subjects(&db), ["Old"]);
    assert_eq!(version_of(db.conn()).unwrap(), SCHEMA);
    // The backup itself is as it was.
    assert_eq!(version_of(&Connection::open(&old).unwrap()).unwrap(), 3);
}

// ---- the commands' side ----

#[test]
fn while_the_garden_is_shut_every_command_says_so_and_recover_opens_it() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    drop(launch(&f.0, T0 + DAY).unwrap());
    damage(&f.db());
    let now = T0 + 2 * DAY;
    let state = AppState::open(&f.0, now).unwrap();
    let mono = std::time::Instant::now();
    assert_eq!(state.recovery().unwrap().kind, Trouble::Damaged);
    assert_eq!(state.garden(None, now, mono).unwrap_err(), SHUT);
    assert_eq!(state.start("x", now, mono).unwrap_err(), SHUT);
    assert_eq!(state.stop(now, mono).unwrap_err(), SHUT);
    assert_eq!(
        state.set_setting("goal.1", "5", now, mono).unwrap_err(),
        SHUT
    );
    assert_eq!(state.with_db(|db| db.tracker_on()).unwrap_err(), SHUT);
    assert_eq!(state.check_import("{}", now).unwrap_err(), SHUT);
    assert_eq!(state.import("{}", now).unwrap_err(), SHUT);
    assert!(state.stats(now).is_err() && state.export(now).is_err());
    assert!(state.classifier().is_err() && state.lockin_showing(now).is_err());
    // The threads run on over nothing.
    assert!(state.tick(now, mono).is_none());
    state.set_tracker_available(true, now, mono).unwrap();

    assert_eq!(state.recover("later", now).unwrap_err(), BAD_CHOICE);
    assert!(state.recovery().is_some());
    state.recover("restore", now).unwrap();
    assert_eq!(state.recovery(), None);
    assert_eq!(
        state.garden(None, now, mono).unwrap().subjects[0].name,
        "Econ"
    );
    // The tracker told the one it stood in for, and tells it once.
    assert!(state.with_db(|db| Ok(db.tracker_available())).unwrap());
    assert_eq!(state.recover("restore", now).unwrap_err(), NOT_SHUT);
}

/// Keeps the names of the events sent.
struct Heard(std::sync::Arc<std::sync::Mutex<Vec<String>>>);

impl crate::commands::EventSink for Heard {
    fn emit(&self, event: &db::Event) {
        self.0.lock().unwrap().push(event.name().to_string());
    }
}

#[test]
fn another_garden_in_its_place_is_told() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    damage(&f.db());
    let state = AppState::open(&f.0, T0).unwrap();
    let heard = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    state.set_sink(Box::new(Heard(heard.clone())));
    let told = || std::mem::take(&mut *heard.lock().unwrap());
    assert!(state.recover("restore", T0).is_err());
    assert_eq!(told(), Vec::<String>::new());
    state.recover("new", T0).unwrap();
    assert_eq!(told(), ["tilth://changed"]);
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../scripts/fixtures/p7-import.json")).unwrap();
    assert!(state.import("{}", T0).is_err());
    assert_eq!(told(), Vec::<String>::new());
    state.import(&fixture["export"].to_string(), T0).unwrap();
    assert_eq!(told(), ["tilth://changed", "tilth://inbox"]);
}

#[test]
fn a_recovery_that_fails_leaves_the_garden_shut() {
    let f = Folder::new();
    grow(&f.0, "Econ");
    damage(&f.db());
    let state = AppState::open(&f.0, T0).unwrap();
    assert_eq!(state.recover("restore", T0).unwrap_err(), NO_BACKUP);
    assert_eq!(state.recovery().unwrap().reason, DAMAGE);
    assert!(f.db().exists());
    state.recover("new", T0).unwrap();
    assert_eq!(state.recovery(), None);
}
