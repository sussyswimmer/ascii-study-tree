//! What `get_stats` reads and leaves out, the exports, and how files are saved.

use std::collections::BTreeMap;
use std::time::Instant;

use rusqlite::{Connection, params};

use super::*;
use crate::classify::{Class, State};
use crate::db::{Kind, RulePatch};

/// Friday 2027-01-15, 08:00 UTC.
const T0: i64 = 1_800_000_000_000;
const MIN: i64 = 60_000;
const HOUR: i64 = 3_600_000;
const STEP: i64 = 5_000;

/// A garden in UTC with the tracker available.
fn garden() -> Db {
    let mut db = Db::open_in_memory(T0).unwrap();
    db.set_date_of(|ms| streak::fixed_zone(ms, 0));
    db.set_tracker_available(true);
    db
}

fn subject(db: &mut Db, name: &str) -> String {
    db.create_subject(name, None, None, T0).unwrap().id
}

fn rule(db: &Db, label: &str) -> String {
    let rules = db.list_rules().unwrap();
    rules.into_iter().find(|r| r.label == label).unwrap().id
}

fn study(subject: Option<&str>) -> Class {
    Class {
        state: State::Study,
        subject_id: subject.map(str::to_string),
        rule_id: None,
    }
}

fn blocked(rule: &str) -> Class {
    Class {
        state: State::Distract,
        subject_id: None,
        rule_id: Some(rule.to_string()),
    }
}

/// Applies `n` samples of `c`, 5 s apart after `from`, saving once a minute as the ticker does.
/// Returns the last one's time.
fn feed(db: &mut Db, c: &Class, from: i64, n: i64) -> i64 {
    for i in 1..=n {
        db.apply_sample(c, from + i * STEP).unwrap();
        if i % 12 == 0 {
            db.save(from + i * STEP).unwrap();
        }
    }
    from + n * STEP
}

/// A manual session of `minutes` studied from `start`, on samples. Returns its id.
fn manual(db: &mut Db, subject: &str, start: i64, minutes: i64) -> String {
    let id = db.start_session(subject, start).unwrap().id;
    db.apply_sample(&study(None), start).unwrap();
    let end = feed(db, &study(None), start, minutes * 12);
    db.stop_session(0, end).unwrap();
    id
}

/// An auto session of `minutes` from `start`, closed. Returns its id.
fn auto(db: &mut Db, subject: &str, start: i64, minutes: i64) -> String {
    db.apply_sample(&study(Some(subject)), start).unwrap();
    let id = db.open_session().unwrap().unwrap().id;
    let end = feed(db, &study(Some(subject)), start, minutes * 12);
    db.save(end + 6 * MIN).unwrap();
    assert!(db.open_session().unwrap().is_none());
    id
}

fn exec(db: &Db, sql: &str) {
    db.conn().execute_batch(sql).unwrap();
}

fn ids(data: &StatsData) -> Vec<&str> {
    data.sessions.iter().map(|s| s.id.as_str()).collect()
}

