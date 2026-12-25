//! What the what's-new card is told, and when it stays quiet.

use super::*;
use crate::classify::{Class, State};
use crate::streak::fixed_zone;

/// Friday 2027-01-15, 08:00 UTC.
const T0: i64 = 1_800_000_000_000;
const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;
const DAY: i64 = 24 * HOUR;

/// A garden in UTC, without the tracker, so sessions run on the clock.
fn garden() -> Db {
    let mut db = Db::open_in_memory(T0).unwrap();
    db.set_date_of(|ms| fixed_zone(ms, 0));
    db
}

fn subject(db: &mut Db, name: &str) -> String {
    db.create_subject(name, None, None, T0).unwrap().id
}

/// A manual session of `min` minutes from `at`, stopped.
fn study(db: &mut Db, subject: &str, at: i64, min: i64) {
    db.start_session(subject, at).unwrap();
    for i in 1..=min {
        db.tick(60, at + i * MIN).unwrap();
    }
    db.stop_session(0, at + min * MIN).unwrap();
}

fn news(db: &Db, now: i64) -> WhatsNew {
    whats_new(db, now).unwrap().expect("something new")
}

#[test]
fn quiet_on_a_first_launch_within_four_hours_and_when_nothing_changed() {
    let mut db = garden();
    let econ = subject(&mut db, "Econ");
    study(&mut db, &econ, T0, 20);
    // Never seen: a first launch, or a garden from before P7.
    assert_eq!(whats_new(&db, T0 + DAY).unwrap(), None);

    let seen = T0 + HOUR;
    mark(&db, seen).unwrap();
    assert_eq!(whats_new(&db, seen + 10 * HOUR).unwrap(), None);

    study(&mut db, &econ, seen, 12);
    assert_eq!(whats_new(&db, seen + AWAY_MS - 1).unwrap(), None);
    assert!(whats_new(&db, seen + AWAY_MS).unwrap().is_some());
    // The clock set back to before it was seen.
    assert_eq!(whats_new(&db, seen - DAY).unwrap(), None);
    // Asking changes nothing; marking does.
    assert!(whats_new(&db, seen + AWAY_MS).unwrap().is_some());
    mark(&db, seen + AWAY_MS).unwrap();
    assert_eq!(whats_new(&db, seen + 3 * AWAY_MS).unwrap(), None);
}

#[test]
fn branches_are_told_from_the_points_they_had() {
    let mut db = garden();
    let econ = subject(&mut db, "Econ");
    let math = subject(&mut db, "Math");
    let still = subject(&mut db, "Still");
    let gone = subject(&mut db, "Gone");
    study(&mut db, &econ, T0, 20);
    study(&mut db, &still, T0 + HOUR, 10);
    mark(&db, T0 + 2 * HOUR).unwrap();
    let late = subject(&mut db, "Late");
    study(&mut db, &econ, T0 + 2 * HOUR, 11);
    study(&mut db, &math, T0 + 3 * HOUR, 15);
    study(&mut db, &late, T0 + 4 * HOUR, 12);
    study(&mut db, &gone, T0 + 5 * HOUR, 12);
    db.delete_subject(&gone, T0 + 6 * HOUR).unwrap();
    db.archive_subject(&math, true, T0 + 6 * HOUR).unwrap();
    let new = news(&db, T0 + 7 * HOUR);
    let told: Vec<_> = new
        .branches
        .iter()
        .map(|b| (b.name.as_str(), b.from, b.to))
        .collect();
    assert_eq!(told, [("Math", 0, 15), ("Late", 0, 12), ("Econ", 20, 31)]);
    assert_eq!(new.branches[2].subject_id, econ);
    assert_eq!(new.since, T0 + 2 * HOUR);
}

#[test]
fn plants_are_told_by_slot_new_species_first() {
    let mut db = garden();
    let econ = subject(&mut db, "Econ");
    let plant = |db: &Db, slot: i64, species: &str, rarity: &str, at: i64| {
        db.conn()
            .execute(
                "INSERT INTO plants (id, species, rarity, slot, planted_at, updated_at, device_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?5, 'dev')",
                params![Uuid::now_v7().to_string(), species, rarity, slot, at],
            )
            .unwrap();
    };
    plant(&db, 0, "clover", "common", T0);
    mark(&db, T0 + HOUR).unwrap();
    plant(&db, 1, "clover", "common", T0 + 2 * HOUR);
    plant(&db, 2, "fern", "uncommon", T0 + 3 * HOUR);
    // Planted by a launch, for a session that ended before the garden was last seen.
    plant(&db, 3, "moonflower", "rare", T0 + HOUR - 1);
    plant(&db, 4, "fern", "uncommon", T0 + 4 * HOUR);
    let new = news(&db, T0 + 6 * HOUR);
    let told: Vec<_> = new
        .plants
        .iter()
        .map(|p| (p.species.as_str(), p.is_new))
        .collect();
    assert_eq!(
        told,
        [
            ("fern", true),
            ("moonflower", true),
            ("clover", false),
            ("fern", false)
        ]
    );
    let _ = econ;
    // Read as the window reads it.
    let json = serde_json::to_value(&new).unwrap();
    assert_eq!(
        json["plants"][1],
        serde_json::json!({ "species": "moonflower", "rarity": "rare", "isNew": true })
    );
    assert_eq!(json["freezesUsed"], 0);
    assert!(json["streakEnded"].is_null());
}

