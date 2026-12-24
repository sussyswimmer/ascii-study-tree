//! Imports: a real garden there and back, every bad file refused whole, older exports, and the
//! swap.

use std::fs;
use std::path::PathBuf;
use std::time::Instant;

use serde_json::{Value as Json, json};

use super::*;
use crate::backup;
use crate::classify::{Class, State};
use crate::commands::AppState;

/// Friday 2027-01-15, 08:00 UTC.
const T0: i64 = 1_800_000_000_000;
const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;

fn fixture() -> Json {
    serde_json::from_str(include_str!("../../scripts/fixtures/p7-import.json")).unwrap()
}

/// What `export_json` would write.
fn exported(state: &AppState, now: i64) -> String {
    String::from_utf8(state.export(now).unwrap().1).unwrap()
}

fn check(text: &str) -> Result<Summary> {
    read(text)?.check(T0)
}

/// `json` with the value at `path` set, or removed.
fn edited(json: &Json, path: &[Json], to: Option<&Json>) -> Json {
    let mut out = json.clone();
    let (last, before) = path.split_last().unwrap();
    let mut at = &mut out;
    for step in before {
        at = match step {
            Json::String(key) => &mut at[key.as_str()],
            _ => &mut at[step.as_u64().unwrap() as usize],
        };
    }
    match (last, to) {
        (Json::String(key), Some(v)) => {
            at.as_object_mut().unwrap().insert(key.clone(), v.clone());
        }
        (Json::String(key), None) => {
            at.as_object_mut().unwrap().remove(key).unwrap();
        }
        (n, Some(v)) => {
            let (n, rows) = (n.as_u64().unwrap() as usize, at.as_array_mut().unwrap());
            if n == rows.len() {
                rows.push(v.clone());
            } else {
                rows[n] = v.clone();
            }
        }
        _ => panic!("a row is not dropped"),
    }
    out
}

#[test]
fn the_shared_export_is_taken_and_every_change_to_it_refused() {
    let all = fixture();
    let export = &all["export"];
    let good = check(&export.to_string()).unwrap();
    let mut want = all["summary"].clone();
    // The date is told in this computer's zone.
    want["exportedOn"] = json!(streak::date_key(db::local_date(
        export["exportedAt"].as_i64().unwrap()
    )));
    assert_eq!(serde_json::to_value(&good).unwrap(), want);
    let refused = all["refused"].as_array().unwrap();
    assert!(refused.len() > 60);
    for case in refused {
        let (path, to) = match case.get("set") {
            Some(path) => (path, Some(&case["to"])),
            None => (&case["drop"], None),
        };
        let bad = edited(export, path.as_array().unwrap(), to);
        let said = check(&bad.to_string()).map_err(|e| e.0);
        assert_eq!(
            said,
            Err(case["error"].as_str().unwrap().to_string()),
            "{}",
            case["what"]
        );
    }
}

/// What the garden itself keeps passes: a setting's edges, a term that began where it is already
/// tomorrow, a key this Tilth does not know, and whatever a setting that is not taken holds.
#[test]
fn good_settings_are_taken() {
    let export = &fixture()["export"];
    for (key, value) in [
        ("notify.quiet", ""),
        ("notify.quiet", "23:59-00:00"),
        ("close.tray", "0"),
        ("notify.goal", "1"),
        ("goal.7", "1440"),
        ("stats.term", ""),
        ("stats.term", "2100-01-01"),
        ("later.key", "banana"),
        ("hotkey.open", "banana"),
        ("notify.streak.day", "banana"),
    ] {
        let row = json!({ "key": key, "value": value, "updated_at": 0 });
        let path = [json!("tables"), json!("settings"), json!(7)];
        let file = edited(export, &path, Some(&row)).to_string();
        assert!(check(&file).is_ok(), "{key} {value}");
        let to = Folder::new();
        let here = AppState::open(&to.0, T0).unwrap();
        here.import(&file, T0).unwrap();
        let kept = here.with_db(|db| db.settings()).unwrap();
        let want = (!is_device_setting(key)).then_some(value);
        assert_eq!(kept.get(key).map(String::as_str), want, "{key}");
    }
}

