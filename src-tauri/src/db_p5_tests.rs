//! P5 against the database (CLAUDE.md 2.7 "How P5 detects"): rules and seeds, the settings,
//! manual sessions on samples, auto sessions, the Review inbox, lock-in and privacy. The pure
//! rules are tested in `classify.rs` and `engine.rs`.

use std::sync::{Arc, Mutex as StdMutex};
use std::time::Instant;

use super::*;
use crate::classify::{Class, Flag, MatchOn, RuleKind, Sample, State};
use crate::commands::{AppState, EventSink};
use crate::engine::ended_by;

/// Friday 2027-01-15, 08:00 UTC.
const T0: i64 = 1_800_000_000_000;
const SEC: i64 = 1000;
const STEP: i64 = 5 * SEC;
const MIN_MS: i64 = 60_000;
const HOUR_MS: i64 = 3_600_000;

/// A garden in UTC with the tracker available.
fn db() -> Db {
    let mut db = Db::open_in_memory(T0).unwrap();
    db.set_date_of(|ms| streak::fixed_zone(ms, 0));
    db.set_tracker_available(true);
    db
}

fn subject(db: &mut Db, name: &str) -> String {
    db.create_subject(name, None, None, T0).unwrap().id
}

fn rule_id(db: &Db, label: &str) -> String {
    db.list_rules()
        .unwrap()
        .into_iter()
        .find(|r| r.label == label)
        .unwrap()
        .id
}

fn input(kind: &str, match_on: &str, pattern: &str, label: &str) -> RuleInput {
    RuleInput {
        kind: kind.into(),
        match_on: match_on.into(),
        pattern: pattern.into(),
        label: label.into(),
        ..Default::default()
    }
}

fn map_rule(db: &mut Db, subject: &str, pattern: &str) -> String {
    let mut i = input("map", "title", pattern, pattern);
    i.subject_id = Some(subject.into());
    db.create_rule(&i, T0).unwrap().id
}

fn class(state: State, subject: Option<&str>, rule: Option<&str>) -> Class {
    Class {
        state,
        subject_id: subject.map(str::to_string),
        rule_id: rule.map(str::to_string),
    }
}

fn of(state: State) -> Class {
    Class::of(state)
}

/// Applies `n` samples of `c`, one every 5 s after `from`, saving at each whole minute after
/// T0, as the ticker would. Returns the last sample's time.
fn feed(db: &mut Db, c: &Class, from: i64, n: i64) -> i64 {
    let mut at = from;
    for _ in 0..n {
        at += STEP;
        db.apply_sample(c, at).unwrap();
        if (at - T0).rem_euclid(MIN_MS) == 0 {
            db.save(at).unwrap();
        }
    }
    at
}

#[derive(Debug, PartialEq, Eq)]
struct Row {
    status: String,
    subject: Option<String>,
    source: String,
    started_at: i64,
    ended_at: Option<i64>,
    focused_s: i64,
    idle_s: i64,
    distracted_s: i64,
    longest_run_s: i64,
    points: i64,
}

fn row(db: &Db, id: &str) -> Row {
    db.conn()
        .query_row(
            "SELECT status, subject_id, source, started_at, ended_at, focused_s, idle_s, distracted_s,
               longest_run_s, points FROM sessions WHERE id = ?1",
            [id],
            |r| {
                Ok(Row {
                    status: r.get(0)?,
                    subject: r.get(1)?,
                    source: r.get(2)?,
                    started_at: r.get(3)?,
                    ended_at: r.get(4)?,
                    focused_s: r.get(5)?,
                    idle_s: r.get(6)?,
                    distracted_s: r.get(7)?,
                    longest_run_s: r.get(8)?,
                    points: r.get(9)?,
                })
            },
        )
        .unwrap()
}