#[test]
fn a_session_the_launch_closed_is_among_them() {
    let mut db = garden();
    let econ = subject(&mut db, "Econ");
    db.start_session(&econ, T0).unwrap();
    for i in 1..=30 {
        db.tick(60, T0 + i * MIN).unwrap();
    }
    // The window was last seen as the app quit, the session still open.
    mark(&db, T0 + 30 * MIN).unwrap();
    db.close_open_sessions(T0 + DAY).unwrap();
    let new = news(&db, T0 + DAY);
    assert_eq!(new.plants.len(), 1);
    // Its points were on the branch already.
    assert_eq!(new.branches, []);
}

#[test]
fn animals_and_the_inbox_are_told() {
    let mut db = garden();
    db.set_tracker_available(true);
    let econ = subject(&mut db, "Econ");
    let auto = |db: &mut Db, from: i64| {
        let c = Class {
            state: State::Study,
            subject_id: None,
            rule_id: None,
        };
        for i in 1..=150 {
            db.apply_sample(&c, from + i * 5_000).unwrap();
            if i % 12 == 0 {
                db.save(from + i * 5_000).unwrap();
            }
        }
        db.close_open_sessions(from + HOUR).unwrap();
    };
    auto(&mut db, T0);
    assert_eq!(db.inbox_count().unwrap(), 1);
    mark(&db, T0 + HOUR).unwrap();
    // The same one still waiting is nothing new.
    assert_eq!(whats_new(&db, T0 + 6 * HOUR).unwrap(), None);
    auto(&mut db, T0 + 6 * HOUR);
    let new = news(&db, T0 + 8 * HOUR);
    assert_eq!(new.inbox, 2);
    assert_eq!((new.plants.len(), new.branches.len()), (0, 0));

    mark(&db, T0 + 8 * HOUR).unwrap();
    db.set_tracker_available(false);
    study(&mut db, &econ, T0 + 9 * HOUR, 61);
    let new = news(&db, T0 + 13 * HOUR);
    assert_eq!(new.animals, ["snail"]);
    assert_eq!(new.inbox, 2);
}

#[test]
fn decorations_are_told_in_the_order_they_were_earned() {
    let mut db = garden();
    let hours = |db: &Db, hours: i64| {
        db.conn()
            .execute(
                "INSERT INTO daily (date, focused_s, goal_s, streak_day, updated_at)
                 VALUES ('2027-01-01', ?1, 0, 0, 0) ON CONFLICT(date) DO UPDATE SET focused_s = ?1",
                [hours * 3600],
            )
            .unwrap();
    };
    hours(&db, 50);
    db.catch_up(T0).unwrap();
    mark(&db, T0 + HOUR).unwrap();
    assert_eq!(whats_new(&db, T0 + 6 * HOUR).unwrap(), None);
    // One decoration is news enough, and the bench and the lantern are not told again.
    hours(&db, 60);
    db.catch_up(T0 + 2 * HOUR).unwrap();
    let new = news(&db, T0 + 6 * HOUR);
    assert_eq!(
        (new.decor.as_slice(), new.animals.len()),
        (&["fence".to_string()][..], 0)
    );
    // Many at one time come in the order of their hours, not of the alphabet.
    hours(&db, 200);
    db.catch_up(T0 + 3 * HOUR).unwrap();
    let new = news(&db, T0 + 6 * HOUR);
    assert_eq!(
        new.decor[..6],
        [
            "fence",
            "pond",
            "birdbath",
            "beehive",
            "lantern-2",
            "lantern-3"
        ]
    );
    assert_eq!(new.decor[12..], ["lantern-10", "lantern-11"]);
    assert_eq!(new.animals, ["fox", "owl"]);
    let json = serde_json::to_value(&new).unwrap();
    assert_eq!(json["decor"][0], "fence");
}

/// A `daily` row, `days` after Friday 2027-01-15, with a goal of ten minutes.
fn day(db: &Db, days: i64, streak_day: bool) {
    let date = streak::date_key(fixed_zone(T0 + days * DAY, 0));
    db.conn()
        .execute(
            "INSERT INTO daily (date, focused_s, goal_s, streak_day, updated_at) VALUES (?1, ?2, 600, ?3, 0)",
            params![date, if streak_day { 600 } else { 60 }, streak_day],
        )
        .unwrap();
}

