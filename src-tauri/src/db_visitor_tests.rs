//! Lucky visitors against the database (spec 2.15): what a visit and a stretch are read from, and
//! which plants get the luck. The pure rules are tested in `visitors.rs` and `plants.rs`.

use super::*;
use crate::classify::Class;
use crate::plants::species_catalog;

/// Friday 2027-01-15, 08:00 UTC.
const T0: i64 = 1_800_000_000_000;
const MIN_MS: i64 = 60_000;
const HOUR_MS: i64 = 3_600_000;

/// A garden in UTC, with the clock driving its sessions, and a subject in it.
fn garden() -> (Db, String) {
    let mut db = Db::open_in_memory(T0).unwrap();
    db.set_date_of(|ms| streak::fixed_zone(ms, 0));
    let subject = db.create_subject("Econ", None, None, T0).unwrap().id;
    (db, subject)
}

/// `minutes` ticks of the open session after `from`; the time after the last.
fn tick(db: &mut Db, from: i64, minutes: i64) -> i64 {
    for m in 1..=minutes {
        db.tick(60, from + m * MIN_MS).unwrap();
    }
    from + minutes * MIN_MS
}

/// A whole session of `minutes` from `from`: what it planted, and when it ended.
fn study(db: &mut Db, subject: &str, from: i64, minutes: i64) -> (Option<Planted>, i64) {
    db.start_session(subject, from).unwrap();
    let end = tick(db, from, minutes);
    (db.stop_session(0, end).unwrap().0.planted, end)
}

/// Samples of `state` every 5 s for `minutes` after `from`, saved each minute; the last one's time.
fn sample(db: &mut Db, state: State, from: i64, minutes: i64) -> i64 {
    for n in 1..=minutes * 12 {
        let at = from + n * 5000;
        db.apply_sample(&Class::of(state), at).unwrap();
        if n % 12 == 0 {
            db.save(at).unwrap();
        }
    }
    from + minutes * MIN_MS
}

/// The visitor here, its plants left and its luck.
fn here(db: &Db, now: i64) -> Option<(String, i64, u32)> {
    let v = db.visit(now).unwrap()?;
    Some((v.visitor, v.plants_left, v.luck))
}

fn hare(left: i64) -> Option<(String, i64, u32)> {
    Some(("gold-hare".into(), left, 2))
}

#[test]
fn two_hours_across_two_sessions_bring_the_hare() {
    let (mut db, econ) = garden();
    let maths = db.create_subject("Maths", None, None, T0).unwrap().id;
    let fresh = db.get_garden(None, T0).unwrap();
    assert_eq!((fresh.visit, fresh.stretch_s), (None, 0));

    let (first, end) = study(&mut db, &econ, T0, 70);
    let first = first.unwrap();
    assert_eq!(first.luck, 1, "no visitor, no luck");
    // A pause of ten minutes keeps the stretch, and one a moment longer ends it.
    assert_eq!(db.stretch_s(end + 10 * MIN_MS).unwrap(), 70 * 60);
    assert_eq!(db.stretch_s(end + 10 * MIN_MS + 1).unwrap(), 0);

    let start = end + 5 * MIN_MS;
    db.start_session(&maths, start).unwrap();
    let at = tick(&mut db, start, 49);
    assert_eq!(here(&db, at), None);
    assert_eq!(db.stretch_s(at).unwrap(), 119 * 60);
    let at = tick(&mut db, at, 1);
    assert_eq!(here(&db, at), hare(3));
    let g = db.get_garden(None, at).unwrap();
    assert_eq!(g.stretch_s, 120 * 60);
    assert_eq!(
        serde_json::to_value(&g).unwrap()["visit"],
        serde_json::json!({
            "visitor": "gold-hare", "arrivedAt": at, "leavesAt": at + 24 * HOUR_MS,
            "plantsLeft": 3, "luck": 2
        })
    );

    // The session that brought it has its luck: the lucky roll of its own id.
    let end = tick(&mut db, at, 20);
    let planted = db.stop_session(0, end).unwrap().0.planted.unwrap();
    assert_eq!(planted.luck, 2);
    let found = HashSet::from([first.species]);
    let luck = Luck {
        times: 2,
        found: Some(&found),
    };
    assert_eq!(
        (planted.rarity, planted.species.as_str()),
        plants::roll(species_catalog(), &planted.session_id, 70 * 60, 0, &luck)
    );
    assert_eq!(serde_json::to_value(&planted).unwrap()["luck"], 2);
    assert_eq!(here(&db, end), hare(2));

    // Two more plants use it up, the last of them still with its luck.
    let (second, end) = study(&mut db, &econ, end + HOUR_MS, 12);
    assert_eq!((second.unwrap().luck, here(&db, end)), (2, hare(1)));
    let (third, end) = study(&mut db, &econ, end + HOUR_MS, 12);
    assert_eq!((third.unwrap().luck, here(&db, end)), (2, None));
    let (fourth, _) = study(&mut db, &econ, end + HOUR_MS, 12);
    assert_eq!(fourth.unwrap().luck, 1);
}