/// An export from before the web's Discord and Reddit's posts were seeds gets the two as it is
/// taken; one made since says it has had them.
#[test]
fn an_export_with_the_first_seeds_gets_the_later_ones() {
    let mut file = fixture()["export"].clone();
    let rules = file["tables"]["rules"].as_array_mut().unwrap();
    for (n, match_on, pattern, label) in [
        (0, "app", "discord", "Discord"),
        (1, "title", "reddit", "Reddit"),
    ] {
        let mut rule = rules[2].clone();
        rule["id"] = json!(format!("019b4a00-0000-7000-8000-0000000000a{n}"));
        rule["match_on"] = json!(match_on);
        rule["pattern"] = json!(pattern);
        rule["label"] = json!(label);
        rule["flag"] = Json::Null;
        rule["sort"] = json!(4 + n);
        rules.push(rule);
    }
    let labels = |state: &AppState| -> Vec<(String, String)> {
        let rules = state.with_db(|db| db.list_rules()).unwrap();
        let kept = rules.into_iter().filter(|r| r.sort > 3);
        kept.map(|r| (r.label, r.pattern)).collect()
    };
    let (one, two) = (Folder::new(), Folder::new());
    let here = AppState::open(&one.0, T0).unwrap();
    here.import(&file.to_string(), T0).unwrap();
    let web = "- Discord|\u{2022} Discord";
    let want = [
        ("Discord", "discord"),
        ("Reddit", "reddit|: r/"),
        ("Discord website", web),
    ]
    .map(|(l, p)| (l.to_string(), p.to_string()));
    assert_eq!(labels(&here), want);
    here.with_db(|db| {
        let rules = db.list_rules()?;
        db.delete_rule(&rules.last().unwrap().id, T0)
    })
    .unwrap();
    let there = AppState::open(&two.0, T0).unwrap();
    there.import(&exported(&here, T0), T0).unwrap();
    assert_eq!(labels(&there), want[..2]);
}

#[test]
fn what_is_no_export_at_all_is_said_to_be_none() {
    let export = fixture()["export"].to_string();
    for text in [
        "",
        "[]",
        "null",
        "tilth",
        "{",
        "{\"app\":\"tilth\"}",
        &export[..export.len() - 2],
        &format!("{export} x"),
    ] {
        assert_eq!(check(text).unwrap_err().0, NOT_EXPORT);
    }
    // A mark of UTF-8 in front is let pass.
    assert!(check(&format!("\u{FEFF}{export}")).is_ok());
    // Deep nesting ends in an error, not a crash.
    assert_eq!(check(&"[".repeat(1_000_000)).unwrap_err().0, NOT_EXPORT);
    let deep = format!("{{\"x\":{}", "[".repeat(1_000_000));
    assert_eq!(check(&deep).unwrap_err().0, NOT_EXPORT);
}

#[test]
fn the_same_thing_twice_is_refused() {
    let export = fixture()["export"].to_string();
    let twice = |from: &str, to: &str| {
        assert!(export.contains(from), "{from}");
        check(&export.replacen(from, to, 1)).unwrap_err().0
    };
    assert_eq!(
        twice("\"app\":\"tilth\"", "\"app\":\"tilth\",\"app\":\"tilth\""),
        NOT_EXPORT
    );
    assert_eq!(twice("\"tables\":{", "\"tables\":{\"runs\":[],"), NOT_WHOLE);
    assert_eq!(
        twice("\"seed\":424242", "\"seed\":424242,\"seed\":7"),
        bad_row("tree").0
    );
    // In place of a column, so the count comes out right.
    assert_eq!(
        twice(
            "\"seed\":424242,\"total_points\":92",
            "\"seed\":424242,\"seed\":92"
        ),
        bad_row("tree").0
    );
}