#[test]
fn a_freeze_and_a_streak_that_ended_are_told() {
    // Streak days on Friday, Saturday and Sunday, then nothing: Monday takes that week's freeze
    // and Tuesday ends the streak.
    let mut db = garden();
    for n in 0..3 {
        day(&db, n, true);
    }
    let seen = T0 + 2 * DAY;
    mark(&db, seen).unwrap();
    // Monday: today can still be a streak day.
    assert_eq!(whats_new(&db, T0 + 3 * DAY).unwrap(), None);
    let tuesday = news(&db, T0 + 4 * DAY);
    assert_eq!((tuesday.freezes_used, tuesday.streak_ended), (1, None));
    let wednesday = news(&db, T0 + 5 * DAY);
    assert_eq!(
        (wednesday.freezes_used, wednesday.streak_ended),
        (1, Some(3))
    );
    // The same once the garden has been read, which writes the days and the freeze.
    db.get_garden(None, T0 + 5 * DAY).unwrap();
    assert_eq!(news(&db, T0 + 5 * DAY), wednesday);
    // Studying again since does not hide that it ended.
    day(&db, 5, true);
    assert_eq!(news(&db, T0 + 5 * DAY).streak_ended, Some(3));
    // Seen on Wednesday, it is not told again.
    mark(&db, T0 + 5 * DAY).unwrap();
    assert_eq!(whats_new(&db, T0 + 5 * DAY + 5 * HOUR).unwrap(), None);
}

#[test]
fn of_two_streaks_that_ended_the_longest_is_told() {
    let mut db = garden();
    // Three days, two missed (one frozen), one day, then a week of nothing.
    for (n, met) in [
        (0, true),
        (1, true),
        (2, true),
        (3, false),
        (4, false),
        (5, true),
        (6, false),
    ] {
        day(&db, n, met);
    }
    mark(&db, T0).unwrap();
    db.get_garden(None, T0 + 20 * DAY).unwrap();
    let new = news(&db, T0 + 20 * DAY);
    assert_eq!(new.streak_ended, Some(3));
}

#[test]
fn the_mark_is_one_row_that_settings_cannot_reach() {
    let mut db = garden();
    for i in 0..5 {
        mark(&db, T0 + i).unwrap();
    }
    let rows: i64 = db
        .conn()
        .query_row("SELECT COUNT(*) FROM events", [], |r| r.get(0))
        .unwrap();
    assert_eq!(rows, 1);
    let settings = db.settings().unwrap();
    assert!(settings.keys().all(|k| !k.contains("seen")));
    // One that cannot be read is no mark, not an error.
    db.conn()
        .execute("UPDATE events SET payload = 'not json'", [])
        .unwrap();
    assert_eq!(whats_new(&db, T0 + DAY).unwrap(), None);
    mark(&db, T0 + DAY).unwrap();
    let econ = subject(&mut db, "Econ");
    study(&mut db, &econ, T0 + DAY, 10);
    assert!(whats_new(&db, T0 + 2 * DAY).unwrap().is_some());
}

#[test]
fn the_tour_is_done_or_not() {
    let mut db = garden();
    for value in ["1", "0"] {
        db.set_setting("tour.done", value, T0).unwrap();
        assert_eq!(db.settings().unwrap()["tour.done"], value);
    }
    for value in ["", "yes", "2", "true"] {
        assert_eq!(
            db.set_setting("tour.done", value, T0).unwrap_err().0,
            "Use 1 or 0."
        );
    }
    assert_eq!(db.settings().unwrap()["tour.done"], "0");
}

#[test]
fn the_desktops_settings_are_checked() {
    let mut db = Db::open_in_memory(T0).unwrap();
    for key in ["close.tray", "notify.plant", "notify.goal", "notify.streak"] {
        db.set_setting(key, "0", T0).unwrap();
        for bad in ["", "yes", "01"] {
            let said = db.set_setting(key, bad, T0).unwrap_err().0;
            assert_eq!(said, "Use 1 or 0.");
        }
        assert_eq!(db.settings().unwrap()[key], "0");
    }
    for good in ["22:00-08:00", "00:00-23:59", ""] {
        db.set_setting("notify.quiet", good, T0).unwrap();
        assert_eq!(db.settings().unwrap()["notify.quiet"], good);
    }
    for bad in [
        "banana",
        "22:00",
        "22:00-22:00",
        "24:00-08:00",
        "22:60-08:00",
        "2:00-08:00",
        "22:00-08:00-",
        "2é:0-08:00",
    ] {
        assert_eq!(
            db.set_setting("notify.quiet", bad, T0).unwrap_err().0,
            "Quiet hours are two different times, such as 22:00-08:00."
        );
    }
}