#[test]
fn a_stronger_visitor_takes_its_place_and_goes_after_a_day() {
    let (mut db, econ) = garden();
    db.start_session(&econ, T0).unwrap();
    let at = tick(&mut db, T0, 180);
    assert_eq!(here(&db, at), Some(("silver-fox".into(), 3, 3)));
    let at = tick(&mut db, at, 60);
    let stag = |left| Some(("white-stag".to_string(), left, 4));
    assert_eq!(here(&db, at), stag(3));
    let planted = db.stop_session(0, at).unwrap().0.planted.unwrap();
    assert_eq!(planted.luck, 4);
    assert_eq!(here(&db, at + 24 * HOUR_MS - 1), stag(2));
    assert_eq!(here(&db, at + 24 * HOUR_MS), None);
}

#[test]
fn a_session_under_ten_minutes_brings_nobody() {
    let (mut db, econ) = garden();
    let (_, end) = study(&mut db, &econ, T0, 115);
    let start = end + MIN_MS;
    db.start_session(&econ, start).unwrap();
    let at = tick(&mut db, start, 9);
    assert_eq!(here(&db, at), None);
    assert_eq!(db.stretch_s(at).unwrap(), 124 * 60, "the stretch shows it");
    let at = tick(&mut db, at, 1);
    assert_eq!(here(&db, at), hare(3), "from its 10th minute");
}

#[test]
fn a_legendary_uses_up_no_luck_and_has_none() {
    let (mut db, econ) = garden();
    db.start_session(&econ, T0).unwrap();
    let at = tick(&mut db, T0, 125);
    // A hundred hours before today, so the glasswing sapling is owed.
    db.conn()
        .execute(
            "INSERT INTO daily (date, focused_s, goal_s, streak_day, freeze_used, updated_at)
             VALUES ('2026-01-01', 360000, 0, 0, 0, 0)",
            [],
        )
        .unwrap();
    let planted = db.stop_session(0, at).unwrap().0.planted.unwrap();
    assert_eq!((planted.rarity, planted.luck), (Rarity::Legendary, 1));
    assert_eq!(here(&db, at), hare(3));
}

#[test]
fn samples_keep_or_end_a_stretch_and_detected_sessions_bring_nobody() {
    let (mut db, econ) = garden();
    db.set_tracker_available(true);
    db.apply_sample(&Class::of(State::Study), T0).unwrap();
    db.start_session(&econ, T0).unwrap();
    db.apply_sample(&Class::of(State::Study), T0).unwrap();
    let minutes = |db: &Db, at: i64| db.stretch_s(at).unwrap() / 60;
    let at = sample(&mut db, State::Study, T0, 60);
    let at = sample(&mut db, State::Idle, at, 9);
    assert_eq!(minutes(&db, at), 60, "an idle pause keeps it");
    let at = sample(&mut db, State::Study, at, 30);
    let at = sample(&mut db, State::Distract, at, 1);
    assert_eq!(minutes(&db, at), 90, "a minute on a blocked app too");
    let at = sample(&mut db, State::Study, at, 31);
    assert_eq!(here(&db, at), hare(3));
    let at = sample(&mut db, State::Distract, at, 2);
    assert_eq!(minutes(&db, at), 0, "two minutes end it");
    assert_eq!(here(&db, at), hare(3), "and the visitor stays");

    let (mut db, _) = garden();
    db.set_tracker_available(true);
    let at = sample(&mut db, State::Study, T0, 150);
    let open = db.open_session().unwrap().unwrap();
    assert_eq!(open.source, Source::Auto);
    assert_eq!((here(&db, at), db.stretch_s(at).unwrap()), (None, 0));
}