#[test]
fn a_file_too_big_is_refused() {
    let mut text = fixture()["export"].to_string();
    text.push_str(&" ".repeat(MAX_BYTES));
    assert_eq!(check(&text).unwrap_err().0, TOO_BIG);
    let rows = vec!["{}"; MAX_ROWS + 1].join(",");
    let many = format!(
        "{{\"app\":\"tilth\",\"schema\":6,\"exportedAt\":0,\"tables\":{{\"runs\":[{rows}]}}}}"
    );
    assert!(many.len() < MAX_BYTES);
    assert_eq!(check(&many).unwrap_err().0, TOO_BIG);
    let cells: Vec<String> = (0..=MAX_CELLS).map(|i| format!("\"c{i}\":0")).collect();
    let wide = format!(
        "{{\"app\":\"tilth\",\"schema\":6,\"exportedAt\":0,\"tables\":{{\"runs\":[{{{}}}]}}}}",
        cells.join(",")
    );
    assert_eq!(check(&wide).unwrap_err().0, bad_row("runs").0);
}

/// The rows of an export's table, without what an import sets anew.
fn rows(export: &str, table: &str) -> Vec<Json> {
    let all: Json = serde_json::from_str(export).unwrap();
    all["tables"][table].as_array().unwrap().clone()
}

struct Folder(PathBuf);