/// The sessions, oldest first: id and status.
fn sessions(db: &Db) -> Vec<(String, String)> {
    db.conn()
        .prepare("SELECT id, status FROM sessions ORDER BY started_at, id")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn runs(db: &Db, session: &str) -> Vec<(i64, i64, Option<String>)> {
    db.conn()
        .prepare(
            "SELECT started_at, ended_at, ended_by FROM runs WHERE session_id = ?1
             ORDER BY started_at, id",
        )
        .unwrap()
        .query_map([session], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn blocks(db: &Db) -> Vec<(String, Option<String>)> {
    db.conn()
        .prepare("SELECT rule_id, response FROM blocks ORDER BY at, id")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn total(db: &Db) -> i64 {
    db.conn()
        .query_row("SELECT COALESCE(SUM(total_points), 0) FROM tree", [], |r| {
            r.get(0)
        })
        .unwrap()
}

fn points_of(db: &Db, subject: &str) -> i64 {
    db.conn()
        .query_row(
            "SELECT points FROM subjects WHERE id = ?1",
            [subject],
            |r| r.get(0),
        )
        .unwrap()
}

fn day(db: &Db, date: &str) -> Option<(i64, i64, bool)> {
    db.conn()
        .query_row(
            "SELECT focused_s, goal_s, streak_day FROM daily WHERE date = ?1",
            [date],
            |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0)),
        )
        .optional()
        .unwrap()
}

fn session_days(db: &Db, session: &str) -> Vec<(String, i64)> {
    db.conn()
        .prepare("SELECT date, focused_s FROM session_days WHERE session_id = ?1 ORDER BY date")
        .unwrap()
        .query_map([session], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn open_id(db: &Db) -> String {
    db.open_session().unwrap().unwrap().id
}

fn lockins(events: &[Event]) -> Vec<(bool, String)> {
    events
        .iter()
        .filter_map(|e| match e {
            Event::Lockin(l) => Some((l.show, l.label.clone())),
            _ => None,
        })
        .collect()
}

fn inbox_counts(events: &[Event]) -> Vec<i64> {
    events
        .iter()
        .filter_map(|e| match e {
            Event::Inbox(c) => Some(c.count),
            _ => None,
        })
        .collect()
}

fn temp_dir(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("tilth-p5-{name}-{}", new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

// ---- seeds and settings ----

/// Patterns of the live rules of a garden with the first seeds, after `edit` by its user and a
/// launch, by label; the next launch changes nothing.
fn upgraded(name: &str, edit: &str, then: &str) -> Vec<(String, String)> {
    let dir = temp_dir(name);
    let path = dir.join("tilth.db");
    let launch = |sql: &str, at: i64| {
        let db = Db::open(&path, at).unwrap();
        let rules = db.list_rules().unwrap();
        assert_eq!(db.settings().unwrap()[p5::SEEDED_KEY], "2");
        db.conn().execute_batch(sql).unwrap();
        rules
    };
    launch(
        &format!(
            "UPDATE settings SET value = '1' WHERE key = 'rules.seeded';
             DELETE FROM rules WHERE label = 'Discord website';
             UPDATE rules SET pattern = 'reddit' WHERE label = 'Reddit'; {edit};"
        ),
        T0,
    );
    let first = launch(then, T0 + 1);
    if then.is_empty() {
        assert_eq!(launch("", T0 + 2), first);
    }
    let last = launch("", T0 + 3);
    std::fs::remove_dir_all(&dir).unwrap();
    last.into_iter().map(|r| (r.label, r.pattern)).collect()
}

#[test]
fn a_garden_with_the_first_seeds_gets_the_later_ones_once() {
    const WEB: &str = "Discord website";
    const PAGE: &str = "- Discord|\u{2022} Discord";
    let of = |rules: &[(String, String)], label: &str| {
        let found = rules.iter().find(|r| r.0 == label);
        found.map(|r| r.1.clone())
    };
    let after = |edit: &str, label: &str| of(&upgraded("later", edit, ""), label);
    let some = |s: &str| Some(s.to_string());

    let plain = upgraded("later", "", "");
    assert_eq!(of(&plain, "Reddit"), some("reddit|: r/"));
    assert_eq!(plain.len(), 13);
    assert_eq!(plain[12], (WEB.to_string(), PAGE.to_string()), "last");

    // A Reddit rule the user has touched stays.
    let edited = "UPDATE rules SET pattern = 'reddit|imgur' WHERE label = 'Reddit'";
    assert_eq!(after(edited, "Reddit"), some("reddit|imgur"));
    let off = "UPDATE rules SET enabled = 0 WHERE label = 'Reddit'";
    assert_eq!(after(off, "Reddit"), some("reddit"));
    let named = "UPDATE rules SET label = 'Time sink' WHERE label = 'Reddit'";
    assert_eq!(after(named, "Time sink"), some("reddit"));
    let gone = "UPDATE rules SET deleted_at = 5 WHERE label = 'Reddit'";
    assert_eq!(after(gone, "Reddit"), None);

    // Discord's page goes with the Discord rule.
    let off = "UPDATE rules SET enabled = 0 WHERE label = 'Discord'";
    assert_eq!(after(off, WEB), None);
    let gone = "UPDATE rules SET deleted_at = 5 WHERE label = 'Discord'";
    assert_eq!(after(gone, WEB), None);
    let edited = "UPDATE rules SET pattern = 'discord|slack' WHERE label = 'Discord'";
    assert_eq!(after(edited, WEB), some(PAGE));
    // The user has a title rule for it, or had one and turned it off or deleted it.
    for state in ["1, NULL", "0, NULL", "1, 5"] {
        let own = format!(
            "INSERT INTO rules (id, kind, match_on, pattern, label, enabled, deleted_at, updated_at,
               device_id, sort)
             VALUES ('own', 'block', 'title', 'Discord', 'Chat', {state}, {T0}, 'd', 90)"
        );
        assert_eq!(after(&own, WEB), None, "{state}");
    }
    // Deleted later, it never returns.
    let later = "UPDATE rules SET deleted_at = 5 WHERE label = 'Discord website'";
    assert_eq!(of(&upgraded("later", "", later), WEB), None);
}

#[test]
fn the_seeds_go_in_once_and_a_deleted_seed_stays_gone() {
    let dir = temp_dir("seeds");
    let path = dir.join("tilth.db");
    {
        let mut db = Db::open(&path, T0).unwrap();
        let rules = db.list_rules().unwrap();
        let labels: Vec<&str> = rules.iter().map(|r| r.label.as_str()).collect();
        assert_eq!(
            labels,
            [
                "Google Docs",
                "RevisionDojo",
                "Google Classroom",
                "Google Slides",
                "Google Sheets",
                "Google Search",
                "YouTube",
                "Instagram",
                "Discord",
                "Discord website",
                "Reddit",
                "X",
                "Steam"
            ]
        );
        for (i, r) in rules.iter().enumerate() {
            assert_eq!(r.sort, i as i64);
            assert!(r.enabled);
            assert_eq!(r.subject_id, None);
            assert_eq!(r.deleted_at, None);
            let kind = if i < 6 {
                RuleKind::Allow
            } else {
                RuleKind::Block
            };
            assert_eq!(r.kind, kind, "{}", r.label);
        }
        let flags: Vec<(&str, Flag)> = rules
            .iter()
            .filter_map(|r| r.flag.map(|f| (r.label.as_str(), f)))
            .collect();
        assert_eq!(
            flags,
            [("Google Search", Flag::Manual), ("YouTube", Flag::Mapped)]
        );
        let by_app: Vec<&str> = rules
            .iter()
            .filter(|r| r.match_on == MatchOn::App)
            .map(|r| r.label.as_str())
            .collect();
        assert_eq!(by_app, ["Discord", "Steam"]);
        assert_eq!(
            db.settings()
                .unwrap()
                .get(p5::SEEDED_KEY)
                .map(String::as_str),
            Some("2")
        );
        let yt = rule_id(&db, "YouTube");
        db.delete_rule(&yt, T0).unwrap();
    }
    {
        let db = Db::open(&path, T0 + 1).unwrap();
        let rules = db.list_rules().unwrap();
        assert_eq!(rules.len(), 12);
        assert!(rules.iter().all(|r| r.label != "YouTube"));
        let trash = db.list_trash(T0 + 1).unwrap();
        let trashed: Vec<&str> = trash.rules.iter().map(|r| r.label.as_str()).collect();
        assert_eq!(trashed, ["YouTube"]);
        assert_eq!(trash.rules[0].deleted_at, Some(T0));
    }
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn the_detection_settings_are_checked() {
    let mut db = db();
    assert!(db.tracker_on().unwrap() && db.lockin_on().unwrap());
    assert_eq!(db.idle_limit_s().unwrap(), 120);
    assert!(db.tracking().unwrap());
    db.set_tracker_available(false);
    assert!(!db.tracking().unwrap());
    let g = db.get_garden(None, T0).unwrap();
    assert_eq!(
        g.tracker,
        Tracker {
            on: true,
            available: false,
            titles: Titles::On,
        }
    );
    db.set_tracker_available(true);

    for key in [p5::TRACKER_KEY, p5::LOCKIN_KEY] {
        for bad in ["yes", "true", "", "01", " 1", "2"] {
            assert_eq!(
                db.set_setting(key, bad, T0).unwrap_err().0,
                p5::BAD_SWITCH,
                "{key} {bad:?}"
            );
        }
    }
    db.set_setting(p5::TRACKER_KEY, "0", T0).unwrap();
    db.set_setting(p5::LOCKIN_KEY, "0", T0).unwrap();
    assert!(!db.tracker_on().unwrap() && !db.lockin_on().unwrap());
    assert!(!db.tracking().unwrap());
    assert_eq!(
        db.get_garden(None, T0).unwrap().tracker,
        Tracker {
            on: false,
            available: true,
            titles: Titles::On,
        }
    );
    db.set_setting(p5::TRACKER_KEY, "1", T0).unwrap();
    assert!(db.tracking().unwrap());

    for bad in [
        "29",
        "1801",
        "-60",
        "60.5",
        " 60",
        "abc",
        "",
        "123456789",
        "0000018000",
    ] {
        assert_eq!(
            db.set_setting(p5::IDLE_KEY, bad, T0).unwrap_err().0,
            p5::BAD_IDLE,
            "{bad:?}"
        );
    }
    db.set_setting(p5::IDLE_KEY, "30", T0).unwrap();
    assert_eq!(db.idle_limit_s().unwrap(), 30);
    db.set_setting(p5::IDLE_KEY, "1800", T0).unwrap();
    assert_eq!(db.idle_limit_s().unwrap(), 1800);
    db.set_setting(p5::IDLE_KEY, "0300", T0).unwrap();
    assert_eq!(
        db.settings().unwrap().get(p5::IDLE_KEY).map(String::as_str),
        Some("300"),
        "kept as plain digits"
    );
    // Any number of leading zeros, as the twin's checkIdle takes them.
    db.set_setting(p5::IDLE_KEY, "000000120", T0).unwrap();
    assert_eq!(db.idle_limit_s().unwrap(), 120);
    db.set_setting(p5::IDLE_KEY, "0300", T0).unwrap();
    assert_eq!(db.classifier().unwrap().idle_limit_s, 300);

    for key in [p5::SEEDED_KEY, "Rules.Seeded", " rules.seeded "] {
        assert_eq!(
            db.set_setting(key, "0", T0).unwrap_err().0,
            "That setting cannot be changed."
        );
    }
}

// ---- rules ----

#[test]
fn rules_are_checked_and_kept() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    let mut khan = input("allow", "title", " Khan Academy|khanacademy ", "  Khan  ");
    khan.subject_id = Some(econ.clone());
    let r = db.create_rule(&khan, T0).unwrap();
    assert_eq!(
        (
            r.kind,
            r.match_on,
            r.pattern.as_str(),
            r.label.as_str(),
            r.subject_id.as_deref(),
            r.enabled,
            r.flag,
            r.sort
        ),
        (
            RuleKind::Allow,
            MatchOn::Title,
            "Khan Academy|khanacademy",
            "Khan",
            None,
            true,
            None,
            13
        ),
        "trimmed, after the seeds, an allow rule keeps no subject"
    );

    let refused = |db: &mut Db, i: RuleInput| db.create_rule(&i, T0).unwrap_err().0;
    let with_flag = |kind: &str, flag: &str| {
        let mut i = input(kind, "title", "p", "l");
        i.flag = Some(flag.into());
        i
    };
    assert_eq!(
        refused(&mut db, input("allowed", "title", "p", "l")),
        p5::BAD_RULE
    );
    assert_eq!(
        refused(&mut db, input("block", "url", "p", "l")),
        p5::BAD_RULE
    );
    assert_eq!(refused(&mut db, with_flag("allow", "mapped")), p5::BAD_RULE);
    assert_eq!(refused(&mut db, with_flag("block", "manual")), p5::BAD_RULE);
    assert_eq!(refused(&mut db, with_flag("block", "Mapped")), p5::BAD_RULE);
    assert_eq!(refused(&mut db, with_flag("allow", "")), p5::BAD_RULE);
    let mut flagged_map = with_flag("map", "manual");
    flagged_map.subject_id = Some(econ.clone());
    assert_eq!(refused(&mut db, flagged_map), p5::BAD_RULE);
    assert_eq!(
        refused(&mut db, input("block", "title", "  ", "l")),
        p5::NEED_TEXT
    );
    assert_eq!(
        refused(&mut db, input("block", "title", "p", "")),
        p5::NEED_TEXT
    );
    assert_eq!(
        refused(&mut db, input("block", "title", "p", "a\u{7}b")),
        p5::NEED_TEXT
    );
    assert_eq!(
        refused(&mut db, input("block", "title", "a\nb", "l")),
        p5::NEED_TEXT
    );
    let long = "é".repeat(81);
    assert_eq!(
        refused(&mut db, input("block", "title", &long, "l")),
        p5::NEED_TEXT
    );
    db.create_rule(&input("block", "title", &"é".repeat(80), "l"), T0)
        .unwrap();
    assert_eq!(
        refused(&mut db, input("map", "title", "HSK", "HSK")),
        p5::RULE_SUBJECT
    );
    let mut unknown = input("map", "title", "HSK", "HSK");
    unknown.subject_id = Some("nope".into());
    assert_eq!(refused(&mut db, unknown), p5::RULE_SUBJECT);
    let gone = subject(&mut db, "Gone");
    db.delete_subject(&gone, T0).unwrap();
    let mut to_gone = input("map", "title", "HSK", "HSK");
    to_gone.subject_id = Some(gone);
    assert_eq!(refused(&mut db, to_gone), p5::RULE_SUBJECT);

    // A map rule, then changes to it.
    let map = map_rule(&mut db, &econ, "Mandarin|HSK");
    let patch: RulePatch =
        serde_json::from_str(r#"{"label": "Chinese", "enabled": false}"#).unwrap();
    let r = db.update_rule(&map, &patch, T0 + 1).unwrap();
    assert_eq!(
        (r.label.as_str(), r.enabled, r.subject_id.as_deref()),
        ("Chinese", false, Some(econ.as_str()))
    );
    let clear: RulePatch = serde_json::from_str(r#"{"subjectId": null}"#).unwrap();
    assert_eq!(clear.subject_id, Some(None));
    assert_eq!(
        db.update_rule(&map, &clear, T0).unwrap_err().0,
        p5::RULE_SUBJECT
    );
    let to_block: RulePatch =
        serde_json::from_str(r#"{"kind": "block", "flag": "mapped"}"#).unwrap();
    let r = db.update_rule(&map, &to_block, T0).unwrap();
    assert_eq!(
        (r.kind, r.flag, r.subject_id),
        (RuleKind::Block, Some(Flag::Mapped), None),
        "a block rule keeps no subject"
    );
    let no_flag: RulePatch = serde_json::from_str(r#"{"flag": null}"#).unwrap();
    assert_eq!(db.update_rule(&map, &no_flag, T0).unwrap().flag, None);
    let empty: RulePatch = serde_json::from_str("{}").unwrap();
    assert_eq!((empty.subject_id, empty.flag), (None, None));
    let bad: RulePatch = serde_json::from_str(r#"{"matchOn": "url"}"#).unwrap();
    assert_eq!(db.update_rule(&map, &bad, T0).unwrap_err().0, p5::BAD_RULE);

    // Delete, the trash, restore, reorder.
    let docs = rule_id(&db, "Google Docs");
    db.delete_rule(&docs, T0 + 2).unwrap();
    assert_eq!(db.delete_rule(&docs, T0).unwrap_err().0, p5::GONE_RULE);
    assert_eq!(
        db.update_rule(&docs, &patch, T0).unwrap_err().0,
        p5::GONE_RULE
    );
    assert_eq!(
        db.update_rule("nope", &patch, T0).unwrap_err().0,
        p5::GONE_RULE
    );
    assert!(db.list_rules().unwrap().iter().all(|r| r.id != docs));
    assert_eq!(db.list_trash(T0).unwrap().rules[0].id, docs);
    db.restore(Kind::Rule, &docs, T0 + 3).unwrap();
    let rules = db.list_rules().unwrap();
    assert_eq!(rules.last().unwrap().id, docs, "a restored rule goes last");
    assert_eq!(
        db.restore(Kind::Rule, &docs, T0).unwrap_err().0,
        "That is not in the trash."
    );
    let first = rules[0].id.clone();
    db.reorder_rules(&[docs.clone(), first.clone()], T0 + 4)
        .unwrap();
    let order: Vec<String> = db.list_rules().unwrap().into_iter().map(|r| r.id).collect();
    assert_eq!(&order[..2], [docs.clone(), first]);
    let sorts: Vec<i64> = db.list_rules().unwrap().iter().map(|r| r.sort).collect();
    assert_eq!(sorts, (0..order.len() as i64).collect::<Vec<_>>());
    db.delete_rule(&docs, T0 + 5).unwrap();
    assert_eq!(
        db.reorder_rules(std::slice::from_ref(&docs), T0)
            .unwrap_err()
            .0,
        p5::GONE_RULE
    );
}

#[test]
fn the_classifier_reads_the_live_rules() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    let chinese = subject(&mut db, "Chinese");
    let hsk = map_rule(&mut db, &chinese, "HSK");
    let sample = |title: &str| Sample {
        app: "chrome".into(),
        title: title.into(),
        idle_s: 0,
    };
    let c = db.classifier().unwrap();
    assert!(!c.manual_open);
    assert_eq!(
        c.classify(&sample("Essay - Google Docs")),
        class(State::Study, None, Some(&rule_id(&db, "Google Docs")))
    );
    assert_eq!(
        c.classify(&sample("supply curve - Google Search")).state,
        State::Neutral,
        "Google Search counts only in a manual session"
    );
    let yt = rule_id(&db, "YouTube");
    assert_eq!(
        c.classify(&sample("Cats - YouTube")),
        class(State::Distract, None, Some(&yt))
    );
    assert_eq!(
        c.classify(&sample("HSK 4 listening - YouTube")),
        class(State::Study, Some(&chinese), Some(&hsk)),
        "YouTube counts when a map rule matches"
    );
    assert_eq!(
        c.classify(&Sample {
            idle_s: 120,
            ..sample("Essay - Google Docs")
        }),
        of(State::Idle)
    );
    assert_eq!(
        c.classify(&Sample {
            app: "Discord.exe".into(),
            title: "general".into(),
            idle_s: 0
        }),
        class(State::Distract, None, Some(&rule_id(&db, "Discord")))
    );

    db.start_session(&econ, T0).unwrap();
    let c = db.classifier().unwrap();
    assert!(c.manual_open);
    assert_eq!(
        c.classify(&sample("supply curve - Google Search")).state,
        State::Study
    );
    db.stop_session(0, T0 + MIN_MS).unwrap();

    // An archived subject's map rules, disabled rules and deleted rules take no part.
    db.archive_subject(&chinese, true, T0).unwrap();
    assert_eq!(
        db.classifier()
            .unwrap()
            .classify(&sample("HSK 4 listening - YouTube"))
            .state,
        State::Distract
    );
    let off: RulePatch = serde_json::from_str(r#"{"enabled": false}"#).unwrap();
    db.update_rule(&yt, &off, T0).unwrap();
    assert_eq!(
        db.classifier()
            .unwrap()
            .classify(&sample("Cats - YouTube"))
            .state,
        State::Neutral
    );
    db.delete_rule(&rule_id(&db, "Google Docs"), T0).unwrap();
    assert_eq!(
        db.classifier()
            .unwrap()
            .classify(&sample("Essay - Google Docs"))
            .state,
        State::Neutral
    );
    db.set_setting(p5::IDLE_KEY, "300", T0).unwrap();
    assert_eq!(
        db.classifier()
            .unwrap()
            .classify(&Sample {
                idle_s: 299,
                ..sample("x")
            })
            .state,
        State::Neutral
    );
}

// ---- manual sessions on samples ----

#[test]
fn a_manual_session_follows_its_samples() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    let ig = rule_id(&db, "Instagram");
    db.set_setting(p5::LOCKIN_KEY, "0", T0).unwrap();
    let s = db.start_session(&econ, T0).unwrap();
    assert_eq!(db.drive(T0).unwrap(), Some((s.id.clone(), Drive::Samples)));
    db.take_events();
    // 12 minutes of study and neutral time, saved each minute.
    // The first sample covers 0 and sets the origin.
    db.apply_sample(&of(State::Study), T0).unwrap();
    let mut at = feed(&mut db, &of(State::Study), T0, 120);
    at = feed(&mut db, &of(State::Neutral), at, 24);
    assert_eq!(at, T0 + 12 * MIN_MS);
    let events = db.take_events();
    let samples = events
        .iter()
        .filter(|e| matches!(e, Event::Sample(s) if s.source == Source::Manual))
        .count();
    assert_eq!(samples, 145, "the origin sample and 144 more");
    let ticks: Vec<i64> = events
        .iter()
        .filter_map(|e| match e {
            Event::Tick(_) => Some(0),
            _ => None,
        })
        .collect();
    assert!(
        ticks.is_empty(),
        "the database queues no ticks: the ticker sends save's"
    );
    let open = db.open_session().unwrap().unwrap();
    assert_eq!(
        (open.focused_s, open.points, open.state),
        (720, 12, Some(State::Neutral))
    );
    assert_eq!(points_of(&db, &econ), 12);
    // A minute idle and a minute distracted: no focus, the run ends.
    at = feed(&mut db, &of(State::Idle), at, 12);
    at = feed(&mut db, &class(State::Distract, None, Some(&ig)), at, 12);
    let r = row(&db, &s.id);
    assert_eq!((r.focused_s, r.idle_s, r.distracted_s), (720, 60, 60));
    assert_eq!(
        runs(&db, &s.id),
        [(T0, T0 + 720 * SEC, Some(ended_by::IDLE.to_string()))]
    );
    // A minute more of study, then Stop.
    let restart = at;
    at = feed(&mut db, &of(State::Study), at, 12);
    let (stop, tick, _) = db.stop_session(999, at + 2 * SEC).unwrap();
    assert!(stop.counted);
    assert_eq!(
        (stop.session.focused_s, tick.focused_s),
        (780, 780),
        "the clock's seconds count nothing once samples drive it"
    );
    let r = row(&db, &s.id);
    assert_eq!(
        (r.status.as_str(), r.ended_at, r.longest_run_s, r.points),
        ("planted", Some(T0 + 902 * SEC), 720, 13),
        "a session samples drive ends at its Stop"
    );
    assert_eq!(
        runs(&db, &s.id),
        [
            (T0, T0 + 720 * SEC, Some(ended_by::IDLE.to_string())),
            (
                restart,
                restart + 60 * SEC,
                Some(ended_by::STOP.to_string())
            )
        ]
    );
    assert_eq!(session_days(&db, &s.id), [("2027-01-15".to_string(), 780)]);
}

#[test]
fn the_run_bonus_follows_the_runs() {
    // 40 unbroken minutes: minutes 26 to 40 get x1.25.
    let mut db1 = db();
    let econ = subject(&mut db1, "Econ");
    db1.start_session(&econ, T0).unwrap();
    // The first sample covers 0 and sets the origin.
    db1.apply_sample(&of(State::Study), T0).unwrap();
    let at = feed(&mut db1, &of(State::Study), T0, 480);
    let (stop, ..) = db1.stop_session(0, at).unwrap();
    assert_eq!((stop.session.focused_s, stop.session.points), (2400, 43));

    // 20 minutes, one idle sample, 20 minutes: no run passes 25 minutes.
    let mut db2 = db();
    let econ = subject(&mut db2, "Econ");
    db2.start_session(&econ, T0).unwrap();
    // The first sample covers 0 and sets the origin.
    db2.apply_sample(&of(State::Study), T0).unwrap();
    let mut at = feed(&mut db2, &of(State::Study), T0, 240);
    at = feed(&mut db2, &of(State::Idle), at, 1);
    at = feed(&mut db2, &of(State::Study), at, 240);
    let (stop, ..) = db2.stop_session(0, at).unwrap();
    assert_eq!((stop.session.focused_s, stop.session.points), (2400, 40));
    assert_eq!(row(&db2, &stop.session.id).longest_run_s, 1200);

    // A sleep gap ends the run too, and counts nothing.
    let mut db3 = db();
    let econ = subject(&mut db3, "Econ");
    db3.start_session(&econ, T0).unwrap();
    // The first sample covers 0 and sets the origin.
    db3.apply_sample(&of(State::Study), T0).unwrap();
    let mut at = feed(&mut db3, &of(State::Study), T0, 240);
    at += 31 * SEC;
    db3.apply_sample(&of(State::Study), at).unwrap();
    at = feed(&mut db3, &of(State::Study), at, 240);
    let (stop, ..) = db3.stop_session(0, at).unwrap();
    assert_eq!((stop.session.focused_s, stop.session.points), (2400, 40));
    let ends: Vec<Option<String>> = runs(&db3, &stop.session.id)
        .into_iter()
        .map(|r| r.2)
        .collect();
    assert_eq!(
        ends,
        [
            Some(ended_by::SLEEP.to_string()),
            Some(ended_by::STOP.to_string())
        ]
    );
}

#[test]
fn with_the_tracker_off_a_session_keeps_the_clock() {
    for off in ["setting", "unavailable"] {
        let mut db = db();
        if off == "setting" {
            db.set_setting(p5::TRACKER_KEY, "0", T0).unwrap();
        } else {
            db.set_tracker_available(false);
        }
        let econ = subject(&mut db, "Econ");
        let s = db.start_session(&econ, T0).unwrap();
        assert_eq!(db.drive(T0).unwrap(), Some((s.id.clone(), Drive::Clock)));
        db.take_events();
        // Samples count nothing and open nothing.
        feed(&mut db, &of(State::Idle), T0, 12);
        assert!(db.take_events().is_empty());
        for m in 1..=12 {
            db.tick(60, T0 + m * MIN_MS).unwrap();
        }
        let (stop, ..) = db.stop_session(0, T0 + 12 * MIN_MS).unwrap();
        assert_eq!(
            (
                stop.session.focused_s,
                stop.session.points,
                stop.session.idle_s
            ),
            (720, 12, 0)
        );
        assert_eq!(
            runs(&db, &s.id),
            [(T0, T0 + 720 * SEC, Some(ended_by::STOP.to_string()))]
        );
        assert_eq!(row(&db, &s.id).ended_at, Some(T0 + 720 * SEC));
    }
}

// ---- auto sessions ----

#[test]
fn an_auto_session_opens_on_study_and_closes_to_the_inbox() {
    let mut db = db();
    let chinese = subject(&mut db, "Chinese");
    let hsk = map_rule(&mut db, &chinese, "HSK");
    db.take_events();
    // NEUTRAL and IDLE open nothing.
    let mut at = feed(&mut db, &of(State::Neutral), T0, 3);
    at = feed(&mut db, &of(State::Idle), at, 3);
    assert!(db.open_session().unwrap().is_none());
    assert!(db.take_events().is_empty());
    // A STUDY sample opens one at its time; it covers nothing.
    let study = class(State::Study, Some(&chinese), Some(&hsk));
    let opened = at + STEP;
    at = feed(&mut db, &study, at, 145);
    let open = db.open_session().unwrap().unwrap();
    assert_eq!(
        (
            open.source,
            open.started_at,
            open.focused_s,
            open.subject_id.as_deref()
        ),
        (Source::Auto, opened, 720, Some(chinese.as_str()))
    );
    let last_study = at;
    // NEUTRAL time is not focus and ends the run; five minutes on, it closes.
    at = feed(&mut db, &of(State::Neutral), at, 59);
    assert!(db.open_session().unwrap().is_some());
    db.save(last_study + 300 * SEC - 1).unwrap();
    assert!(db.open_session().unwrap().is_some());
    db.save(last_study + 300 * SEC).unwrap();
    assert!(db.open_session().unwrap().is_none());
    assert!(at < last_study + 300 * SEC);
    let r = row(&db, &open.id);
    assert_eq!(
        r,
        Row {
            status: "inbox".into(),
            subject: Some(chinese.clone()),
            source: "auto".into(),
            started_at: opened,
            ended_at: Some(last_study),
            focused_s: 720,
            idle_s: 0,
            distracted_s: 0,
            longest_run_s: 720,
            points: 0,
        }
    );
    assert_eq!(
        runs(&db, &open.id),
        [(opened, last_study, Some(ended_by::NEUTRAL.to_string()))]
    );
    // It credits nothing until it is planted.
    assert_eq!((total(&db), points_of(&db, &chinese)), (0, 0));
    assert!(session_days(&db, &open.id).is_empty());
    assert_eq!(day(&db, "2027-01-15"), None);
    let events = db.take_events();
    assert_eq!(inbox_counts(&events), [1]);
    assert!(events.iter().all(|e| match e {
        Event::Sample(s) => s.source == Source::Auto,
        _ => true,
    }));
    assert_eq!(db.inbox_count().unwrap(), 1);
    assert_eq!(db.get_garden(None, at).unwrap().inbox_count, 1);
    let inbox = db.list_inbox().unwrap();
    assert_eq!(
        inbox,
        [InboxSession {
            id: open.id.clone(),
            subject_id: Some(chinese),
            started_at: opened,
            ended_at: last_study,
            focused_s: 720,
            idle_s: 0,
            distracted_s: 0,
            longest_run_s: 720,
            runs: vec![(opened, last_study)],
        }]
    );
}

#[test]
fn a_short_auto_session_is_discarded_and_the_next_study_opens_another() {
    let mut db = db();
    let first_open = T0 + STEP;
    let mut at = feed(&mut db, &of(State::Study), T0, 61);
    let first = open_id(&db);
    // Idle and distracted time after the last STUDY sample is not kept.
    at = feed(&mut db, &of(State::Idle), at, 6);
    let last_study = at - 6 * STEP;
    assert_eq!(row(&db, &first).idle_s, 0);
    // Past five minutes, the next sample closes it first.
    at = last_study + 300 * SEC + STEP;
    db.apply_sample(&of(State::Study), at).unwrap();
    let r = row(&db, &first);
    assert_eq!(
        (
            r.status.as_str(),
            r.started_at,
            r.ended_at,
            r.focused_s,
            r.idle_s,
            r.subject
        ),
        ("discarded", first_open, Some(last_study), 300, 0, None)
    );
    let second = open_id(&db);
    assert_eq!(
        sessions(&db),
        [
            (first.clone(), "discarded".to_string()),
            (second.clone(), "open".to_string())
        ]
    );
    assert_eq!(row(&db, &second).started_at, at);
    assert!(
        db.take_events()
            .iter()
            .all(|e| !matches!(e, Event::Inbox(_)))
    );
}

#[test]
fn an_auto_session_takes_the_subject_it_saw_most() {
    let mut db = db();
    let a = subject(&mut db, "A");
    let b = subject(&mut db, "B");
    let on = |s: &str| class(State::Study, Some(s), None);
    let subject_now = |db: &Db| db.open_session().unwrap().unwrap().subject_id;
    // Opened by A (0 s), then B 10 s and A 10 s: a tie goes to the one seen first.
    let mut at = feed(&mut db, &on(&a), T0, 1);
    at = feed(&mut db, &on(&b), at, 2);
    assert_eq!(subject_now(&db), Some(b.clone()));
    at = feed(&mut db, &on(&a), at, 2);
    assert_eq!(subject_now(&db), Some(a.clone()));
    at = feed(&mut db, &on(&b), at, 1);
    assert_eq!(subject_now(&db), Some(b.clone()));
    // Unmapped STUDY time counts as focus but names no subject.
    at = feed(&mut db, &of(State::Study), at, 100);
    assert_eq!(subject_now(&db), Some(b.clone()));
    let id = open_id(&db);
    db.save(at).unwrap();
    assert_eq!(row(&db, &id).subject, Some(b));

    // With no map rule seen, it is Unsorted.
    let mut db = self::db();
    let at = feed(&mut db, &of(State::Study), T0, 200);
    let id = open_id(&db);
    db.stop_session(0, at).unwrap();
    assert_eq!(row(&db, &id).subject, None);
    assert_eq!(row(&db, &id).status, "inbox");
}

#[test]
fn a_manual_start_closes_an_open_auto_session() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    let mut at = feed(&mut db, &of(State::Study), T0, 145);
    let auto = open_id(&db);
    let last_study = at;
    at = feed(&mut db, &of(State::Neutral), at, 4);
    db.take_events();
    let manual = db.start_session(&econ, at).unwrap();
    let r = row(&db, &auto);
    assert_eq!(
        (r.status.as_str(), r.ended_at, r.focused_s),
        ("inbox", Some(last_study), 720)
    );
    assert_eq!(runs(&db, &auto).last().unwrap().1, last_study);
    assert_eq!(open_id(&db), manual.id);
    assert_eq!(db.drive(at).unwrap(), Some((manual.id, Drive::Samples)));
    assert_eq!(inbox_counts(&db.take_events()), [1]);

    // Archived subjects are refused before anything closes.
    let mut db = self::db();
    let old = subject(&mut db, "Old");
    db.archive_subject(&old, true, T0).unwrap();
    feed(&mut db, &of(State::Study), T0, 10);
    let auto = open_id(&db);
    assert_eq!(db.start_session(&old, T0 + MIN_MS).unwrap_err().0, ARCHIVED);
    assert_eq!(row(&db, &auto).status, "open");
}

#[test]
fn stop_and_a_launch_close_an_auto_session() {
    // Stop: it closes at its last STUDY sample ('stop'), crediting nothing.
    let mut db = db();
    let at = feed(&mut db, &of(State::Study), T0, 145);
    let id = open_id(&db);
    let (stop, tick, goal) = db.stop_session(0, at + 20 * SEC).unwrap();
    assert!(stop.counted && stop.planted.is_none() && goal.is_none());
    assert_eq!((stop.session.source, tick.points_delta), (Source::Auto, 0));
    let r = row(&db, &id);
    assert_eq!((r.status.as_str(), r.ended_at), ("inbox", Some(at)));
    assert_eq!(
        runs(&db, &id).last().unwrap().2.as_deref(),
        Some(ended_by::STOP)
    );

    // A launch: the next one closes it where its row stood at the last save.
    let dir = temp_dir("launch");
    let path = dir.join("tilth.db");
    let id = {
        let mut db = Db::open(&path, T0).unwrap();
        db.set_date_of(|ms| streak::fixed_zone(ms, 0));
        db.set_tracker_available(true);
        feed(&mut db, &of(State::Study), T0, 160);
        open_id(&db)
    };
    let mut db = Db::open(&path, T0 + HOUR_MS).unwrap();
    assert_eq!(db.close_open_sessions(T0 + HOUR_MS).unwrap(), 1);
    let r = row(&db, &id);
    // Saved last at T0 + 13 min: opened at T0 + 5 s, so 775 s of focus.
    assert_eq!(
        (r.status.as_str(), r.ended_at, r.focused_s),
        ("inbox", Some(T0 + 780 * SEC), 775)
    );
    assert_eq!(
        runs(&db, &id).last().unwrap().2.as_deref(),
        Some(ended_by::RESTART)
    );
    assert!(db.open_session().unwrap().is_none());
    drop(db);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn an_auto_session_never_shows_the_overlay() {
    let mut db = db();
    let yt = rule_id(&db, "YouTube");
    let mut at = feed(&mut db, &of(State::Study), T0, 20);
    at = feed(&mut db, &class(State::Distract, None, Some(&yt)), at, 20);
    let id = open_id(&db);
    assert!(blocks(&db).is_empty());
    assert!(lockins(&db.take_events()).is_empty());
    assert!(db.lockin_showing(at).unwrap().is_none());
    assert_eq!(
        db.lockin_respond("back", at).unwrap_err().0,
        p5::NOT_SHOWING
    );
    // Distracted time between STUDY samples is kept.
    at = feed(&mut db, &of(State::Study), at, 1);
    db.save(at).unwrap();
    assert_eq!(row(&db, &id).distracted_s, 100);
}

// ---- the inbox ----

/// An auto session of `samples` STUDY samples on `subject` from `from` (the first opens it),
/// stopped: in the inbox when it reached 10 minutes. Returns its id.
fn auto_session(db: &mut Db, subject: Option<&str>, from: i64, samples: i64) -> String {
    let c = class(State::Study, subject, None);
    let at = feed(db, &c, from, samples);
    let id = open_id(db);
    db.stop_session(0, at).unwrap();
    db.take_events();
    id
}

#[test]
fn a_detected_session_grows_no_leaves_until_it_is_planted() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    let week = |db: &mut Db, now: i64| {
        let g = db.get_garden(None, now).unwrap();
        let s = g.subjects.into_iter().find(|s| s.id == econ).unwrap();
        (s.week, s.minutes_7d, s.last_studied_at)
    };
    let none = ([0; 7], 0, None);
    // 15 minutes detected and saved, still open.
    let at = feed(&mut db, &class(State::Study, Some(&econ), None), T0, 181);
    db.save(at).unwrap();
    let id = open_id(&db);
    assert_eq!(row(&db, &id).focused_s, 900);
    assert_eq!(week(&mut db, at), none, "open");
    db.stop_session(0, at).unwrap();
    assert_eq!(row(&db, &id).status, "inbox");
    assert_eq!(week(&mut db, at), none, "in the inbox");
    db.resolve_inbox(&id, "plant", None, None, at).unwrap();
    let (days, minutes, last) = week(&mut db, at);
    assert_eq!((days, minutes), ([15, 0, 0, 0, 0, 0, 0], 15));
    assert!(last.is_some());
}

#[test]
fn planting_from_the_inbox_credits_its_minutes_now() {
    let mut db = db();
    let chinese = subject(&mut db, "Chinese");
    db.set_setting("goal.5", "5", T0).unwrap();
    // 30 unbroken minutes, from T0 + 5 s.
    let id = auto_session(&mut db, Some(&chinese), T0, 361);
    assert_eq!(row(&db, &id).focused_s, 1800);
    let now = T0 + 2 * HOUR_MS;
    let done = db.resolve_inbox(&id, "plant", None, None, now).unwrap();
    // Minutes 1-5 x1, 6-25 x1.1 (the goal met), 26-30 x1.375 (and the run's 25 minutes).
    let r = row(&db, &id);
    assert_eq!((r.status.as_str(), r.points), ("planted", 33));
    assert_eq!((points_of(&db, &chinese), total(&db)), (33, 33));
    assert_eq!(session_days(&db, &id), [("2027-01-15".to_string(), 1800)]);
    assert_eq!(day(&db, "2027-01-15"), Some((1800, 300, true)));
    let planted = done.planted.unwrap();
    assert_eq!(
        (planted.session_id.as_str(), planted.planted_at),
        (id.as_str(), now)
    );
    assert!(planted.is_new);
    assert!(done.sessions.is_empty());
    let events = db.take_events();
    assert!(matches!(&events[0], Event::Planted(p) if *p == planted));
    assert!(matches!(&events[1], Event::Goal(g) if g.date == "2027-01-15" && g.goal_s == 300));
    assert_eq!(inbox_counts(&events), [0]);
    assert_eq!(db.inbox_count().unwrap(), 0);
    let g = db.get_garden(None, now).unwrap();
    assert_eq!(g.plants.len(), 1);
    assert!(g.streak.current >= 1);
    // A session planted from the inbox is gone from it.
    assert_eq!(
        db.resolve_inbox(&id, "plant", None, None, now)
            .unwrap_err()
            .0,
        p5::NOT_IN_INBOX
    );
}

#[test]
fn an_inbox_plant_that_reaches_a_milestone_is_its_legendary() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    // 100 hours less 5 minutes, counted on a past day. The garden opened with the decorations
    // to 90 hours.
    db.conn()
        .execute(
            "INSERT INTO daily (date, focused_s, goal_s, streak_day, freeze_used, updated_at)
             VALUES ('2027-01-11', ?1, 7200, 1, 0, ?2)",
            params![100 * 3600 - 300, T0],
        )
        .unwrap();
    db.catch_up(T0).unwrap();
    let id = auto_session(&mut db, Some(&econ), T0, 145);
    let done = db
        .resolve_inbox(&id, "plant", None, None, T0 + HOUR_MS)
        .unwrap();
    let planted = done.planted.unwrap();
    assert_eq!(
        (planted.species.as_str(), planted.rarity),
        ("glasswing-sapling", Rarity::Legendary)
    );
    let animals: Vec<String> = db
        .get_garden(None, T0 + HOUR_MS)
        .unwrap()
        .unlocks
        .into_iter()
        .filter(|u| u.kind == "animal")
        .map(|u| u.r#ref)
        .collect();
    assert!(animals.iter().any(|a| a == "owl"), "{animals:?}");
}

#[test]
fn an_inbox_plant_that_reaches_a_mark_earns_its_decoration() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    let decor = |db: &Db| -> Vec<(String, i64)> {
        let all = db.unlocks().unwrap().into_iter();
        all.filter(|u| u.kind == "decor")
            .map(|u| (u.r#ref, u.at))
            .collect()
    };
    let id = auto_session(&mut db, Some(&econ), T0, 145);
    let focused = row(&db, &id).focused_s;
    // The session's focused time is just what 30 hours want.
    db.conn()
        .execute(
            "INSERT INTO daily (date, focused_s, goal_s, streak_day, freeze_used, updated_at)
             VALUES ('2027-01-11', ?1, 7200, 1, 0, ?2)",
            params![30 * 3600 - focused, T0],
        )
        .unwrap();
    db.get_garden(None, T0 + HOUR_MS).unwrap();
    assert_eq!(decor(&db), [], "waiting in the inbox it earns nothing");
    // Planted by the call alone: nothing reads the garden after it.
    db.resolve_inbox(&id, "plant", None, None, T0 + 2 * HOUR_MS)
        .unwrap();
    assert_eq!(decor(&db), [("bench".to_string(), T0 + 2 * HOUR_MS)]);
}

#[test]
fn an_inbox_session_lands_on_the_days_it_happened() {
    let mut db = db();
    let chinese = subject(&mut db, "Chinese");
    // Thursday's goal is 5 minutes; Friday's stays 120.
    db.set_setting("goal.4", "5", T0).unwrap();
    // 40 minutes from Thursday 23:30:05 UTC to Friday 00:10:05.
    let from = T0 - 8 * HOUR_MS - 30 * MIN_MS;
    let id = auto_session(&mut db, Some(&chinese), from, 481);
    assert_eq!(row(&db, &id).focused_s, 2400);
    db.resolve_inbox(&id, "plant", None, None, T0).unwrap();
    // Thursday: minutes 1-5 x1, 6-25 x1.1, 26-29 x1.375; Friday: 30-40 x1.25.
    assert_eq!(row(&db, &id).points, 46);
    assert_eq!(
        session_days(&db, &id),
        [
            ("2027-01-14".to_string(), 1795),
            ("2027-01-15".to_string(), 605)
        ]
    );
    assert_eq!(day(&db, "2027-01-14"), Some((1795, 300, true)));
    assert_eq!(day(&db, "2027-01-15"), Some((605, 7200, false)));
    let events = db.take_events();
    assert!(
        events.iter().all(|e| !matches!(e, Event::Goal(_))),
        "only today's goal is reported"
    );
    // The streak counts the past day it lifted to its goal.
    assert_eq!(db.get_garden(None, T0).unwrap().streak.current, 1);
}

#[test]
fn inbox_actions_check_what_they_are_given() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    let old = subject(&mut db, "Old");
    let gone = subject(&mut db, "Gone");
    let id = auto_session(&mut db, None, T0, 200);
    let now = T0 + HOUR_MS;
    assert_eq!(
        db.resolve_inbox(&id, "water", None, None, now)
            .unwrap_err()
            .0,
        p5::BAD_ACTION
    );
    assert_eq!(
        db.resolve_inbox("nope", "plant", None, None, now)
            .unwrap_err()
            .0,
        p5::NOT_IN_INBOX
    );
    assert_eq!(
        db.resolve_inbox(&id, "plant", None, None, now)
            .unwrap_err()
            .0,
        p5::PICK_SUBJECT,
        "Unsorted needs a subject"
    );
    db.archive_subject(&old, true, T0).unwrap();
    db.delete_subject(&gone, T0).unwrap();
    assert_eq!(
        db.resolve_inbox(&id, "plant", Some(&old), None, now)
            .unwrap_err()
            .0,
        ARCHIVED
    );
    assert_eq!(
        db.resolve_inbox(&id, "plant", Some(&gone), None, now)
            .unwrap_err()
            .0,
        GONE_SUBJECT
    );
    assert_eq!(
        db.resolve_inbox(&id, "reassign", None, None, now)
            .unwrap_err()
            .0,
        p5::PICK_SUBJECT
    );
    for at in [None, Some(T0), Some(T0 + STEP), Some(T0 + 1000 * SEC)] {
        assert_eq!(
            db.resolve_inbox(&id, "split", None, at, now).unwrap_err().0,
            p5::SPLIT_OUTSIDE,
            "{at:?}"
        );
    }
    assert_eq!(row(&db, &id).status, "inbox", "nothing changed");
    let done = db
        .resolve_inbox(&id, "reassign", Some(&econ), None, now)
        .unwrap();
    assert!(done.planted.is_none());
    assert_eq!(done.sessions[0].subject_id.as_deref(), Some(econ.as_str()));
    assert!(
        db.take_events().is_empty(),
        "the inbox count did not change"
    );
    // A session whose own subject was archived needs one picked.
    db.archive_subject(&econ, true, now).unwrap();
    assert_eq!(
        db.resolve_inbox(&id, "plant", None, None, now)
            .unwrap_err()
            .0,
        p5::PICK_SUBJECT
    );
    let done = db.resolve_inbox(&id, "discard", None, None, now).unwrap();
    assert!(done.sessions.is_empty());
    assert_eq!(row(&db, &id).status, "discarded");
    assert_eq!(inbox_counts(&db.take_events()), [0]);
    assert_eq!(total(&db), 0);
    assert!(db.get_garden(None, now).unwrap().plants.is_empty());
}

#[test]
fn a_split_cuts_the_runs_and_shares_the_rest() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    let on = class(State::Study, Some(&econ), None);
    // Opens at T0 + 5 s: 15 minutes, a minute idle, 15 minutes.
    let mut at = feed(&mut db, &on, T0, 181);
    at = feed(&mut db, &of(State::Idle), at, 12);
    at = feed(&mut db, &on, at, 180);
    let id = open_id(&db);
    db.stop_session(0, at).unwrap();
    let start = T0 + 5 * SEC;
    let end = T0 + 1865 * SEC;
    let r = row(&db, &id);
    assert_eq!(
        (
            r.started_at,
            r.ended_at,
            r.focused_s,
            r.idle_s,
            r.longest_run_s
        ),
        (start, Some(end), 1800, 60, 900)
    );
    db.take_events();
    let cut = T0 + 1205 * SEC;
    let done = db
        .resolve_inbox(&id, "split", None, Some(cut), end)
        .unwrap();
    assert_eq!(done.sessions.len(), 2);
    let (first, second) = (&done.sessions[0], &done.sessions[1]);
    assert_eq!(first.id, id);
    assert_eq!(
        (
            first.started_at,
            first.ended_at,
            first.focused_s,
            first.idle_s,
            first.longest_run_s
        ),
        (start, cut, 1140, 38, 900)
    );
    assert_eq!(
        (
            second.started_at,
            second.ended_at,
            second.focused_s,
            second.idle_s,
            second.longest_run_s
        ),
        (cut, end, 660, 22, 660)
    );
    assert_eq!(second.subject_id.as_deref(), Some(econ.as_str()));
    // The list gives each part's runs, as the panel's preview of a split needs them.
    assert_eq!(first.runs, [(start, T0 + 905 * SEC), (T0 + 965 * SEC, cut)]);
    assert_eq!(second.runs, [(cut, end)]);
    assert_eq!(row(&db, &second.id).source, "auto");
    assert_eq!(
        runs(&db, &id),
        [
            (start, T0 + 905 * SEC, Some(ended_by::IDLE.to_string())),
            (T0 + 965 * SEC, cut, Some(ended_by::SPLIT.to_string()))
        ]
    );
    assert_eq!(
        runs(&db, &second.id),
        [(cut, end, Some(ended_by::STOP.to_string()))]
    );
    assert_eq!(inbox_counts(&db.take_events()), [2]);
    // A part under 10 minutes is discarded.
    let second_id = second.id.clone();
    let done = db
        .resolve_inbox(&id, "split", None, Some(T0 + 305 * SEC), end)
        .unwrap();
    let left: Vec<i64> = done.sessions.iter().map(|s| s.focused_s).collect();
    assert_eq!(left, [840, 660]);
    assert_eq!(row(&db, &id).status, "discarded");
    assert_eq!(row(&db, &id).focused_s, 300);
    // Each part plants on its own.
    let planted = db
        .resolve_inbox(&second_id, "plant", None, None, end)
        .unwrap();
    assert_eq!(planted.planted.unwrap().session_id, second_id);
    assert_eq!(row(&db, &second_id).points, 11);
}

// ---- lock-in ----

#[test]
fn lock_in_shows_once_per_appearance_and_listens_to_its_answers() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    let yt = rule_id(&db, "YouTube");
    let ig = rule_id(&db, "Instagram");
    let on_yt = class(State::Distract, None, Some(&yt));
    let on_ig = class(State::Distract, None, Some(&ig));
    db.start_session(&econ, T0).unwrap();
    // The first sample covers 0 and sets the origin.
    db.apply_sample(&of(State::Study), T0).unwrap();
    let mut at = feed(&mut db, &of(State::Study), T0, 12);
    db.take_events();

    // It shows, and a second sample of the same app adds nothing.
    at = feed(&mut db, &on_yt, at, 3);
    assert_eq!(blocks(&db), [(yt.clone(), None)]);
    let events = db.take_events();
    assert_eq!(lockins(&events), [(true, "YouTube".to_string())]);
    let shown = db.lockin_showing(at).unwrap().unwrap();
    assert_eq!(
        (shown.label.as_str(), shown.goal_left_s),
        ("YouTube", 7200),
        "today's goal is 2 hours and nothing is counted yet"
    );
    // An IDLE sample leaves it up; a NEUTRAL one closes it, ignored, as the dev twin does.
    at = feed(&mut db, &of(State::Idle), at, 1);
    assert_eq!(blocks(&db), [(yt.clone(), None)]);
    assert_eq!(lockins(&db.take_events()), []);
    at = feed(&mut db, &of(State::Neutral), at, 1);
    assert_eq!(blocks(&db), [(yt.clone(), Some("ignored".to_string()))]);
    assert_eq!(lockins(&db.take_events()), [(false, "YouTube".to_string())]);
    assert!(db.lockin_showing(at).unwrap().is_none());

    // Back to work: quiet for 10 s, then a new appearance.
    at = feed(&mut db, &on_yt, at, 1);
    db.lockin_respond("back", at).unwrap();
    let answered = at;
    assert_eq!(blocks(&db)[1], (yt.clone(), Some("back".to_string())));
    at = feed(&mut db, &on_yt, at, 1);
    assert_eq!(blocks(&db).len(), 2, "still quiet 5 s later");
    at = feed(&mut db, &on_yt, at, 1);
    assert_eq!(at, answered + 10 * SEC);
    assert_eq!(blocks(&db).len(), 3, "back again 10 s later");
    assert_eq!(
        lockins(&db.take_events()),
        [
            (true, "YouTube".to_string()),
            (false, "YouTube".to_string()),
            (true, "YouTube".to_string())
        ]
    );

    // Allow 5 min: that rule is quiet for 5 minutes; another rule is not.
    db.lockin_respond("allow5", at).unwrap();
    let allowed = at;
    assert_eq!(blocks(&db)[2].1.as_deref(), Some("allow5"));
    at = feed(&mut db, &on_yt, at, 58);
    assert_eq!(blocks(&db).len(), 3);
    at = feed(&mut db, &on_ig, at, 1);
    assert_eq!(blocks(&db)[3], (ig.clone(), None));
    // While one shows nothing new starts, whatever the rule: another blocked app keeps it up.
    at = feed(&mut db, &on_yt, at, 1);
    assert_eq!(at, allowed + 300 * SEC);
    assert_eq!(blocks(&db).len(), 4);
    assert_eq!(blocks(&db)[3], (ig.clone(), None));
    db.take_events();

    assert_eq!(
        db.lockin_respond("later", at).unwrap_err().0,
        p5::BAD_ACTION
    );
    // lockin.on off: the overlay goes and does not come back.
    db.set_setting(p5::LOCKIN_KEY, "0", at).unwrap();
    at = feed(&mut db, &on_yt, at, 3);
    assert_eq!(blocks(&db).len(), 4);
    assert_eq!(blocks(&db)[3].1.as_deref(), Some("ignored"));
    assert_eq!(
        lockins(&db.take_events()),
        [(false, "Instagram".to_string())]
    );
    assert_eq!(
        db.lockin_respond("back", at).unwrap_err().0,
        p5::NOT_SHOWING
    );
    // On again; Stop while it shows closes it, ignored.
    db.set_setting(p5::LOCKIN_KEY, "1", at).unwrap();
    at = feed(&mut db, &on_yt, at, 1);
    assert_eq!(blocks(&db).len(), 5);
    let (stop, ..) = db.stop_session(0, at).unwrap();
    assert_eq!(blocks(&db)[4].1.as_deref(), Some("ignored"));
    assert_eq!(
        lockins(&db.take_events()),
        [
            (true, "YouTube".to_string()),
            (false, "YouTube".to_string())
        ]
    );
    // Distracted time is the DISTRACT samples' time.
    let distract_samples = 3 + 1 + 1 + 1 + 58 + 1 + 1 + 3 + 1;
    assert_eq!(stop.session.distracted_s, distract_samples * 5);
    let session: Option<String> = db
        .conn()
        .query_row("SELECT DISTINCT session_id FROM blocks", [], |r| r.get(0))
        .unwrap();
    assert_eq!(session, Some(stop.session.id));
}

#[test]
fn sitting_still_in_front_of_a_blocked_app_counts_as_being_there() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    let yt = rule_id(&db, "YouTube");
    let on_yt = class(State::Distract, None, Some(&yt));
    let idle = of(State::Idle);
    let answers =
        |db: &Db| -> Vec<Option<String>> { blocks(db).into_iter().map(|b| b.1).collect() };
    let said = |s: &str| Some(s.to_string());
    db.start_session(&econ, T0).unwrap();
    db.apply_sample(&of(State::Study), T0).unwrap();
    let mut at = feed(&mut db, &on_yt, T0, 1);
    at = feed(&mut db, &idle, at, 30);
    assert_eq!(answers(&db), [None], "still up after minutes of nothing");
    // Allow 5 min, and a video watched with no hand on the mouse: it is back when they are over.
    db.lockin_respond("allow5", at).unwrap();
    at = feed(&mut db, &on_yt, at, 24);
    at = feed(&mut db, &idle, at, 35);
    assert_eq!(answers(&db), [said("allow5")]);
    at = feed(&mut db, &idle, at, 1);
    assert_eq!(answers(&db), [said("allow5"), None]);
    at = feed(&mut db, &of(State::Neutral), at, 1);
    at = feed(&mut db, &idle, at, 3);
    assert_eq!(answers(&db), [said("allow5"), said("ignored")]);
    // With the tracker let go, what was in front before is not known any more.
    at = feed(&mut db, &on_yt, at, 1);
    db.to_clock(at).unwrap();
    db.to_samples(at);
    at = feed(&mut db, &idle, at, 3);
    let ended = [said("allow5"), said("ignored"), said("ignored")];
    assert_eq!(answers(&db), ended);
    // Idle time is counted as before.
    let (stop, ..) = db.stop_session(0, at).unwrap();
    assert_eq!(stop.session.distracted_s, (1 + 24 + 1) * 5);
    assert_eq!(stop.session.idle_s, (30 + 35 + 1 + 3 + 2) * 5);
}

#[test]
fn allow_5_min_is_over_at_the_next_start() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    let yt = rule_id(&db, "YouTube");
    let on_yt = class(State::Distract, None, Some(&yt));
    db.start_session(&econ, T0).unwrap();
    let mut at = feed(&mut db, &on_yt, T0, 1);
    db.lockin_respond("allow5", at).unwrap();
    at = feed(&mut db, &on_yt, at, 3);
    db.to_clock(at).unwrap();
    db.to_samples(at);
    at = feed(&mut db, &on_yt, at, 3);
    assert_eq!(blocks(&db).len(), 1, "it holds with the tracker off and on");
    db.stop_session(0, at).unwrap();
    db.start_session(&econ, at).unwrap();
    feed(&mut db, &on_yt, at, 1);
    assert_eq!(blocks(&db).len(), 2);
}

// ---- P8: window titles on a Mac ----

#[test]
fn window_titles_are_on_off_or_lost() {
    let mut db = db();
    let read = |db: &mut Db| db.get_garden(None, T0).unwrap();
    // How often the pages are told to read the garden again.
    let told = |db: &mut Db| {
        let events = db.take_events();
        events
            .iter()
            .filter(|e| matches!(e, Event::TrackerSeen))
            .count()
    };
    // No other system asks anyone, and nothing is noted.
    let g = read(&mut db);
    assert_eq!(g.tracker.titles, Titles::On);
    assert!(!g.settings.contains_key(TITLES_KEY));
    // The tracker's own word, that it sees a window, is not what is counted here.
    db.take_events();
    db.set_titles_readable(None);
    // A Mac that never gave the permission, that gives it, and that takes it back.
    db.set_titles_readable(Some(false));
    let g = read(&mut db);
    assert_eq!(g.tracker.titles, Titles::Off);
    assert!(!g.settings.contains_key(TITLES_KEY));
    assert_eq!(told(&mut db), 0, "the first word of it is no change");
    // Given while Tilth runs: the pages hear of it, once.
    db.set_titles_readable(Some(true));
    db.set_titles_readable(Some(true));
    assert_eq!(told(&mut db), 1);
    let g = read(&mut db);
    assert_eq!(g.tracker.titles, Titles::On);
    assert_eq!(g.settings[TITLES_KEY], "1");
    db.set_titles_readable(Some(false));
    assert_eq!(told(&mut db), 1);
    assert_eq!(read(&mut db).tracker.titles, Titles::Lost);
    let wire = serde_json::to_value(read(&mut db).tracker).unwrap();
    assert_eq!(
        wire,
        serde_json::json!({ "on": true, "available": true, "titles": "lost" })
    );
    // Tilth's own note.
    for key in ["titles.had", " Titles.Had "] {
        assert_eq!(
            db.set_setting(key, "0", T0).unwrap_err().0,
            "That setting cannot be changed."
        );
    }
}

// ---- AppState: the clock and the tracker ----

#[derive(Default, Clone)]
struct Sink(Arc<StdMutex<Vec<Event>>>);

impl EventSink for Sink {
    fn emit(&self, event: &Event) {
        self.0.lock().unwrap().push(event.clone());
    }
}

#[test]
fn the_app_hands_a_session_between_the_clock_and_the_tracker() {
    let mut d = db();
    let econ = subject(&mut d, "Econ");
    let state = AppState::new(d);
    let sink = Sink::default();
    state.set_sink(Box::new(sink.clone()));
    let m0 = Instant::now();
    let mono = |ms: i64| m0 + std::time::Duration::from_millis(ms as u64);
    state.start(&econ, T0, m0).unwrap();
    // Five minutes on samples.
    let docs = Sample {
        app: "chrome".into(),
        title: "Essay - Google Docs".into(),
        idle_s: 0,
    };
    let mut at = T0;
    // The first sample covers 0 and sets the origin.
    state.sample(&docs, at).unwrap();
    for _ in 0..60 {
        at += STEP;
        assert_eq!(state.sample(&docs, at).unwrap().state, State::Study);
    }
    assert!(state.tick(at, mono(at - T0)).unwrap().is_ok());
    // The tracker goes away: the clock takes over from here.
    state
        .set_tracker_available(false, at, mono(at - T0))
        .unwrap();
    assert_eq!(
        state.with_db(|db| db.drive(at)).unwrap().map(|d| d.1),
        Some(Drive::Clock)
    );
    // Samples now count nothing; the clock ticks each minute.
    state.sample(&docs, at + STEP).unwrap();
    let mut last = None;
    for m in 1..=5 {
        last = state.tick(at + m * MIN_MS, mono(at - T0 + m * MIN_MS));
    }
    let (tick, _) = last.unwrap().unwrap();
    assert_eq!(tick.focused_s, 600);
    assert_eq!(tick.total_points, 10);
    // tracker.on off and back on, the tracker available again: samples take over.
    at += 5 * MIN_MS;
    state
        .set_tracker_available(true, at, mono(at - T0))
        .unwrap();
    state
        .set_setting(p5::TRACKER_KEY, "1", at, mono(at - T0))
        .unwrap();
    assert_eq!(
        state.with_db(|db| db.drive(at)).unwrap().map(|d| d.1),
        Some(Drive::Samples)
    );
    // The first sample after the handover covers 0, as a session's first does.
    for _ in 0..13 {
        at += STEP;
        state.sample(&docs, at).unwrap();
    }
    let (stop, ..) = state.stop(at, mono(at - T0)).unwrap();
    assert_eq!((stop.session.focused_s, stop.session.points), (660, 11));
    let events = sink.0.lock().unwrap();
    assert_eq!(
        events
            .iter()
            .filter(|e| matches!(e, Event::Sample(_)))
            .count(),
        74
    );
    assert!(events.iter().all(|e| !e.name().is_empty()));
}

// ---- privacy ----

/// Titles carrying a marker go through the whole engine (manual and auto sessions, every
/// class, lock-in, the inbox), and the marker is found nowhere in the database's files or its
/// rows, nor in any event, nor in the stats or the export file (P6).
#[test]
fn no_window_title_reaches_the_database() {
    const MARKER: &str = "QZXMARKERWQ";
    let dir = temp_dir("privacy");
    let path = dir.join("tilth.db");
    let mut d = Db::open(&path, T0).unwrap();
    d.set_date_of(|ms| streak::fixed_zone(ms, 0));
    d.set_tracker_available(true);
    let chinese = subject(&mut d, "Chinese");
    map_rule(&mut d, &chinese, "HSK");
    let state = AppState::new(d);
    let sink = Sink::default();
    state.set_sink(Box::new(sink.clone()));
    let titles = [
        "HSK 4 notes - Google Docs",
        "lecture - YouTube",
        "HSK listening - YouTube",
        "Instagram",
        "search - Google Search",
        "notepad",
    ];
    let sample = |n: i64, idle: bool| {
        let t = titles[(n as usize) % titles.len()];
        Sample {
            app: format!("chrome-{MARKER}-{n}"),
            title: format!("{t} {MARKER} {n} {}", MARKER.to_lowercase()),
            idle_s: if idle { 500 } else { 0 },
        }
    };
    let mut at = T0;
    let mut n = 0;
    let mut go = |state: &AppState, count: i64, pick: &dyn Fn(i64) -> i64, at: &mut i64| {
        for _ in 0..count {
            *at += STEP;
            n += 1;
            let idle = n % 17 == 0;
            state.sample(&sample(pick(n), idle), *at).unwrap();
            if (*at - T0) % MIN_MS == 0 {
                state.tick(*at, Instant::now());
            }
        }
    };
    // An auto session of mostly STUDY, to the inbox; then a manual one of everything.
    go(&state, 400, &|_| 0, &mut at);
    go(&state, 400, &|n| n % 6, &mut at);
    at += 6 * MIN_MS;
    state.tick(at, Instant::now());
    let econ = state
        .with_db(|db| db.create_subject("Econ", None, None, at))
        .unwrap();
    state.start(&econ.id, at, Instant::now()).unwrap();
    go(&state, 2000, &|n| n % 6, &mut at);
    let _ = state.lockin_respond("back", at);
    go(&state, 200, &|n| n % 6, &mut at);
    let _ = state.lockin_respond("allow5", at);
    go(&state, 200, &|n| n % 6, &mut at);
    state.stop(at, Instant::now()).unwrap();
    // More auto sessions, then the inbox: split, plant, discard.
    for _ in 0..3 {
        go(&state, 200, &|_| 0, &mut at);
        at += 6 * MIN_MS;
        state.tick(at, Instant::now());
    }
    let inbox = state.with_db(|db| db.list_inbox()).unwrap();
    assert!(inbox.len() >= 3, "{inbox:?}");
    let first = &inbox[0];
    let mid = (first.started_at + first.ended_at) / 2;
    state
        .resolve_inbox(&first.id, "split", None, Some(mid), at)
        .unwrap();
    let inbox = state.with_db(|db| db.list_inbox()).unwrap();
    state
        .resolve_inbox(&inbox[0].id, "plant", Some(&chinese), None, at)
        .unwrap();
    state
        .resolve_inbox(&inbox[1].id, "discard", None, None, at)
        .unwrap();
    let blocked: i64 = state
        .with_db(|db| {
            Ok(db
                .conn()
                .query_row("SELECT COUNT(*) FROM blocks", [], |r| r.get(0))?)
        })
        .unwrap();
    assert!(blocked > 0, "lock-in ran");

    // Every text cell of every table.
    let cells: Vec<String> = state
        .with_db(|db| {
            let tables: Vec<String> = db
                .conn()
                .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?
                .query_map([], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            let mut cells = Vec::new();
            for t in tables {
                let mut st = db.conn().prepare(&format!("SELECT * FROM \"{t}\""))?;
                let width = st.column_count();
                let mut rows = st.query([])?;
                while let Some(r) = rows.next()? {
                    for i in 0..width {
                        if let rusqlite::types::ValueRef::Text(b) = r.get_ref(i)? {
                            cells.push(String::from_utf8_lossy(b).into_owned());
                        }
                    }
                }
            }
            Ok(cells)
        })
        .unwrap();
    assert!(cells.len() > 100);
    for cell in &cells {
        assert!(
            !cell.to_lowercase().contains(&MARKER.to_lowercase()),
            "{cell}"
        );
    }
    // Every event, as it crosses IPC.
    for e in sink.0.lock().unwrap().iter() {
        let json = e.payload().to_string().to_lowercase();
        assert!(!json.contains(&MARKER.to_lowercase()), "{json}");
    }
    // What the Stats screen reads, and the export file, which holds those same rows.
    let stats = serde_json::to_string(&state.stats(at).unwrap()).unwrap();
    assert!(stats.len() > 1000 && stats.contains("\"blocks\":[{"));
    assert!(!stats.to_lowercase().contains(&MARKER.to_lowercase()));
    let (name, bytes) = state.export(at).unwrap();
    let saved = crate::stats::save_new(&dir, &name, &bytes).unwrap();
    assert!(std::fs::metadata(&saved).unwrap().len() > 10_000);
    // The files themselves: the database, its write-ahead log and any journal, while it is
    // open and once it is closed, and the export.
    assert!(scan_for(&dir, MARKER) > 0);
    drop(state);
    assert!(scan_for(&dir, MARKER) > 0);
    std::fs::remove_dir_all(&dir).unwrap();
}

/// Reads every file in `dir` and asserts `marker` is in none of them, in any letter case, as
/// UTF-8 or UTF-16. Returns the bytes read.
fn scan_for(dir: &std::path::Path, marker: &str) -> usize {
    let marker = marker.to_lowercase().into_bytes();
    let wide: Vec<u8> = marker.iter().flat_map(|&b| [b, 0]).collect();
    let mut seen = 0;
    for entry in std::fs::read_dir(dir).unwrap() {
        let p = entry.unwrap().path();
        let bytes: Vec<u8> = std::fs::read(&p)
            .unwrap()
            .into_iter()
            .map(|b| b.to_ascii_lowercase())
            .collect();
        seen += bytes.len();
        for m in [&marker, &wide] {
            assert!(
                !bytes.windows(m.len()).any(|w| w == m.as_slice()),
                "{}",
                p.display()
            );
        }
    }
    seen
}

// ---- review fixes ----

const DAY_MS: i64 = 24 * HOUR_MS;

#[test]
fn planting_a_past_day_gives_back_the_freeze_it_had_used() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    for d in 1..=7 {
        db.set_setting(&format!("goal.{d}"), "5", T0).unwrap();
    }
    // Mon 2027-01-11 planted on Monday; Tue and Wed both planted on Wednesday; Thu missed.
    let (mon, tue, wed) = (T0 - 4 * DAY_MS, T0 - 3 * DAY_MS, T0 - 2 * DAY_MS);
    let a = auto_session(&mut db, Some(&econ), mon, 121);
    db.resolve_inbox(&a, "plant", None, None, mon + HOUR_MS)
        .unwrap();
    let b = auto_session(&mut db, Some(&econ), tue, 121);
    let c = auto_session(&mut db, Some(&econ), wed, 121);
    db.resolve_inbox(&b, "plant", None, None, wed + 2 * HOUR_MS)
        .unwrap();
    db.resolve_inbox(&c, "plant", None, None, wed + 2 * HOUR_MS + MIN_MS)
        .unwrap();
    let tue_row: (i64, i64, i64) = db
        .conn()
        .query_row(
            "SELECT focused_s, streak_day, freeze_used FROM daily WHERE date = '2027-01-12'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(tue_row, (600, 1, 0), "a streak day keeps no freeze");
    let g = db.get_garden(None, T0).unwrap();
    assert_eq!(
        (g.streak.current, g.streak.freeze_left),
        (3, 0),
        "Mon, Tue, Wed; Thursday covered by the week's freeze"
    );
}

#[test]
fn planting_today_while_a_manual_session_runs_counts_for_its_goal_bonus() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    db.set_setting(p5::LOCKIN_KEY, "0", T0).unwrap();
    db.set_setting("goal.5", "30", T0).unwrap();
    let inbox = auto_session(&mut db, Some(&econ), T0, 361); // 30 min, today
    let start = T0 + HOUR_MS;
    let s = db.start_session(&econ, start).unwrap();
    db.apply_sample(&of(State::Study), start).unwrap();
    let mut at = feed(&mut db, &of(State::Study), start, 120); // 10 min
    db.save(at).unwrap();
    assert_eq!(row(&db, &s.id).points, 10);
    db.resolve_inbox(&inbox, "plant", None, None, at).unwrap();
    assert_eq!(day(&db, "2027-01-15"), Some((2400, 1800, true)));
    at = feed(&mut db, &of(State::Study), at, 120); // 10 more
    db.stop_session(0, at).unwrap();
    assert_eq!(
        row(&db, &s.id).points,
        21,
        "minutes 11 to 20 start with today's goal met: x1.1"
    );
}

#[test]
fn a_refused_start_keeps_the_open_auto_session() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    let gone = subject(&mut db, "Gone");
    let archived = subject(&mut db, "Resting");
    db.delete_subject(&gone, T0).unwrap();
    db.archive_subject(&archived, true, T0).unwrap();
    let c = class(State::Study, Some(&econ), None);
    let at = feed(&mut db, &c, T0, 48); // 4 min, saved each minute
    let id = open_id(&db);
    let at = feed(&mut db, &c, at, 9); // 45 s more, not saved yet
    assert_eq!(
        db.start_session(&gone, at + SEC).unwrap_err().0,
        "That subject is gone."
    );
    assert!(db.start_session(&archived, at + 2 * SEC).is_err());
    db.apply_sample(&c, at + STEP).unwrap();
    assert_eq!(open_id(&db), id, "the auto session goes on");
    db.save(at + STEP).unwrap();
    assert_eq!(
        row(&db, &id).focused_s,
        47 * 5 + 9 * 5 + 5,
        "and keeps its unsaved time"
    );
}

#[test]
fn a_manual_session_never_ends_before_its_own_runs() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    db.set_setting(p5::LOCKIN_KEY, "0", T0).unwrap();
    let s = db.start_session(&econ, T0).unwrap();
    let at = feed(&mut db, &of(State::Study), T0, 132); // 11 min
    let back = at + 20 * MIN_MS; // the laptop slept 20 minutes
    let at = feed(&mut db, &of(State::Study), back, 60); // 5 more
    db.stop_session(0, at).unwrap();
    let r = row(&db, &s.id);
    let last_run_end: i64 = db
        .conn()
        .query_row(
            "SELECT MAX(ended_at) FROM runs WHERE session_id = ?1",
            [&s.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(last_run_end, at);
    assert_eq!(r.ended_at, Some(at), "it ends at its Stop");

    // A launch close with no memory ends it at its last run's saved end, at the least.
    let s = db.start_session(&econ, at + HOUR_MS).unwrap();
    let mut t = feed(&mut db, &of(State::Study), at + HOUR_MS, 132);
    t += 20 * MIN_MS;
    let t = feed(&mut db, &of(State::Study), t, 24);
    db.save(t).unwrap();
    db.close_open_sessions(t + HOUR_MS).unwrap();
    let r = row(&db, &s.id);
    let last_run_end: i64 = db
        .conn()
        .query_row(
            "SELECT MAX(ended_at) FROM runs WHERE session_id = ?1",
            [&s.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(last_run_end, t);
    assert_eq!(r.ended_at, Some(t));
}

#[test]
fn a_launch_close_ignores_the_appearance_left_showing() {
    let mut db = db();
    let econ = subject(&mut db, "Econ");
    let discord = rule_id(&db, "Discord");
    db.start_session(&econ, T0).unwrap();
    let at = feed(&mut db, &of(State::Study), T0, 12);
    feed(
        &mut db,
        &class(State::Distract, None, Some(&discord)),
        at,
        2,
    );
    assert_eq!(blocks(&db), [(discord.clone(), None)]);
    db.close_open_sessions(at + HOUR_MS).unwrap();
    assert_eq!(blocks(&db), [(discord, Some("ignored".to_string()))]);
}