#[test]
fn a_detected_session_planted_meanwhile_has_the_luck() {
    let (mut db, econ) = garden();
    db.set_tracker_available(true);
    let at = sample(&mut db, State::Study, T0, 30);
    // Starting one by hand sends the detected one to the inbox.
    db.start_session(&econ, at).unwrap();
    let at = sample(&mut db, State::Study, at, 125);
    assert_eq!(here(&db, at), hare(3));
    let waiting = db.list_inbox().unwrap();
    assert_eq!(waiting.len(), 1);
    let done = db
        .resolve_inbox(&waiting[0].id, "plant", Some(&econ), None, at)
        .unwrap();
    assert_eq!(done.planted.unwrap().luck, 2);
    assert_eq!(here(&db, at), hare(2));
}

#[test]
fn plants_from_before_p4_have_no_luck() {
    let (mut db, econ) = garden();
    let (_, end) = study(&mut db, &econ, T0, 130);
    db.conn().execute("DELETE FROM plants", []).unwrap();
    db.conn().execute("DELETE FROM unlocks", []).unwrap();
    assert_eq!(here(&db, end), hare(3));
    db.catch_up(end).unwrap();
    let id: String = db
        .conn()
        .query_row("SELECT id FROM sessions", [], |r| r.get(0))
        .unwrap();
    let plant = db.plants().unwrap().remove(0);
    assert_eq!(
        (plant.rarity, plant.species.as_str()),
        plants::roll(species_catalog(), &id, 130 * 60, 0, &Luck::NONE)
    );
}

#[test]
fn a_sleep_ends_a_stretch_the_clock_drives() {
    // 70 minutes, 8 hours asleep (2 of them count), then two hours: the hare comes with the last.
    let (mut db, econ) = garden();
    db.start_session(&econ, T0).unwrap();
    let woke = tick(&mut db, T0, 70) + 8 * HOUR_MS;
    db.tick(120, woke).unwrap();
    assert_eq!(db.stretch_s(woke).unwrap(), 0);
    let at = tick(&mut db, woke, 119);
    assert_eq!((here(&db, at), db.stretch_s(at).unwrap()), (None, 119 * 60));
    db.tick(60, at + MIN_MS).unwrap();
    let visit = db.visit(at + MIN_MS).unwrap().unwrap();
    assert_eq!(visit.arrived_at, at + MIN_MS, "when it really came");
    // A nap no longer than a break keeps a stretch.
    let (mut db, econ) = garden();
    db.start_session(&econ, T0).unwrap();
    let woke = tick(&mut db, T0, 60) + 8 * MIN_MS;
    db.tick(120, woke).unwrap();
    let at = tick(&mut db, woke, 5);
    assert_eq!(db.stretch_s(at).unwrap(), 67 * 60);
}

#[test]
fn a_session_under_ten_minutes_is_no_pause_and_start_never_dips() {
    let (mut db, econ) = garden();
    let (_, end) = study(&mut db, &econ, T0, 115);
    let (short, end) = study(&mut db, &econ, end + 2 * MIN_MS, 9);
    assert!(short.is_none());
    let start = end + MIN_MS;
    assert_eq!(db.stretch_s(start).unwrap(), 115 * 60);
    let (planted, end) = study(&mut db, &econ, start, 10);
    assert_eq!(planted.unwrap().luck, 2);
    assert_eq!(db.stretch_s(end).unwrap(), 125 * 60);
    // The pause before Start is over at Start, not at the first tick.
    let start = end + 9 * MIN_MS + 30_000;
    db.start_session(&econ, start).unwrap();
    assert_eq!(db.stretch_s(start + 45_000).unwrap(), 125 * 60);
    let at = tick(&mut db, start, 1);
    assert_eq!(db.stretch_s(at).unwrap(), 126 * 60);
}