impl Folder {
    fn new() -> Folder {
        let dir = std::env::temp_dir().join(format!("tilth-import-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(&dir).unwrap();
        Folder(dir)
    }
    /// The names of the files in it and in `backups`, sorted.
    fn names(&self) -> Vec<String> {
        let mut out = Vec::new();
        for dir in [self.0.clone(), self.0.join("backups")] {
            for e in fs::read_dir(dir).into_iter().flatten() {
                out.push(e.unwrap().file_name().into_string().unwrap());
            }
        }
        out.sort();
        out
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

/// A garden with something in every table: sections, subjects (one removed), rules, planted,
/// inbox and discarded sessions, a blocked attempt, plants, an animal, settings.
fn busy(state: &AppState) {
    state
        .with_db(|db| {
            db.set_tracker_available(true);
            let ib = db.create_section("IB", T0)?.id;
            let econ = db.create_subject("经济", Some(&ib), None, T0)?.id;
            let art = db.create_subject("Art", None, None, T0)?.id;
            let c = |state, rule: Option<&str>| Class {
                state,
                subject_id: None,
                rule_id: rule.map(str::to_string),
            };
            let youtube = db
                .list_rules()?
                .into_iter()
                .find(|r| r.label == "YouTube")
                .unwrap()
                .id;
            db.start_session(&econ, T0)?;
            for i in 1..=900 {
                let class = if i % 200 == 0 {
                    c(State::Distract, Some(&youtube))
                } else {
                    c(State::Study, None)
                };
                db.apply_sample(&class, T0 + i * 5_000)?;
                if i % 12 == 0 {
                    db.save(T0 + i * 5_000)?;
                }
            }
            db.stop_session(0, T0 + 75 * MIN)?;
            db.start_session(&art, T0 + 2 * HOUR)?;
            db.stop_session(0, T0 + 2 * HOUR + MIN)?;
            for i in 1..=200 {
                db.apply_sample(&c(State::Study, None), T0 + 3 * HOUR + i * 5_000)?;
                if i % 12 == 0 {
                    db.save(T0 + 3 * HOUR + i * 5_000)?;
                }
            }
            db.close_open_sessions(T0 + 4 * HOUR)?;
            db.delete_subject(&art, T0 + 4 * HOUR)?;
            db.set_setting("goal.5", "45", T0)?;
            db.set_setting("motion", "off", T0)?;
            db.get_garden(None, T0 + 4 * HOUR)?;
            seen::mark(db, T0 + 4 * HOUR)
        })
        .unwrap();
}

#[test]
fn a_garden_goes_out_and_comes_back_whole() {
    let (from, to) = (Folder::new(), Folder::new());
    let there = AppState::open(&from.0, T0).unwrap();
    busy(&there);
    let text = exported(&there, T0 + 5 * HOUR);

    let now = T0 + 6 * HOUR;
    let here = AppState::open(&to.0, now).unwrap();
    let old = here
        .with_db(|db| {
            db.create_subject("Mine", None, None, now)?;
            // Kept by name: the window's own (written by the desktop side).
            db.conn().execute_batch(
                "INSERT INTO settings (key, value, updated_at) VALUES ('hotkey.toggle', 'Ctrl+Alt+J', 0), ('widget.on', '1', 0), ('tour.done', '1', 0), ('close.told', '1', 0), ('notify.streak.day', '2027-01-15', 0), ('titles.had', '1', 0);",
            )?;
            db.set_tracker_available(true);
            Ok(db.device_id().to_string())
        })
        .unwrap();
    let told = here.check_import(&text, now).unwrap();
    assert_eq!((told.subjects, told.sessions), (1, 1));
    // Checking changed nothing.
    assert_eq!(
        here.garden(None, now, Instant::now()).unwrap().subjects[0].name,
        "Mine"
    );
    assert!(
        !to.names()
            .iter()
            .any(|n| n.contains("incoming") || n.contains("import"))
    );

    here.import(&text, now).unwrap();
    let back = exported(&here, now);
    for table in [
        "sections",
        "subjects",
        "rules",
        "sessions",
        "runs",
        "blocks",
        "plants",
        "unlocks",
        "tree",
        "daily",
        "session_days",
    ] {
        assert_eq!(rows(&back, table), rows(&text, table), "{table}");
        assert!(!rows(&text, table).is_empty(), "{table} is empty");
    }
    // This device keeps what is its own, and takes the rest.
    let settings = here.with_db(|db| db.settings()).unwrap();
    assert_eq!(settings["device_id"], old);
    assert_eq!(settings["hotkey.toggle"], "Ctrl+Alt+J");
    assert_eq!(settings["widget.on"], "1");
    assert_eq!(settings["tour.done"], "1");
    assert_eq!(settings["close.told"], "1");
    assert_eq!(settings["notify.streak.day"], "2027-01-15");
    assert_eq!(settings["titles.had"], "1");
    assert_eq!(
        (settings["goal.5"].as_str(), settings["motion"].as_str()),
        ("45", "off")
    );
    here.with_db(|db| {
        assert_eq!(db.device_id(), old);
        assert!(db.tracker_available());
        // Seen now, so its plants are not news.
        assert_eq!(seen::whats_new(db, now + 10 * HOUR)?, None);
        Ok(())
    })
    .unwrap();
    // The garden that was here is in a backup.
    let copies: Vec<String> = to
        .names()
        .into_iter()
        .filter(|n| n.starts_with("tilth-import-"))
        .collect();
    assert_eq!(copies.len(), 1);
    let copy = Connection::open(to.0.join("backups").join(&copies[0])).unwrap();
    let name: String = copy
        .query_row("SELECT name FROM subjects", [], |r| r.get(0))
        .unwrap();
    assert_eq!(name, "Mine");
    // The next launch opens the new one, nothing of the old one left beside it.
    drop(here);
    let again = AppState::open(&to.0, now + 1).unwrap();
    assert_eq!(again.recovery(), None);
    assert_eq!(
        again.garden(None, now, Instant::now()).unwrap().subjects[0].name,
        "经济"
    );
}

#[test]
fn a_file_brings_no_settings_of_its_devices_own() {
    let to = Folder::new();
    let here = AppState::open(&to.0, T0).unwrap();
    here.import(&fixture()["export"].to_string(), T0).unwrap();
    let settings = here.with_db(|db| db.settings()).unwrap();
    for key in ["hotkey.toggle", "widget.on", "tour.done"] {
        assert_eq!(settings.get(key), None, "{key}");
    }
    assert_ne!(settings["device_id"], "0197-other-device");
    assert_eq!(settings["goal.2"], "20");
    // The row that says when it was seen is this device's; other events come along.
    let events: Vec<(String, i64)> = here
        .with_db(|db| {
            let mut st = db
                .conn()
                .prepare("SELECT type, at FROM events ORDER BY type")?;
            let all = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            Ok(all.collect::<rusqlite::Result<_>>()?)
        })
        .unwrap();
    assert_eq!(events.len(), 2);
    assert_eq!(events[1], ("seen".to_string(), T0));
}

#[test]
fn a_bad_file_leaves_the_garden_as_it_was() {
    let to = Folder::new();
    let here = AppState::open(&to.0, T0).unwrap();
    busy(&here);
    let now = T0 + 5 * HOUR;
    let before = exported(&here, now);
    let files = to.names();
    let all = fixture();
    for case in all["refused"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c.get("set").is_some())
        .step_by(7)
    {
        let bad = edited(
            &all["export"],
            case["set"].as_array().unwrap(),
            Some(&case["to"]),
        );
        assert_eq!(
            here.import(&bad.to_string(), now).unwrap_err(),
            case["error"].as_str().unwrap()
        );
    }
    assert_eq!(exported(&here, now), before);
    assert_eq!(to.names(), files);
}

#[test]
fn an_open_session_stands_in_the_way() {
    let to = Folder::new();
    let here = AppState::open(&to.0, T0).unwrap();
    let econ = here
        .with_db(|db| db.create_subject("Econ", None, None, T0))
        .unwrap()
        .id;
    let text = fixture()["export"].to_string();
    here.start(&econ, T0, Instant::now()).unwrap();
    assert_eq!(
        here.import(&text, T0).unwrap_err(),
        "Stop the session first."
    );
    // Checking it is no harm.
    assert!(here.check_import(&text, T0).is_ok());
    here.stop(T0, Instant::now()).unwrap();
    here.set_tracker_available(true, T0, Instant::now())
        .unwrap();
    let study = Class {
        state: State::Study,
        subject_id: None,
        rule_id: None,
    };
    here.apply_sample(&study, T0 + 1000).unwrap();
    assert_eq!(
        here.import(&text, T0 + 2000).unwrap_err(),
        "Wait for the tracked session to end."
    );
    here.with_db(|db| db.close_open_sessions(T0 + 2000))
        .unwrap();
    here.import(&text, T0 + 2000).unwrap();
}

#[test]
fn without_a_backup_nothing_is_imported() {
    let to = Folder::new();
    let here = AppState::open(&to.0, T0).unwrap();
    here.with_db(|db| db.create_subject("Mine", None, None, T0))
        .unwrap();
    fs::write(to.0.join("backups"), "a file where the folder goes").unwrap();
    let text = fixture()["export"].to_string();
    assert_eq!(
        here.import(&text, T0).unwrap_err(),
        "The backup failed, so nothing was changed."
    );
    assert_eq!(
        here.garden(None, T0, Instant::now()).unwrap().subjects[0].name,
        "Mine"
    );
    assert!(!to.names().iter().any(|n| n.contains("incoming")));
}

/// The garden damaged after an import: the imported one comes back, not the one it replaced.
#[test]
fn an_imported_garden_has_a_backup_of_its_own() {
    let to = Folder::new();
    let text = fixture()["export"].to_string();
    let here = AppState::open(&to.0, T0).unwrap();
    here.with_db(|db| db.create_subject("Replaced", None, None, T0))
        .unwrap();
    drop(here);
    // The day's backup is of the garden to be replaced.
    let now = T0 + HOUR;
    let here = AppState::open(&to.0, now).unwrap();
    here.import(&text, now).unwrap();
    drop(here);
    let kept = |why: &str| {
        let start = format!("tilth-{why}-");
        fs::read_dir(to.0.join("backups"))
            .unwrap()
            .filter(|e| {
                let name = e.as_ref().unwrap().file_name();
                name.to_str().unwrap().starts_with(&start)
            })
            .count()
    };
    assert_eq!((kept("daily"), kept("import")), (1, 1));

    let file = to.0.join(backup::DB_FILE);
    let mut bytes = fs::read(&file).unwrap();
    bytes[4096..].fill(0x5a);
    fs::write(&file, bytes).unwrap();
    let later = now + HOUR;
    let here = AppState::open(&to.0, later).unwrap();
    here.recover("restore", later).unwrap();
    let garden = here.garden(None, later, Instant::now()).unwrap();
    assert_eq!(garden.seed, 424_242);
    assert!(garden.subjects.iter().all(|s| s.name != "Replaced"));
}

/// Another program with the garden open: its file cannot be made whole, so it is not replaced.
#[test]
fn a_garden_open_elsewhere_is_not_replaced() {
    let to = Folder::new();
    let here = AppState::open(&to.0, T0).unwrap();
    here.with_db(|db| db.create_subject("Mine", None, None, T0))
        .unwrap();
    let other = Connection::open(to.0.join(backup::DB_FILE)).unwrap();
    let _: i64 = other
        .query_row("SELECT COUNT(*) FROM subjects", [], |r| r.get(0))
        .unwrap();
    let text = fixture()["export"].to_string();
    assert!(here.import(&text, T0).is_err());
    drop(other);
    let mine = || {
        here.garden(None, T0, Instant::now()).unwrap().subjects[0]
            .name
            .clone()
    };
    assert_eq!(mine(), "Mine");
    // And it still saves.
    here.with_db(|db| db.create_section("Still", T0)).unwrap();
    here.import(&text, T0).unwrap();
    assert_eq!(mine(), "经济");
}

#[test]
fn an_older_schemas_export_is_brought_up() {
    for version in 1..=SCHEMA {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate_to(&mut conn, version).unwrap();
        conn.execute_batch(
            "INSERT INTO settings (key, value, updated_at) VALUES ('device_id', 'old', 0);
             INSERT INTO subjects (id, name, color, sort, points, updated_at, device_id) VALUES ('s', 'Econ', '#A63A2B', 0, 30, 0, 'old');
             INSERT INTO sessions (id, subject_id, source, started_at, ended_at, focused_s, longest_run_s, points, status, updated_at, device_id)
               VALUES ('a', 's', 'manual', 1799000000000, 1799001800000, 1800, 1800, 30, 'planted', 0, 'old');
             INSERT INTO tree (id, seed, total_points, updated_at, device_id) VALUES ('t', 9, 30, 0, 'old');",
        )
        .unwrap();
        // As `stats::export` writes it.
        let schema = columns_of(&conn).unwrap();
        let mut tables = serde_json::Map::new();
        for (table, columns) in &schema {
            let mut st = conn.prepare(&format!("SELECT * FROM \"{table}\"")).unwrap();
            let all = st
                .query_map([], |r| {
                    Ok(Json::Object(
                        columns
                            .iter()
                            .enumerate()
                            .map(|(i, c)| {
                                let v = match r.get::<_, rusqlite::types::Value>(i).unwrap() {
                                    rusqlite::types::Value::Integer(n) => json!(n),
                                    rusqlite::types::Value::Text(t) => json!(t),
                                    _ => Json::Null,
                                };
                                (c.name.clone(), v)
                            })
                            .collect(),
                    ))
                })
                .unwrap();
            tables.insert(table.clone(), all.collect::<rusqlite::Result<_>>().unwrap());
        }
        let text = json!({ "app": "tilth", "schema": version, "exportedAt": T0, "tables": tables })
            .to_string();
        let db = read(&text)
            .unwrap()
            .build(Connection::open_in_memory().unwrap(), "here", T0)
            .unwrap();
        assert_eq!(db.device_id(), "here");
        // Its session gets the plant it never had.
        let plants: i64 = db
            .conn()
            .query_row("SELECT COUNT(*) FROM plants", [], |r| r.get(0))
            .unwrap();
        assert_eq!(plants, 1, "schema {version}");
        // What a later migration refuses is told as a row Tilth can't use, whatever the schema.
        let mut twice: Json = serde_json::from_str(&text).unwrap();
        twice["tables"]["plants"] = json!([0, 1].map(|slot| json!({
            "id": format!("p{slot}"), "session_id": "a", "species": "daisy", "rarity": "common",
            "slot": slot, "planted_at": 0, "updated_at": 0, "deleted_at": null, "device_id": "old"
        })));
        assert_eq!(
            check(&twice.to_string()).unwrap_err().0,
            "Tilth can't use a row of plants in that file."
        );
        twice["tables"]["plants"] = json!([]);
        twice["tables"]["unlocks"] = json!([0, 1].map(|n| json!({
            "id": format!("u{n}"), "kind": "animal", "ref": "snail", "at": 0, "device_id": "old"
        })));
        assert_eq!(
            check(&twice.to_string()).unwrap_err().0,
            "Tilth can't use a row of unlocks in that file."
        );
        // The same rows said to be of another schema are not whole.
        if version == 2 {
            let lied = text.replacen("\"schema\":2", "\"schema\":6", 1);
            assert_eq!(check(&lied).unwrap_err().0, NOT_WHOLE);
        }
    }
}

/// Decorations come as animals do: a row is taken whatever it names, and the hours in the file
/// bring what it has no row for, once, at the import.
#[test]
fn an_imported_garden_keeps_its_decorations_and_gets_those_it_has_the_hours_for() {
    let all = fixture();
    let old = 1_766_376_000_000;
    let unlock = |n: usize| [json!("tables"), json!("unlocks"), json!(n)];
    let later =
        json!({ "id": "u9", "kind": "decor", "ref": "statue", "at": old, "device_id": "x" });
    let file = edited(&all["export"], &unlock(4), Some(&later));
    let hours = [
        json!("tables"),
        json!("daily"),
        json!(0),
        json!("focused_s"),
    ];
    let file = edited(&file, &hours, Some(&json!(60 * 3600)));
    let mut db = read(&file.to_string())
        .unwrap()
        .build(Connection::open_in_memory().unwrap(), "here", T0)
        .unwrap();
    let decor = |db: &Db| -> Vec<(String, i64)> {
        let all = db.unlocks().unwrap().into_iter();
        all.filter(|u| u.kind == "decor")
            .map(|u| (u.r#ref, u.at))
            .collect()
    };
    let want = [
        ("bench", old),
        ("statue", old),
        ("fence", T0),
        ("lantern", T0),
    ]
    .map(|(id, at)| (id.to_string(), at));
    assert_eq!(decor(&db), want);
    db.get_garden(None, T0 + HOUR).unwrap();
    assert_eq!(decor(&db), want);
}

#[test]
fn an_open_session_in_the_file_is_closed_as_a_launch_does() {
    let all = fixture();
    let path = |last: &str| [json!("tables"), json!("sessions"), json!(3), json!(last)];
    let open = edited(&all["export"], &path("status"), Some(&json!("open")));
    let open = edited(&open, &path("ended_at"), Some(&Json::Null));
    let db = read(&open.to_string())
        .unwrap()
        .build(Connection::open_in_memory().unwrap(), "here", T0)
        .unwrap();
    assert!(db.open_session().unwrap().is_none());
}

/// Every column this Tilth's schema has is covered by `range`, or is text.
#[test]
fn every_number_has_a_range() {
    for (table, columns) in columns_at(SCHEMA).unwrap() {
        for c in columns.iter().filter(|c| !c.text) {
            assert!(range(&c.name).0 >= 0, "{table}.{}", c.name);
        }
    }
}

/// Run in release with `--nocapture` for the figures.
#[test]
fn five_busy_years_are_imported_in_good_time() {
    let mut all = fixture()["export"].clone();
    let id = |kind: &str, i: usize| format!("019b4a00-{kind}-7000-8000-{i:012}");
    let (mut sessions, mut runs, mut days) = (Vec::new(), Vec::new(), Vec::new());
    let t = all["tables"].clone();
    for i in 0..8_000usize {
        let mut s = t["sessions"][3].clone();
        s["id"] = json!(id("aaaa", i));
        sessions.push(s);
        for r in 0..5 {
            let mut run = t["runs"][0].clone();
            run["id"] = json!(id("bbbb", i * 5 + r));
            run["session_id"] = json!(id("aaaa", i));
            runs.push(run);
        }
        let mut day = t["session_days"][0].clone();
        day["id"] = json!(id("cccc", i));
        day["session_id"] = json!(id("aaaa", i));
        days.push(day);
    }
    for (table, more) in [
        ("sessions", sessions),
        ("runs", runs),
        ("session_days", days),
    ] {
        all["tables"][table].as_array_mut().unwrap().extend(more);
    }
    let text = all.to_string();
    let to = Folder::new();
    let here = AppState::open(&to.0, T0).unwrap();
    let t = Instant::now();
    here.check_import(&text, T0).unwrap();
    let checked = t.elapsed();
    let t = Instant::now();
    here.import(&text, T0).unwrap();
    let took = t.elapsed();
    println!(
        "{} KB: checked in {checked:?}, imported in {took:?}",
        text.len() / 1024
    );
    assert!(took.as_secs() < if cfg!(debug_assertions) { 60 } else { 10 });
}