/// Every session's days summed by date, against the `daily` rows.
fn assert_days_add_up(data: &StatsData) {
    let mut sums: BTreeMap<&str, i64> = BTreeMap::new();
    for s in &data.sessions {
        for (date, secs) in &s.days {
            *sums.entry(date).or_default() += secs;
        }
        let own: i64 = s.days.iter().map(|d| d.1).sum();
        assert_eq!(own, s.focused_s, "session {}", s.id);
    }
    for d in &data.daily {
        assert_eq!(
            sums.remove(d.date.as_str()).unwrap_or(0),
            d.focused_s,
            "{}",
            d.date
        );
    }
    assert!(sums.is_empty(), "days with no daily row: {sums:?}");
}

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("tilth-stats-{name}-{}", uuid::Uuid::now_v7()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

// ---- what counts ----

#[test]
fn only_planted_sessions_and_the_counted_open_one_are_read() {
    let mut db = garden();
    let econ = subject(&mut db, "Econ");
    let yt = rule(&db, "YouTube");

    let planted = manual(&mut db, &econ, T0, 25);
    // Discarded, with a blocked attempt of its own.
    let short = db.start_session(&econ, T0 + HOUR).unwrap().id;
    db.apply_sample(&study(None), T0 + HOUR).unwrap();
    let at = feed(&mut db, &study(None), T0 + HOUR, 60);
    let at = feed(&mut db, &blocked(&yt), at, 2);
    db.stop_session(0, at).unwrap();
    let inbox = auto(&mut db, &econ, T0 + 2 * HOUR, 30);
    let from_inbox = auto(&mut db, &econ, T0 + 3 * HOUR, 20);
    db.resolve_inbox(&from_inbox, "plant", None, None, T0 + 4 * HOUR)
        .unwrap();
    let dropped = auto(&mut db, &econ, T0 + 4 * HOUR, 20);
    db.resolve_inbox(&dropped, "discard", None, None, T0 + 5 * HOUR)
        .unwrap();
    let deleted = manual(&mut db, &econ, T0 + 5 * HOUR, 15);
    exec(
        &db,
        &format!("UPDATE sessions SET deleted_at = 1 WHERE id = '{deleted}'"),
    );
    // An auto session still open, past 10 minutes: nothing counts until it is planted.
    let open_auto = T0 + 6 * HOUR;
    db.apply_sample(&study(Some(&econ)), open_auto).unwrap();
    let at = feed(&mut db, &study(Some(&econ)), open_auto, 180);

    let data = read(&db, at).unwrap();
    assert_eq!(ids(&data), [planted.as_str(), from_inbox.as_str()]);
    // Their rows were there to be left out.
    for (table, id) in [("runs", &short), ("blocks", &short), ("runs", &inbox)] {
        let n: i64 = db
            .conn()
            .query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE session_id = ?1"),
                [id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(n > 0, "{table}");
    }

    let s = &data.sessions[0];
    assert_eq!(
        *s,
        StatsSession {
            id: planted.clone(),
            subject_id: econ.clone(),
            source: Source::Manual,
            open: false,
            started_at: T0,
            ended_at: T0 + 25 * MIN,
            focused_s: 1500,
            idle_s: 0,
            distracted_s: 0,
            days: vec![("2027-01-15".into(), 1500)],
            runs: vec![(T0, T0 + 25 * MIN, Some("stop".into()))],
            blocks: vec![],
        }
    );
    let s = &data.sessions[1];
    assert_eq!((s.source, s.open, s.focused_s), (Source::Auto, false, 1200));
    assert_eq!(s.started_at, T0 + 3 * HOUR);
    assert_eq!(s.ended_at, T0 + 3 * HOUR + 20 * MIN, "when it was studied");
    assert_eq!((data.now, data.today.as_str()), (at, "2027-01-15"));
}

#[test]
fn the_open_session_counts_from_ten_minutes_as_its_last_save_left_it() {
    let mut db = garden();
    let econ = subject(&mut db, "Econ");
    let yt = rule(&db, "YouTube");
    db.start_session(&econ, T0).unwrap();
    db.apply_sample(&study(None), T0).unwrap();
    let at = feed(&mut db, &study(None), T0, 119);
    db.save(at).unwrap();
    assert!(read(&db, at).unwrap().sessions.is_empty(), "9:55 is not 10");
    // The tenth minute is studied but not yet saved, so nothing is counted yet either.
    db.apply_sample(&study(None), at + STEP).unwrap();
    assert!(read(&db, at + STEP).unwrap().sessions.is_empty());
    let at = at + STEP;
    db.save(at).unwrap();
    let data = read(&db, at).unwrap();
    let s = &data.sessions[0];
    assert!(s.open);
    assert_eq!((s.focused_s, s.ended_at), (600, T0 + 10 * MIN));
    assert_eq!(s.runs, [(T0, T0 + 10 * MIN, None)]);
    assert_days_add_up(&data);

    // A blocked app for a minute, saved: it ends at the save, and the attempt shows unanswered.
    let at = feed(&mut db, &blocked(&yt), at, 12);
    let data = read(&db, at + 30_000).unwrap();
    let s = &data.sessions[0];
    assert_eq!((s.focused_s, s.distracted_s), (600, 60));
    assert_eq!(s.ended_at, T0 + 11 * MIN);
    assert_eq!(s.runs, [(T0, T0 + 10 * MIN, Some("distract".to_string()))]);
    assert_eq!(
        s.blocks,
        [StatsBlock {
            rule_id: yt.clone(),
            at: T0 + 10 * MIN + STEP,
            response: None,
            responded_at: None,
        }]
    );
    // Studied again but not saved: the run it began is there, and the end never comes before it.
    let at = feed(&mut db, &study(None), at, 3);
    let data = read(&db, at).unwrap();
    let s = &data.sessions[0];
    assert_eq!(s.focused_s, 600);
    assert!(s.runs.iter().all(|r| r.1 <= s.ended_at));
    assert_days_add_up(&data);
}

#[test]
fn a_clock_driven_open_session_is_read_too() {
    let mut db = garden();
    db.set_tracker_available(false);
    let econ = subject(&mut db, "Econ");
    db.start_session(&econ, T0).unwrap();
    for m in 1..=12 {
        db.tick(60, T0 + m * MIN).unwrap();
    }
    let data = read(&db, T0 + 12 * MIN + 30_000).unwrap();
    let s = &data.sessions[0];
    assert_eq!((s.open, s.focused_s), (true, 720));
    assert_eq!((s.idle_s, s.distracted_s), (0, 0));
    assert_eq!(s.ended_at, T0 + 12 * MIN);
    assert_eq!(s.runs, [(T0, T0 + 12 * MIN, None)]);
    assert_days_add_up(&data);
}

#[test]
fn a_session_with_no_days_is_laid_out_from_its_start() {
    let mut db = garden();
    // Five hours behind UTC: midnight is 05:00 UTC.
    db.set_date_of(|ms| streak::fixed_zone(ms, -300));
    let econ = subject(&mut db, "Econ");
    let midnight = T0 - 3 * HOUR;
    let old = manual(&mut db, &econ, midnight - 25 * MIN - 400, 40);
    let kept = manual(&mut db, &econ, T0, 10);
    exec(
        &db,
        &format!("DELETE FROM session_days WHERE session_id = '{old}'"),
    );
    let data = read(&db, T0 + HOUR).unwrap();
    assert_eq!(ids(&data), [old.as_str(), kept.as_str()]);
    // 25 minutes and 0.4 s before midnight: whole seconds, and they add up to the 40 minutes.
    assert_eq!(
        data.sessions[0].days,
        [("2027-01-14".into(), 1500), ("2027-01-15".into(), 900)]
    );
    assert_eq!(data.sessions[1].days, [("2027-01-15".into(), 600)]);
}

#[test]
fn the_days_add_up_to_the_daily_rows() {
    let mut db = garden();
    let econ = subject(&mut db, "Econ");
    let maths = subject(&mut db, "Maths");
    let yt = rule(&db, "YouTube");
    // Across midnight on samples, broken by a blocked app.
    let late = T0 + 15 * HOUR + 40 * MIN;
    db.start_session(&econ, late).unwrap();
    db.apply_sample(&study(None), late).unwrap();
    let at = feed(&mut db, &study(None), late, 150);
    let at = feed(&mut db, &blocked(&yt), at, 7);
    let at = feed(&mut db, &study(None), at, 200);
    db.stop_session(0, at).unwrap();
    // On the clock, with uneven gaps.
    db.set_tracker_available(false);
    let start = T0 + 26 * HOUR;
    db.start_session(&maths, start).unwrap();
    for (i, secs) in [61, 59, 120, 60, 60, 120, 77, 60, 43, 31]
        .iter()
        .enumerate()
    {
        db.tick(*secs, start + (i as i64 + 1) * 2 * MIN).unwrap();
    }
    db.stop_session(17, start + 21 * MIN).unwrap();
    db.set_tracker_available(true);
    // From the inbox, over midnight, planted a day later. One more waits there.
    let inbox = auto(&mut db, &econ, T0 + 39 * HOUR + 45 * MIN, 31);
    auto(&mut db, &maths, T0 + 41 * HOUR, 31);
    db.resolve_inbox(&inbox, "plant", Some(&maths), None, T0 + 60 * HOUR)
        .unwrap();
    // And one running now.
    let start = T0 + 61 * HOUR;
    db.start_session(&econ, start).unwrap();
    db.apply_sample(&study(None), start).unwrap();
    let now = feed(&mut db, &study(None), start, 137);

    db.get_garden(None, now).unwrap();
    let data = read(&db, now).unwrap();
    assert_eq!(data.sessions.len(), 4);
    assert!(data.sessions[0].days.len() == 2 && data.sessions[2].days.len() == 2);
    assert_eq!(data.daily.len(), 3);
    assert_days_add_up(&data);
}

#[test]
fn deleted_sections_subjects_and_rules_are_read_and_marked() {
    let mut db = garden();
    let ib = db.create_section("IB", T0).unwrap().id;
    let old = db.create_section("Old", T0).unwrap().id;
    let econ = db.create_subject("Econ", Some(&ib), None, T0).unwrap().id;
    let art = db.create_subject("Art", Some(&old), None, T0).unwrap().id;
    let maths = db.create_subject("Maths", None, None, T0).unwrap().id;
    let calc = db.create_subject("Calc", None, None, T0).unwrap().id;
    let a = manual(&mut db, &art, T0, 12);
    let c = manual(&mut db, &calc, T0 + HOUR, 12);
    db.delete_subject(&art, T0 + 2 * HOUR).unwrap();
    db.delete_section(&old, T0 + 2 * HOUR).unwrap();
    db.merge_subjects(&calc, &maths, T0 + 2 * HOUR).unwrap();
    db.archive_subject(&econ, true, T0 + 2 * HOUR).unwrap();

    let yt = rule(&db, "YouTube");
    let discord = rule(&db, "Discord");
    // An attempt on a rule that is later made an allow rule keeps its label.
    let start = T0 + 3 * HOUR;
    db.start_session(&maths, start).unwrap();
    db.apply_sample(&study(None), start).unwrap();
    let at = feed(&mut db, &study(None), start, 120);
    let at = feed(&mut db, &blocked(&discord), at, 1);
    db.stop_session(0, at).unwrap();
    let patch = RulePatch {
        kind: Some("allow".into()),
        ..Default::default()
    };
    db.update_rule(&discord, &patch, at).unwrap();
    db.delete_rule(&yt, at).unwrap();

    let data = read(&db, at).unwrap();
    let sections: Vec<_> = data
        .sections
        .iter()
        .map(|s| (s.name.as_str(), s.deleted))
        .collect();
    assert_eq!(sections, [("IB", false), ("Old", true)]);
    let find = |id: &str| data.subjects.iter().find(|s| s.id == id).unwrap();
    assert_eq!(data.subjects.len(), 4);
    assert!(find(&art).deleted && find(&calc).deleted);
    assert_eq!((find(&art).points, find(&calc).points), (12, 0));
    assert_eq!(find(&maths).points, 22);
    assert_eq!(find(&art).section_id.as_ref(), Some(&old));
    assert!(find(&econ).archived && !find(&econ).deleted);
    assert_eq!(find(&econ).section_id.as_ref(), Some(&ib));
    // The deleted subject's session is still its own; the merged one's is the other subject's.
    let of = |id: &str| {
        &data
            .sessions
            .iter()
            .find(|s| s.id == id)
            .unwrap()
            .subject_id
    };
    assert_eq!((of(&a), of(&c)), (&art, &maths));

    let label = |id: &str| {
        let r = data.rules.iter().find(|r| r.id == id).unwrap();
        (r.label.as_str(), r.deleted)
    };
    assert_eq!(label(&yt), ("YouTube", true));
    assert_eq!(label(&discord), ("Discord", false));
    // No other allow rule: the seven block seeds, changed or deleted, are all there is.
    assert_eq!(data.rules.len(), 7);
    assert_eq!(data.sessions[2].blocks[0].rule_id, discord);
}

#[test]
fn today_is_there_without_a_row() {
    let mut db = garden();
    let econ = subject(&mut db, "Econ");
    manual(&mut db, &econ, T0, 12);
    db.set_setting("goal.6", "45", T0).unwrap();
    // Saturday 00:30, with nothing yet to give the new day a row.
    let now = T0 + 16 * HOUR + 30 * MIN;
    let rows = |db: &Db| -> i64 {
        db.conn()
            .query_row("SELECT COUNT(*) FROM daily", [], |r| r.get(0))
            .unwrap()
    };
    let before = rows(&db);
    let data = read(&db, now).unwrap();
    assert_eq!(rows(&db), before, "reading writes nothing");
    assert_eq!(data.today, "2027-01-16");
    assert_eq!(
        data.daily,
        [
            StatsDay {
                date: "2027-01-15".into(),
                focused_s: 720,
                goal_s: 7200,
                streak_day: false,
                freeze_used: false,
            },
            StatsDay {
                date: "2027-01-16".into(),
                focused_s: 0,
                goal_s: 2700,
                streak_day: false,
                freeze_used: false,
            }
        ]
    );
    // A garden with nothing in it reads as nothing but today.
    let data = read(&garden(), T0).unwrap();
    assert!(data.sessions.is_empty() && data.subjects.is_empty());
    assert_eq!(data.daily.len(), 1);
}

#[test]
fn past_days_and_freezes_are_as_the_garden_would_leave_them() {
    const DAY: i64 = 24 * HOUR;
    // Friday, Saturday and Sunday studied, with a goal of 10 minutes; Monday to Wednesday are
    // rest days, Thursday (missed) is not. Nothing reads the garden from Sunday on.
    let mut db = garden();
    let econ = subject(&mut db, "Econ");
    for (day, goal) in [0, 0, 0, 10, 10, 10, 10].into_iter().enumerate() {
        db.set_setting(&format!("goal.{}", day + 1), &goal.to_string(), T0)
            .unwrap();
    }
    for d in 0..3 {
        manual(&mut db, &econ, T0 + d * DAY, 30);
    }
    let now = T0 + 7 * DAY; // the next Friday
    let rows = |db: &Db| -> i64 {
        db.conn()
            .query_row("SELECT COUNT(*) FROM daily", [], |r| r.get(0))
            .unwrap()
    };
    let before = rows(&db);
    let data = read(&db, now).unwrap();
    assert_eq!(rows(&db), before, "reading writes nothing");
    let days: Vec<(&str, i64, bool, bool)> = data
        .daily
        .iter()
        .map(|d| (d.date.as_str(), d.goal_s, d.streak_day, d.freeze_used))
        .collect();
    assert_eq!(
        days,
        [
            ("2027-01-15", 600, true, false),
            ("2027-01-16", 600, true, false),
            ("2027-01-17", 600, true, false),
            ("2027-01-18", 0, false, false),
            ("2027-01-19", 0, false, false),
            ("2027-01-20", 0, false, false),
            ("2027-01-21", 600, false, true),
            ("2027-01-22", 600, false, false),
        ]
    );
    // The garden's own read then writes the same rows, and changes nothing here.
    let streak = db.get_garden(None, now).unwrap().streak;
    assert_eq!((streak.current, streak.best), (3, 3));
    assert_eq!(read(&db, now).unwrap().daily, data.daily);
}

#[test]
fn a_sleep_after_idle_time_and_idle_time_after_a_sleep_show_in_the_runs() {
    let idle = Class {
        state: State::Idle,
        subject_id: None,
        rule_id: None,
    };
    let mut db = garden();
    let econ = subject(&mut db, "Econ");
    // Study 30 minutes, idle 5, asleep for hours, study 30.
    db.start_session(&econ, T0).unwrap();
    db.apply_sample(&study(None), T0).unwrap();
    let left = feed(&mut db, &study(None), T0, 360);
    let slept = feed(&mut db, &idle, left, 60);
    let woke = slept + 10 * HOUR;
    db.apply_sample(&study(None), woke).unwrap();
    let end = feed(&mut db, &study(None), woke, 360);
    db.stop_session(0, end).unwrap();
    // Study 30 minutes, asleep, idle 5 until Stop.
    let second = end + HOUR;
    db.start_session(&econ, second).unwrap();
    db.apply_sample(&study(None), second).unwrap();
    let down = feed(&mut db, &study(None), second, 360);
    let up = down + 2 * HOUR;
    db.apply_sample(&idle, up).unwrap();
    let stop = feed(&mut db, &idle, up, 60);
    db.stop_session(0, stop).unwrap();

    let data = read(&db, stop).unwrap();
    let by = |s: &str| Some(s.to_string());
    assert_eq!(
        data.sessions[0].runs,
        [
            (T0, left, by("idle")),
            (slept, slept, by("sleep")),
            (woke, end, by("stop"))
        ]
    );
    assert_eq!(
        data.sessions[1].runs,
        [(second, down, by("sleep")), (up, up, by("idle"))]
    );
    let times: Vec<(i64, i64)> = data
        .sessions
        .iter()
        .map(|s| (s.focused_s, s.idle_s))
        .collect();
    assert_eq!(times, [(3600, 300), (1800, 300)]);
}

#[test]
fn the_rows_cross_as_the_contract_has_them() {
    let mut db = garden();
    let econ = subject(&mut db, "Econ");
    let yt = rule(&db, "YouTube");
    let id = db.start_session(&econ, T0).unwrap().id;
    db.apply_sample(&study(None), T0).unwrap();
    let at = feed(&mut db, &study(None), T0, 120);
    let at = feed(&mut db, &blocked(&yt), at, 1);
    db.lockin_respond("back", at + 1_234).unwrap();
    db.stop_session(0, at + STEP).unwrap();
    let v = serde_json::to_value(read(&db, at + STEP).unwrap()).unwrap();
    let keys = |v: &Value| -> Vec<String> { v.as_object().unwrap().keys().cloned().collect() };
    assert_eq!(
        keys(&v),
        [
            "daily", "now", "rules", "sections", "sessions", "subjects", "today"
        ]
    );
    assert_eq!(
        v["sessions"][0],
        json!({
            "id": id, "subjectId": econ, "source": "manual", "open": false,
            "startedAt": T0, "endedAt": at + STEP,
            "focusedS": 600, "idleS": 0, "distractedS": 5,
            "days": [["2027-01-15", 600]],
            "runs": [[T0, T0 + 10 * MIN, "distract"]],
            "blocks": [{ "ruleId": yt, "at": at, "response": "back", "respondedAt": at + 1_234 }],
        })
    );
    assert_eq!(
        keys(&v["subjects"][0]),
        [
            "archived",
            "color",
            "deleted",
            "id",
            "name",
            "points",
            "sectionId",
            "sort"
        ]
    );
    assert_eq!(keys(&v["rules"][0]), ["deleted", "id", "label"]);
    assert_eq!(
        v["daily"][0],
        json!({ "date": "2027-01-15", "focusedS": 600, "goalS": 7200, "streakDay": false, "freezeUsed": false })
    );
}

// ---- responded_at ----

#[test]
fn a_press_is_kept_and_an_ignored_overlay_has_none() {
    let mut db = garden();
    let econ = subject(&mut db, "Econ");
    let yt = rule(&db, "YouTube");
    db.start_session(&econ, T0).unwrap();
    db.apply_sample(&study(None), T0).unwrap();
    let mut at = feed(&mut db, &study(None), T0, 120);
    let mut want = Vec::new();
    // Back to work, pressed 2 s after it came up; then ignored; then Allow 5 min.
    at = feed(&mut db, &blocked(&yt), at, 1);
    db.lockin_respond("back", at + 2_000).unwrap();
    want.push((at, Some("back"), Some(at + 2_000)));
    at = feed(&mut db, &study(None), at, 6);
    at = feed(&mut db, &blocked(&yt), at, 1);
    want.push((at, Some("ignored"), None));
    at = feed(&mut db, &study(None), at, 6);
    at = feed(&mut db, &blocked(&yt), at, 1);
    db.lockin_respond("allow5", at + 700).unwrap();
    want.push((at, Some("allow5"), Some(at + 700)));
    at = feed(&mut db, &study(None), at, 72);
    // Still showing at Stop: ignored.
    at = feed(&mut db, &blocked(&yt), at, 1);
    want.push((at, Some("ignored"), None));
    db.stop_session(0, at).unwrap();
    let data = read(&db, at).unwrap();
    let got: Vec<_> = data.sessions[0]
        .blocks
        .iter()
        .map(|b| (b.at, b.response.as_deref(), b.responded_at))
        .collect();
    assert_eq!(got, want);
}

#[test]
fn migration_006_keeps_the_answers_a_garden_already_has() {
    let dir = temp_dir("m006");
    let path = dir.join("tilth.db");
    drop(Db::open(&path, T0).unwrap());
    {
        // Back to the shape P5 left it in, with an answered attempt.
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "ALTER TABLE blocks DROP COLUMN responded_at;
             PRAGMA user_version = 5;
             INSERT INTO blocks (id, rule_id, at, response, device_id)
               SELECT 'b', id, 7, 'back', 'x' FROM rules LIMIT 1;",
        )
        .unwrap();
    }
    let db = Db::open(&path, T0).unwrap();
    let row: (String, Option<i64>) = db
        .conn()
        .query_row("SELECT response, responded_at FROM blocks", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(row, ("back".to_string(), None));
    let version: i64 = db
        .conn()
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(version, 6);
    drop(db);
    std::fs::remove_dir_all(&dir).unwrap();
}

// ---- stats.term ----

#[test]
fn the_term_is_a_date_up_to_today_or_none() {
    let mut db = garden();
    let kept = |db: &Db| db.settings().unwrap().get(TERM_KEY).cloned();
    assert_eq!(kept(&db), None);
    for ok in ["2026-09-01", "2027-01-15", "2024-02-29", ""] {
        db.set_setting(TERM_KEY, ok, T0).unwrap();
        assert_eq!(kept(&db).as_deref(), Some(ok));
    }
    db.set_setting(TERM_KEY, "2026-09-01", T0).unwrap();
    for bad in [
        "2027-01-16",
        "2027-02-30",
        "2026-13-01",
        "2025-02-29",
        "2026-9-1",
        "26-09-01",
        "+026-09-01",
        " 026-09-01",
        "2026-09-01 ",
        "2026/09/01",
        "today",
        " ",
        "２026-09-0",
    ] {
        let e = db.set_setting(TERM_KEY, bad, T0).unwrap_err();
        assert_eq!(e.0, BAD_TERM, "{bad:?}");
    }
    assert_eq!(kept(&db).as_deref(), Some("2026-09-01"));
    // Today is the local day: it is still the 15th here an hour after UTC's midnight.
    db.set_date_of(|ms| streak::fixed_zone(ms, -300));
    let now = T0 + 17 * HOUR;
    assert!(db.set_setting(TERM_KEY, "2027-01-16", now).is_err());
    db.set_setting(TERM_KEY, "2027-01-15", now).unwrap();
}

// ---- the export ----

#[test]
fn the_export_holds_every_table_and_every_row() {
    let mut db = garden();
    let ib = db.create_section("IB \"HL\"", T0).unwrap().id;
    let econ = db.create_subject("中文 B", Some(&ib), None, T0).unwrap().id;
    let yt = rule(&db, "YouTube");
    db.start_session(&econ, T0).unwrap();
    db.apply_sample(&study(None), T0).unwrap();
    let at = feed(&mut db, &study(None), T0, 120);
    let at = feed(&mut db, &blocked(&yt), at, 1);
    db.stop_session(0, at).unwrap();
    db.delete_subject(&econ, at).unwrap();
    db.delete_section(&ib, at).unwrap();
    db.delete_rule(&yt, at).unwrap();
    db.get_garden(None, at).unwrap();

    let v: Value = serde_json::from_slice(&export(&db, at).unwrap()).unwrap();
    assert_eq!(v["app"], "tilth");
    assert_eq!(v["schema"], 6);
    assert_eq!(v["exportedAt"], at);
    assert_eq!(v.as_object().unwrap().len(), 4);
    let tables = v["tables"].as_object().unwrap();
    let names: Vec<String> = db
        .conn()
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(tables.keys().cloned().collect::<Vec<_>>(), names);
    assert!(names.len() >= 13);
    for name in &names {
        let st = db.conn().prepare(&format!("SELECT * FROM {name}")).unwrap();
        let mut columns: Vec<&str> = st.column_names().collect();
        columns.sort_unstable();
        let count: i64 = db
            .conn()
            .query_row(&format!("SELECT COUNT(*) FROM {name}"), [], |r| r.get(0))
            .unwrap();
        let rows = tables[name].as_array().unwrap();
        assert_eq!(rows.len() as i64, count, "{name}");
        for row in rows {
            let keys: Vec<&String> = row.as_object().unwrap().keys().collect();
            assert_eq!(keys, columns, "{name}");
        }
    }
    for name in ["blocks", "daily", "plants", "runs", "session_days", "tree"] {
        assert!(!tables[name].as_array().unwrap().is_empty(), "{name}");
    }
    // Soft-deleted rows are in it, and values keep their type.
    let s = &tables["subjects"][0];
    assert_eq!(
        (&s["name"], &s["deleted_at"]),
        (&json!("中文 B"), &json!(at))
    );
    assert_eq!(tables["sections"][0]["name"], "IB \"HL\"");
    assert_eq!(tables["sessions"][0]["focused_s"], 600);
    assert_eq!(tables["sessions"][0]["deleted_at"], Value::Null);
    assert_eq!(export_name(db.date_of(at)), "tilth-export-2027-01-15.json");
}

// ---- files ----

#[test]
fn a_file_is_never_overwritten() {
    let dir = temp_dir("files");
    let name = "tilth-export-2027-01-15.json";
    let names: Vec<String> = (0..3)
        .map(|i| {
            let p = save_new(&dir, name, format!("{i}").as_bytes()).unwrap();
            assert_eq!(p.parent(), Some(dir.as_path()));
            p.file_name().unwrap().to_str().unwrap().to_string()
        })
        .collect();
    assert_eq!(
        names,
        [
            name,
            "tilth-export-2027-01-15 (2).json",
            "tilth-export-2027-01-15 (3).json"
        ]
    );
    for (i, n) in names.iter().enumerate() {
        assert_eq!(std::fs::read_to_string(dir.join(n)).unwrap(), i.to_string());
    }
    // A folder of that name is stepped over too, and a gap is filled.
    std::fs::create_dir(dir.join("tilth-a.csv")).unwrap();
    let p = save_new(&dir, "tilth-a.csv", b"x").unwrap();
    assert_eq!(p, dir.join("tilth-a (2).csv"));

    // Many saves at once each get a file of their own.
    let paths: Vec<PathBuf> = std::thread::scope(|s| {
        let hands: Vec<_> = (0..16)
            .map(|i| {
                let dir = &dir;
                s.spawn(move || {
                    let p = save_new(dir, "tilth-race.csv", format!("{i}").as_bytes()).unwrap();
                    assert_eq!(std::fs::read_to_string(&p).unwrap(), i.to_string());
                    p
                })
            })
            .collect();
        hands.into_iter().map(|h| h.join().unwrap()).collect()
    });
    let mut unique = paths.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), 16);

    // A folder that is not there fails plainly.
    let e = save_new(&dir.join("gone"), "tilth-a.csv", b"x").unwrap_err();
    assert!(e.0.starts_with("The file could not be saved ("), "{}", e.0);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_file_written_in_part_is_removed() {
    let dir = temp_dir("part");
    std::fs::write(dir.join("tilth-a.csv"), "older").unwrap();
    // The disk fills up after the first bytes.
    let e = save_with(&dir, "tilth-a.csv", |file| {
        file.write_all(b"half of i")?;
        Err(std::io::Error::other("disk full"))
    })
    .unwrap_err();
    assert_eq!(e.0, "The file could not be saved (disk full).");
    assert!(!dir.join("tilth-a (2).csv").exists(), "the part is gone");
    assert_eq!(
        std::fs::read_to_string(dir.join("tilth-a.csv")).unwrap(),
        "older",
        "and nothing else is"
    );
    std::fs::remove_dir_all(&dir).unwrap();
}

#[cfg(unix)]
#[test]
fn a_link_to_nowhere_is_stepped_over() {
    let dir = temp_dir("link");
    let target = dir.join("elsewhere.txt");
    std::os::unix::fs::symlink(&target, dir.join("tilth-a.csv")).unwrap();
    let p = save_new(&dir, "tilth-a.csv", b"x").unwrap();
    assert_eq!(p, dir.join("tilth-a (2).csv"));
    assert!(!target.exists(), "nothing is written through the link");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn csv_names_are_bare_and_plain() {
    for ok in [
        "tilth-a.csv",
        "tilth-by-subject-2026-12-22.csv",
        "tilth--.csv",
    ] {
        assert!(csv_file(ok, "").is_ok(), "{ok}");
    }
    for bad in [
        "",
        "tilth-.csv",
        "tilth.csv",
        "a.csv",
        "tilth-a",
        "tilth-a.json",
        "tilth-a.csv.exe",
        "tilth-a.csv.csv",
        "tilth-a.CSV",
        "tilth-A.csv",
        "tilth-a b.csv",
        "tilth-a.csv\n",
        "tilth-a\0.csv",
        "tilth-..csv",
        "tilth-é.csv",
        "../tilth-a.csv",
        "..",
        "tilth-/../a.csv",
        "tilth-a/b.csv",
        "tilth-a\\b.csv",
        "tilth-..\\a.csv",
        "/tmp/tilth-a.csv",
        "C:\\tilth-a.csv",
        "tilth-c:a.csv",
    ] {
        assert_eq!(csv_file(bad, "x").unwrap_err().0, BAD_FILE_NAME, "{bad:?}");
    }
}

#[test]
fn a_csv_starts_with_one_byte_order_mark() {
    let text = "Subject,Minutes\r\n中文 B,12.5\r\n";
    let want = [&b"\xEF\xBB\xBF"[..], text.as_bytes()].concat();
    assert_eq!(csv_file("tilth-a.csv", text).unwrap(), want);
    let marked = format!("\u{FEFF}{text}");
    assert_eq!(csv_file("tilth-a.csv", &marked).unwrap(), want);
}

#[test]
fn files_go_to_the_first_folder_that_is_there() {
    let dir = temp_dir("folder");
    let gone = dir.join("Downloads");
    let pick = first_folder([Some(gone.clone()), Some(dir.clone())]);
    assert_eq!(pick.unwrap(), dir);
    assert_eq!(first_folder([None, Some(dir.clone())]).unwrap(), dir);
    std::fs::create_dir(&gone).unwrap();
    let pick = first_folder([Some(gone.clone()), Some(dir.clone())]);
    assert_eq!(pick.unwrap(), gone);
    assert_eq!(first_folder([None, None]).unwrap_err().0, NO_FOLDER);
    std::fs::remove_dir_all(&dir).unwrap();
}

// ---- a big garden ----

/// Five years: 8,000 sessions, 40,000 runs, 8,000 blocked attempts. On disk, as the app has it.
/// Run in release with `--nocapture` for the figures.
#[test]
fn five_years_are_read_quickly() {
    const SESSIONS: i64 = 8_000;
    let dir = temp_dir("big");
    let path = dir.join("tilth.db");
    let mut db = Db::open(&path, T0).unwrap();
    let subjects: Vec<String> = (0..12)
        .map(|i| subject(&mut db, &format!("Subject {i}")))
        .collect();
    let yt = rule(&db, "YouTube");
    let span = 5 * 365 * 24 * HOUR;
    let first = T0 - span;
    let tx = db.conn().unchecked_transaction().unwrap();
    let mut days: BTreeMap<String, i64> = BTreeMap::new();
    for i in 0..SESSIONS {
        let id = uuid::Uuid::now_v7().to_string();
        let start = first + i * (span / SESSIONS);
        // Five runs of 8 minutes, 2 minutes apart.
        tx.execute(
            "INSERT INTO sessions (id, subject_id, source, started_at, ended_at, focused_s, idle_s, distracted_s,
               longest_run_s, points, status, updated_at, device_id)
             VALUES (?1, ?2, ?3, ?4, ?5, 2400, 240, 240, 480, 40, 'planted', ?5, 'dev')",
            params![
                id,
                subjects[(i % 12) as usize],
                if i % 3 == 0 { "auto" } else { "manual" },
                start,
                start + 48 * MIN
            ],
        )
        .unwrap();
        for r in 0..5 {
            tx.execute(
                "INSERT INTO runs (id, session_id, started_at, ended_at, ended_by) VALUES (?1, ?2, ?3, ?4, 'idle')",
                params![
                    uuid::Uuid::now_v7().to_string(),
                    id,
                    start + r * 10 * MIN,
                    start + (r * 10 + 8) * MIN
                ],
            )
            .unwrap();
        }
        // One in ten is from before migration 003.
        let date = streak::date_key(db.date_of(start));
        if i % 10 != 0 {
            tx.execute(
                "INSERT INTO session_days (id, session_id, date, focused_s, updated_at, device_id)
                 VALUES (?1, ?2, ?3, 2400, 0, 'dev')",
                params![uuid::Uuid::now_v7().to_string(), id, date],
            )
            .unwrap();
        }
        *days.entry(date).or_default() += 2400;
        tx.execute(
            "INSERT INTO blocks (id, session_id, rule_id, at, response, device_id, responded_at)
             VALUES (?1, ?2, ?3, ?4, 'back', 'dev', ?4)",
            params![uuid::Uuid::now_v7().to_string(), id, yt, start + 8 * MIN],
        )
        .unwrap();
    }
    for (date, secs) in &days {
        tx.execute(
            "INSERT INTO daily (date, focused_s, goal_s, streak_day, updated_at) VALUES (?1, ?2, 7200, 0, 0)",
            params![date, secs],
        )
        .unwrap();
    }
    tx.commit().unwrap();
    drop(db);

    let db = Db::open(&path, T0).unwrap();
    let t = Instant::now();
    let data = read(&db, T0).unwrap();
    let took = t.elapsed();
    let t = Instant::now();
    let json = serde_json::to_vec(&data).unwrap();
    let sent = t.elapsed();
    let t = Instant::now();
    let all = export(&db, T0).unwrap();
    let exported = t.elapsed();
    println!(
        "read {took:?}; as JSON {sent:?}, {} KB; export {exported:?}, {} KB",
        json.len() / 1024,
        all.len() / 1024
    );
    assert_eq!(data.sessions.len() as i64, SESSIONS);
    assert_eq!(
        data.sessions.iter().map(|s| s.runs.len()).sum::<usize>(),
        40_000
    );
    assert!(data.sessions.iter().all(|s| {
        s.blocks.len() == 1 && s.days.iter().map(|d| d.1).sum::<i64>() == s.focused_s
    }));
    // Loose, so a busy machine does not fail it: a scan of every run per session would take
    // minutes.
    let limit = if cfg!(debug_assertions) {
        10_000
    } else {
        1_000
    };
    assert!(took.as_millis() < limit, "{took:?}");
    assert!(exported.as_millis() < 2 * limit, "{exported:?}");
    drop(db);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_restored_subject_is_read_as_live() {
    let mut db = garden();
    let econ = subject(&mut db, "Econ");
    db.delete_subject(&econ, T0).unwrap();
    assert!(read(&db, T0).unwrap().subjects[0].deleted);
    db.restore(Kind::Subject, &econ, T0).unwrap();
    assert!(!read(&db, T0).unwrap().subjects[0].deleted);
}
