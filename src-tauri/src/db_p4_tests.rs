//! P4's planting and unlock rules against the database (spec 2.3 "How P4 plants", 2.4 "How P4
//! unlocks animals"), and P7b's decorations, which unlock as animals do (2.5). The pure rules are
//! tested in `plants.rs`.

use super::*;
use crate::plants::{HOUR_S, Luck, species_catalog};

const T0: i64 = 1_800_000_000_000;
const MIN: i64 = 60;
const MIN_MS: i64 = 60_000;
const HOUR_MS: i64 = 3_600_000;

/// A garden in UTC. T0 is Friday 2027-01-15, 08:00 UTC.
fn db() -> Db {
    let mut db = Db::open_in_memory(T0).unwrap();
    db.set_date_of(|ms| streak::fixed_zone(ms, 0));
    db
}

fn econ(db: &mut Db) -> String {
    db.create_subject("Econ", None, None, T0).unwrap().id
}

/// The first id `<prefix>-<n>` whose roll (no legendaries) at `run_s` with no epics that week
/// passes `ok`.
fn find_id(prefix: &str, run_s: i64, ok: impl Fn(Rarity, &str) -> bool) -> String {
    (0..1_000_000)
        .map(|n| format!("{prefix}-{n}"))
        .find(|id| {
            let (r, s) = plants::roll(species_catalog(), id, run_s, 0, &Luck::NONE);
            ok(r, s)
        })
        .expect("an id")
}

/// The first `count` ids with that prefix whose roll at `run_s` passes `ok`.
fn find_ids(
    prefix: &str,
    run_s: i64,
    count: usize,
    ok: impl Fn(Rarity, &str) -> bool,
) -> Vec<String> {
    (0..1_000_000)
        .map(|n| format!("{prefix}-{n}"))
        .filter(|id| {
            let (r, s) = plants::roll(species_catalog(), id, run_s, 0, &Luck::NONE);
            ok(r, s)
        })
        .take(count)
        .collect()
}

/// Opens a session with a chosen id, as `start_session` would.
fn open_as(db: &mut Db, subject: &str, id: &str, start: i64) {
    db.conn()
        .execute(
            "INSERT INTO sessions (id, subject_id, source, started_at, status, updated_at, device_id)
             VALUES (?1, ?2, 'manual', ?3, 'open', ?3, 'dev')",
            params![id, subject, start],
        )
        .unwrap();
}

/// A session with a chosen id: `minutes` ticked a minute at a time, then stopped.
fn study_as(db: &mut Db, subject: &str, id: &str, minutes: i64, start: i64) -> StopResult {
    open_as(db, subject, id, start);
    for m in 1..=minutes {
        db.tick(MIN, start + m * MIN_MS).unwrap();
    }
    db.stop_session(0, start + minutes * MIN_MS).unwrap().0
}

/// A session closed as planted by a build from before P4, with no plant.
fn planted_before_p4(db: &Db, subject: &str, id: &str, ended_at: i64, run_s: i64) {
    db.conn()
        .execute(
            "INSERT INTO sessions (id, subject_id, source, started_at, ended_at, focused_s, longest_run_s,
               points, status, updated_at, device_id)
             VALUES (?1, ?2, 'manual', ?3, ?4, ?5, ?5, ?6, 'planted', ?4, 'old')",
            params![
                id,
                subject,
                ended_at - run_s * 1000,
                ended_at,
                run_s,
                run_s / 60
            ],
        )
        .unwrap();
}

/// Every plants row, deleted ones included, by slot: (session, species, rarity, slot,
/// planted_at, deleted).
type Row4 = (String, String, String, i64, i64, bool);
fn all_plants(db: &Db) -> Vec<Row4> {
    db.conn()
        .prepare(
            "SELECT session_id, species, rarity, slot, planted_at, deleted_at IS NOT NULL
             FROM plants ORDER BY slot",
        )
        .unwrap()
        .query_map([], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        })
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn unlocks_of(db: &Db, kind: &str) -> Vec<(String, i64)> {
    db.unlocks()
        .unwrap()
        .into_iter()
        .filter(|u| u.kind == kind)
        .map(|u| (u.r#ref, u.at))
        .collect()
}

/// A `daily` row, as P3 writes it.
fn day_row_of(db: &Db, date: NaiveDate, focused_s: i64, goal_s: i64) {
    db.conn()
        .execute(
            "INSERT INTO daily (date, focused_s, goal_s, streak_day, freeze_used, updated_at)
             VALUES (?1, ?2, ?3, ?4, 0, 0)",
            params![
                streak::date_key(date),
                focused_s,
                goal_s,
                streak::is_streak_day(focused_s, goal_s) as i64
            ],
        )
        .unwrap();
}

fn date(ms: i64) -> NaiveDate {
    streak::fixed_zone(ms, 0)
}

fn soft_delete_plant(db: &Db, slot: i64) {
    db.conn()
        .execute("UPDATE plants SET deleted_at = 1 WHERE slot = ?1", [slot])
        .unwrap();
}

#[test]
fn migration_004_holds_one_plant_per_session_and_one_unlock_each() {
    let mut db = db();
    let s = econ(&mut db);
    let stop = study_as(&mut db, &s, "only", 10, T0);
    assert!(stop.planted.is_some());
    let again = db.conn().execute(
        "INSERT INTO plants (id, session_id, species, rarity, slot, planted_at, updated_at, device_id)
         VALUES ('x', 'only', 'daisy', 'common', 9, 0, 0, 'd')",
        [],
    );
    assert!(again.is_err(), "a second plant for one session is refused");
    let species = &stop.planted.unwrap().species;
    let twice = db.conn().execute(
        "INSERT INTO unlocks (id, kind, ref, at, device_id) VALUES ('y', 'species', ?1, 0, 'd')",
        [species],
    );
    assert!(twice.is_err(), "a species is found once");
}

#[test]
fn stop_plants_the_roll_and_reports_it() {
    let mut db = db();
    let s = econ(&mut db);
    let stop = study_as(&mut db, &s, "first", 30, T0);
    assert!(stop.counted);
    let planted = stop.planted.clone().unwrap();
    let (rarity, species) = plants::roll(species_catalog(), "first", 30 * MIN, 0, &Luck::NONE);
    assert_eq!(
        planted,
        Planted {
            id: planted.id.clone(),
            session_id: "first".into(),
            species: species.into(),
            rarity,
            slot: 0,
            planted_at: T0 + 30 * MIN_MS,
            is_new: true,
            luck: 1,
        }
    );
    assert_eq!(
        unlocks_of(&db, "species"),
        [(species.to_string(), T0 + 30 * MIN_MS)]
    );
    let garden = db.get_garden(None, T0 + 31 * MIN_MS).unwrap();
    assert_eq!(
        garden.plants,
        [Plant {
            id: planted.id.clone(),
            session_id: "first".into(),
            species: species.into(),
            rarity,
            slot: 0,
            planted_at: T0 + 30 * MIN_MS,
        }]
    );
    // The roll used the session's longest run: its focused seconds.
    let run: i64 = db
        .conn()
        .query_row(
            "SELECT longest_run_s FROM sessions WHERE id = 'first'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(run, 30 * MIN);
    // The JSON shapes the frontend reads.
    let json = serde_json::to_value(&stop).unwrap();
    assert_eq!(
        json["planted"],
        serde_json::json!({
            "id": planted.id, "sessionId": "first", "species": species, "rarity": rarity.as_str(),
            "slot": 0, "plantedAt": T0 + 30 * MIN_MS, "isNew": true, "luck": 1
        })
    );
    let json = serde_json::to_value(&garden).unwrap();
    assert_eq!(
        json["plants"],
        serde_json::json!([{
            "id": planted.id, "sessionId": "first", "species": species, "rarity": rarity.as_str(),
            "slot": 0, "plantedAt": T0 + 30 * MIN_MS
        }])
    );
    assert_eq!(
        json["unlocks"],
        serde_json::json!([{ "kind": "species", "ref": species, "at": T0 + 30 * MIN_MS }])
    );
    assert_eq!(json["animalsMax"], 3);
}

#[test]
fn under_ten_minutes_plants_nothing() {
    let mut db = db();
    let s = econ(&mut db);
    let stop = study_as(&mut db, &s, "short", 9, T0);
    assert!(!stop.counted);
    assert_eq!(stop.planted, None);
    assert_eq!(
        serde_json::to_value(&stop).unwrap()["planted"],
        serde_json::Value::Null
    );
    // Nor does one the launch closes short.
    open_as(&mut db, &s, "short-open", T0 + HOUR_MS);
    db.tick(9 * MIN, T0 + HOUR_MS + 9 * MIN_MS).unwrap();
    db.close_open_sessions(T0 + 2 * HOUR_MS).unwrap();
    assert!(all_plants(&db).is_empty());
    assert!(db.unlocks().unwrap().is_empty());
    // Ten minutes exactly plants.
    let stop = study_as(&mut db, &s, "ten", 10, T0 + 3 * HOUR_MS);
    assert_eq!(stop.planted.unwrap().slot, 0);
}

#[test]
fn the_launch_close_plants_silently() {
    let mut db = db();
    let s = econ(&mut db);
    open_as(&mut db, &s, "left-open", T0);
    for m in 1..=12 {
        db.tick(MIN, T0 + m * MIN_MS).unwrap();
    }
    // The app quits here; the next launch closes it at its credited time.
    assert_eq!(db.close_open_sessions(T0 + 5 * HOUR_MS).unwrap(), 1);
    let (rarity, species) = plants::roll(species_catalog(), "left-open", 12 * MIN, 0, &Luck::NONE);
    assert_eq!(
        all_plants(&db),
        [(
            "left-open".into(),
            species.into(),
            rarity.as_str().into(),
            0,
            T0 + 12 * MIN_MS,
            false
        )]
    );
    assert_eq!(
        unlocks_of(&db, "species"),
        [(species.to_string(), T0 + 12 * MIN_MS)]
    );
}

#[test]
fn slots_are_never_reused() {
    let mut db = db();
    let s = econ(&mut db);
    for (i, id) in ["a", "b", "c"].iter().enumerate() {
        let stop = study_as(&mut db, &s, id, 10, T0 + i as i64 * HOUR_MS);
        assert_eq!(stop.planted.unwrap().slot, i as i64);
    }
    soft_delete_plant(&db, 1);
    let stop = study_as(&mut db, &s, "d", 10, T0 + 3 * HOUR_MS);
    assert_eq!(
        stop.planted.unwrap().slot,
        3,
        "the deleted plant keeps its slot"
    );
    let garden = db.get_garden(None, T0 + 4 * HOUR_MS).unwrap();
    let slots: Vec<(i64, String)> = garden
        .plants
        .iter()
        .map(|p| (p.slot, p.session_id.clone()))
        .collect();
    assert_eq!(
        slots,
        [(0, "a".into()), (2, "c".into()), (3, "d".into())],
        "live plants in slot order"
    );
    // A session whose plant was deleted is never planted again: the backfill sees its row.
    assert_eq!(db.catch_up(T0 + 5 * HOUR_MS).unwrap(), 0);
}

#[test]
fn a_species_is_new_only_the_first_time() {
    let mut db = db();
    let s = econ(&mut db);
    let daisies = find_ids("daisy", 10 * MIN, 2, |r, sp| {
        r == Rarity::Common && sp == "daisy"
    });
    let clover = find_id("clover", 10 * MIN, |_, sp| sp == "clover");
    let one = study_as(&mut db, &s, &daisies[0], 10, T0).planted.unwrap();
    let two = study_as(&mut db, &s, &clover, 10, T0 + HOUR_MS)
        .planted
        .unwrap();
    let three = study_as(&mut db, &s, &daisies[1], 10, T0 + 2 * HOUR_MS)
        .planted
        .unwrap();
    assert_eq!(
        [
            (one.species.as_str(), one.is_new),
            (two.species.as_str(), two.is_new),
            (three.species.as_str(), three.is_new)
        ],
        [("daisy", true), ("clover", true), ("daisy", false)]
    );
    assert_eq!(
        unlocks_of(&db, "species"),
        [
            ("daisy".into(), T0 + 10 * MIN_MS),
            ("clover".into(), T0 + HOUR_MS + 10 * MIN_MS)
        ]
    );
    // A deleted plant does not make its species new again.
    soft_delete_plant(&db, 0);
    soft_delete_plant(&db, 2);
    let daisy = find_ids("daisy", 10 * MIN, 3, |_, sp| sp == "daisy")[2].clone();
    let four = study_as(&mut db, &s, &daisy, 10, T0 + 3 * HOUR_MS)
        .planted
        .unwrap();
    assert!(!four.is_new);
}

#[test]
fn the_epic_cap_is_two_live_epics_a_local_week() {
    let mut db = db();
    let s = econ(&mut db);
    let epics = find_ids("epic", 90 * MIN, 8, |r, _| r == Rarity::Epic);
    // Friday, Saturday and Sunday of one week, then Monday of the next, by ended_at.
    let fri = T0 + HOUR_MS; // 2027-01-15 09:00
    let sat = fri + 24 * HOUR_MS;
    let sun = sat + 24 * HOUR_MS;
    let mon = sun + 24 * HOUR_MS;
    planted_before_p4(&db, &s, &epics[0], fri, 90 * MIN);
    planted_before_p4(&db, &s, &epics[1], sat, 90 * MIN);
    planted_before_p4(&db, &s, &epics[2], sun, 90 * MIN);
    planted_before_p4(&db, &s, &epics[3], mon, 90 * MIN);
    assert_eq!(db.catch_up(mon + HOUR_MS).unwrap(), 4);
    let rarities: Vec<String> = all_plants(&db).into_iter().map(|p| p.2).collect();
    assert_eq!(rarities, ["epic", "epic", "rare", "epic"]);
    // The third became a rare, its species drawn among the rares with its own u2.
    let third = &all_plants(&db)[2];
    assert_eq!(
        third.1,
        plants::species_of(
            species_catalog(),
            Rarity::Rare,
            plants::draws(&epics[2]).u2,
            &Luck::NONE
        )
    );
    // A Stop in the new week: one epic there so far, so a second stays epic; a third is rare.
    let stop = study_as(&mut db, &s, &epics[4], 90, mon + 2 * HOUR_MS);
    assert_eq!(stop.planted.unwrap().rarity, Rarity::Epic);
    let stop = study_as(&mut db, &s, &epics[5], 90, mon + 5 * HOUR_MS);
    assert_eq!(stop.planted.unwrap().rarity, Rarity::Rare);
    // A deleted epic no longer counts toward its week.
    soft_delete_plant(&db, 3);
    let stop = study_as(&mut db, &s, &epics[6], 90, mon + 8 * HOUR_MS);
    assert_eq!(stop.planted.unwrap().rarity, Rarity::Epic);
}

#[test]
fn the_epic_week_turns_at_local_monday() {
    // Ten hours ahead of UTC. 2027-01-17 is a Sunday.
    let sunday_13_30_utc = T0 + 2 * 24 * HOUR_MS + 5 * HOUR_MS + 30 * MIN_MS;
    let sunday_14_30_utc = sunday_13_30_utc + HOUR_MS;
    let earlier = T0 + HOUR_MS; // Friday, either zone.
    let epics = find_ids("week", 90 * MIN, 4, |r, _| r == Rarity::Epic);
    let run = |offset_min: i64| {
        let mut db = Db::open_in_memory(T0).unwrap();
        db.set_date_of(move |ms| streak::fixed_zone(ms, offset_min));
        let s = econ(&mut db);
        planted_before_p4(&db, &s, &epics[0], earlier, 90 * MIN);
        planted_before_p4(&db, &s, &epics[1], earlier + HOUR_MS, 90 * MIN);
        // Sunday 23:30 local: the week's third epic.
        planted_before_p4(&db, &s, &epics[2], sunday_13_30_utc, 90 * MIN);
        // Monday 00:30 local: a new week.
        planted_before_p4(&db, &s, &epics[3], sunday_14_30_utc, 90 * MIN);
        db.catch_up(sunday_14_30_utc + HOUR_MS).unwrap();
        all_plants(&db).into_iter().map(|p| p.2).collect::<Vec<_>>()
    };
    assert_eq!(run(600), ["epic", "epic", "rare", "epic"]);
    // In UTC both fall on the Sunday: the fourth is a rare too.
    assert_eq!(run(0), ["epic", "epic", "rare", "rare"]);
}

/// Thirty streak days, ending the day before T0, each of `hours` counted hours.
fn thirty_streak_days(db: &Db, hours: i64) {
    for back in 1..=30 {
        day_row_of(db, date(T0 - back * 24 * HOUR_MS), hours * HOUR_S, HOUR_S);
    }
}

#[test]
fn legendaries_are_owed_in_order_and_planted_once() {
    let mut db = db();
    let s = econ(&mut db);
    // 30 streak days of 4 hours: a best streak of 30 and 120 hours. Two owed at once.
    thirty_streak_days(&db, 4);
    assert_eq!(db.get_garden(None, T0).unwrap().streak.best, 30);
    let one = study_as(&mut db, &s, "one", 10, T0).planted.unwrap();
    assert_eq!(
        (one.species.as_str(), one.rarity, one.is_new),
        ("phoenix-lily", Rarity::Legendary, true)
    );
    let two = study_as(&mut db, &s, "two", 10, T0 + HOUR_MS)
        .planted
        .unwrap();
    assert_eq!(
        (two.species.as_str(), two.rarity),
        ("glasswing-sapling", Rarity::Legendary)
    );
    // Nothing more owed: the roll again.
    let three = study_as(&mut db, &s, "three", 10, T0 + 2 * HOUR_MS)
        .planted
        .unwrap();
    let (rarity, species) = plants::roll(species_catalog(), "three", 10 * MIN, 0, &Luck::NONE);
    assert_eq!((three.species.as_str(), three.rarity), (species, rarity));
    // A deleted legendary is still planted: it is not owed again.
    soft_delete_plant(&db, 0);
    let four = study_as(&mut db, &s, "four", 10, T0 + 3 * HOUR_MS)
        .planted
        .unwrap();
    assert_ne!(four.rarity, Rarity::Legendary);
    assert_eq!(
        unlocks_of(&db, "species")[..2],
        [
            ("phoenix-lily".into(), T0 + 10 * MIN_MS),
            ("glasswing-sapling".into(), T0 + HOUR_MS + 10 * MIN_MS)
        ]
    );
}

#[test]
fn the_session_that_reaches_a_mark_plants_its_legendary() {
    let mut db = db();
    let s = econ(&mut db);
    // A past day one second and 10 minutes short of 100 hours: a 10 minute session leaves the
    // total a second short, and the next one passes the mark.
    day_row_of(
        &db,
        date(T0 - 40 * 24 * HOUR_MS),
        100 * HOUR_S - 10 * MIN - 1,
        0,
    );
    let short = study_as(&mut db, &s, "short-of-it", 10, T0)
        .planted
        .unwrap();
    assert_ne!(short.rarity, Rarity::Legendary, "one second short");
    let reach = study_as(&mut db, &s, "reach", 10, T0 + HOUR_MS)
        .planted
        .unwrap();
    assert_eq!(reach.species, "glasswing-sapling");

    // Exactly the mark: 250 hours to the second, reached by the Stop's own last credit.
    let mut db = self::db();
    let s = econ(&mut db);
    day_row_of(
        &db,
        date(T0 - 40 * 24 * HOUR_MS),
        250 * HOUR_S - 10 * MIN,
        0,
    );
    let stop = study_as(&mut db, &s, "exact", 10, T0).planted.unwrap();
    // Both hours milestones are reached; glasswing comes first, comet vine next.
    assert_eq!(stop.species, "glasswing-sapling");
    let next = study_as(&mut db, &s, "next", 10, T0 + HOUR_MS)
        .planted
        .unwrap();
    assert_eq!(next.species, "comet-vine");
    let after = study_as(&mut db, &s, "after", 10, T0 + 2 * HOUR_MS)
        .planted
        .unwrap();
    assert_ne!(after.rarity, Rarity::Legendary);
}

#[test]
fn the_launch_close_plants_an_owed_legendary() {
    let mut db = db();
    let s = econ(&mut db);
    thirty_streak_days(&db, 1);
    open_as(&mut db, &s, "crashed", T0);
    db.tick(12 * MIN, T0 + 12 * MIN_MS).unwrap();
    db.close_open_sessions(T0 + HOUR_MS).unwrap();
    assert_eq!(all_plants(&db)[0].1, "phoenix-lily");
}

/// A garden saved by P3 (migrations 001 to 003), in memory, with a device id.
fn p3_garden() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    for sql in &MIGRATIONS[..3] {
        conn.execute_batch(sql).unwrap();
    }
    conn.pragma_update(None, "user_version", 3).unwrap();
    conn.execute_batch(
        "INSERT INTO settings VALUES ('device_id', 'dev-1', 0);
         INSERT INTO subjects (id, name, color, sort, updated_at, device_id)
           VALUES ('s', 'Econ', '#A63A2B', 0, 0, 'old');",
    )
    .unwrap();
    conn
}

#[test]
fn the_backfill_plants_old_sessions_in_order_once() {
    let conn = p3_garden();
    // Sessions planted before P4, out of order, two ending together (ties go by id); one from
    // before P3 with no longest run; a discarded one; one left open past 10 minutes.
    conn.execute_batch(&format!(
        "INSERT INTO sessions (id, subject_id, source, started_at, ended_at, focused_s, longest_run_s,
           points, status, updated_at, device_id) VALUES
           ('late', 's', 'manual', {a}, {b}, 5400, 5400, 90, 'planted', 0, 'old'),
           ('tie-b', 's', 'manual', {c}, {d}, 1500, 1500, 25, 'planted', 0, 'old'),
           ('tie-a', 's', 'manual', {c}, {d}, 1500, 1500, 25, 'planted', 0, 'old'),
           ('early', 's', 'manual', {e}, {f}, 3600, 0, 60, 'planted', 0, 'old'),
           ('gone', 's', 'manual', {e}, {f}, 300, 300, 0, 'discarded', 0, 'old');
         INSERT INTO sessions (id, subject_id, source, started_at, focused_s, points, status,
           updated_at, device_id) VALUES ('open', 's', 'manual', {g}, 720, 12, 'open', 0, 'old');
         INSERT INTO daily (date, focused_s, goal_s, streak_day, freeze_used, updated_at)
           VALUES ('2027-01-10', {h}, 7200, 1, 0, 0);",
        a = T0 - 10 * HOUR_MS,
        b = T0 - 10 * HOUR_MS + 5400 * 1000,
        c = T0 - 20 * HOUR_MS,
        d = T0 - 20 * HOUR_MS + 1500 * 1000,
        e = T0 - 30 * HOUR_MS,
        f = T0 - 30 * HOUR_MS + 3600 * 1000,
        g = T0 - 2 * HOUR_MS,
        // Six hours, and over 100 is not needed: the backfill owes no legendaries anyway.
        h = 6 * HOUR_S,
    ))
    .unwrap();
    let mut db = Db::init(conn, T0).unwrap();
    db.set_date_of(|ms| streak::fixed_zone(ms, 0));
    // The launch: the backfill first, then the open session closes and plants after them.
    assert_eq!(db.close_open_sessions(T0).unwrap(), 1);
    let cat = species_catalog();
    let expect = |id: &str, run: i64| {
        let (r, s) = plants::roll(cat, id, run, 0, &Luck::NONE);
        (id.to_string(), s.to_string(), r.as_str().to_string())
    };
    let got: Vec<(String, String, String)> = all_plants(&db)
        .into_iter()
        .map(|p| (p.0, p.1, p.2))
        .collect();
    assert_eq!(
        got,
        [
            // The session from before P3 rolls with the run it has stored: 0.
            expect("early", 0),
            expect("tie-a", 1500),
            expect("tie-b", 1500),
            expect("late", 5400),
            expect("open", 720),
        ]
    );
    let planted_at: Vec<(i64, i64)> = all_plants(&db).iter().map(|p| (p.3, p.4)).collect();
    assert_eq!(
        planted_at,
        [
            (0, T0 - 30 * HOUR_MS + 3600 * 1000),
            (1, T0 - 20 * HOUR_MS + 1500 * 1000),
            (2, T0 - 20 * HOUR_MS + 1500 * 1000),
            (3, T0 - 10 * HOUR_MS + 5400 * 1000),
            (4, T0 - 2 * HOUR_MS + 720 * 1000),
        ]
    );
    // Each species found at its first plant's planted_at; the animals the six hours pass, at
    // the launch.
    let mut first: Vec<(String, i64)> = Vec::new();
    for p in all_plants(&db) {
        if !first.iter().any(|(s, _)| *s == p.1) {
            first.push((p.1, p.4));
        }
    }
    first.sort_by(|a, b| a.1.cmp(&b.1).then(a.0.cmp(&b.0)));
    assert_eq!(unlocks_of(&db, "species"), first);
    assert_eq!(
        unlocks_of(&db, "animal"),
        [("butterfly".into(), T0), ("snail".into(), T0)]
    );
    // Again, and through get_garden: nothing changes.
    let before = (all_plants(&db), db.unlocks().unwrap());
    assert_eq!(db.catch_up(T0 + HOUR_MS).unwrap(), 0);
    db.get_garden(None, T0 + 2 * HOUR_MS).unwrap();
    assert_eq!((all_plants(&db), db.unlocks().unwrap()), before);
}

#[test]
fn the_backfill_owes_no_legendaries_but_the_next_session_does() {
    let conn = p3_garden();
    conn.execute_batch(&format!(
        "INSERT INTO sessions (id, subject_id, source, started_at, ended_at, focused_s, longest_run_s,
           points, status, updated_at, device_id)
           VALUES ('old', 's', 'manual', {a}, {b}, 600, 600, 10, 'planted', 0, 'old');
         INSERT INTO daily (date, focused_s, goal_s, streak_day, freeze_used, updated_at)
           VALUES ('2027-01-01', {h}, 0, 0, 0, 0);",
        a = T0 - 10 * HOUR_MS,
        b = T0 - 10 * HOUR_MS + 600_000,
        h = 120 * HOUR_S,
    ))
    .unwrap();
    let mut db = Db::init(conn, T0).unwrap();
    db.set_date_of(|ms| streak::fixed_zone(ms, 0));
    let garden = db.get_garden(None, T0).unwrap();
    assert_eq!(garden.plants.len(), 1);
    assert_ne!(garden.plants[0].rarity, Rarity::Legendary);
    // 120 hours: every animal to 100 hours, at the opening.
    assert_eq!(unlocks_of(&db, "animal").len(), 7);
    assert!(unlocks_of(&db, "animal").iter().all(|(_, at)| *at == T0));
    let stop = study_as(&mut db, "s", "next", 10, T0 + HOUR_MS);
    assert_eq!(stop.planted.unwrap().species, "glasswing-sapling");
}

#[test]
fn an_animal_unlocks_at_its_mark_from_a_tick_once() {
    let mut db = db();
    let s = econ(&mut db);
    // 50 counted minutes on a past day: the session's tenth minute reaches the hour.
    day_row_of(&db, date(T0 - 48 * HOUR_MS), 50 * MIN, 0);
    open_as(&mut db, &s, "snail", T0);
    for m in 1..=9 {
        db.tick(MIN, T0 + m * MIN_MS).unwrap();
    }
    assert!(unlocks_of(&db, "animal").is_empty(), "nothing counted yet");
    db.tick(MIN, T0 + 10 * MIN_MS).unwrap();
    assert_eq!(
        unlocks_of(&db, "animal"),
        [("snail".into(), T0 + 10 * MIN_MS)]
    );
    for m in 11..=20 {
        db.tick(MIN, T0 + m * MIN_MS).unwrap();
    }
    db.stop_session(0, T0 + 20 * MIN_MS).unwrap();
    db.get_garden(None, T0 + HOUR_MS).unwrap();
    assert_eq!(
        unlocks_of(&db, "animal"),
        [("snail".into(), T0 + 10 * MIN_MS)]
    );
}

#[test]
fn an_animal_unlocks_from_the_stop_that_reaches_it() {
    let mut db = db();
    let s = econ(&mut db);
    day_row_of(&db, date(T0 - 48 * HOUR_MS), 5 * HOUR_S - 10 * MIN, 0);
    // The snail was unlocked long ago (an earlier opening).
    db.catch_up(T0 - 24 * HOUR_MS).unwrap();
    assert_eq!(
        unlocks_of(&db, "animal"),
        [("snail".into(), T0 - 24 * HOUR_MS)]
    );
    open_as(&mut db, &s, "butterfly", T0);
    db.tick(9 * MIN, T0 + 9 * MIN_MS).unwrap();
    assert_eq!(unlocks_of(&db, "animal").len(), 1);
    // Stop counts the last minute: the session reaches 10 minutes and the total 5 hours.
    let (stop, _, _) = db.stop_session(MIN, T0 + 10 * MIN_MS).unwrap();
    assert!(stop.planted.is_some());
    assert_eq!(
        unlocks_of(&db, "animal"),
        [
            ("snail".into(), T0 - 24 * HOUR_MS),
            ("butterfly".into(), T0 + 10 * MIN_MS)
        ]
    );
}

#[test]
fn a_decoration_is_earned_at_its_mark_from_a_tick_once() {
    let mut db = db();
    let s = econ(&mut db);
    // One second short of 30 hours once the session's first ten minutes count.
    day_row_of(&db, date(T0 - 48 * HOUR_MS), 30 * HOUR_S - 10 * MIN - 1, 0);
    open_as(&mut db, &s, "bench", T0);
    for m in 1..=10 {
        db.tick(MIN, T0 + m * MIN_MS).unwrap();
    }
    assert_eq!(total_s(db.conn()).unwrap(), 30 * HOUR_S - 1);
    assert!(unlocks_of(&db, "decor").is_empty(), "a second short");
    db.tick(MIN, T0 + 11 * MIN_MS).unwrap();
    let bench = [("bench".to_string(), T0 + 11 * MIN_MS)];
    assert_eq!(unlocks_of(&db, "decor"), bench);
    // Later ticks, the stop, reading the garden and the next launch add nothing.
    for m in 12..=20 {
        db.tick(MIN, T0 + m * MIN_MS).unwrap();
    }
    db.stop_session(0, T0 + 20 * MIN_MS).unwrap();
    db.close_open_sessions(T0 + HOUR_MS).unwrap();
    let garden = db.get_garden(None, T0 + HOUR_MS).unwrap();
    assert_eq!(unlocks_of(&db, "decor"), bench);
    // The window is told of it among the unlocks.
    let json = serde_json::to_value(&garden.unlocks).unwrap();
    let told = serde_json::json!({ "kind": "decor", "ref": "bench", "at": T0 + 11 * MIN_MS });
    assert!(json.as_array().unwrap().contains(&told), "{json}");
    // It is never taken back.
    db.conn().execute("DELETE FROM daily", []).unwrap();
    db.get_garden(None, T0 + 2 * HOUR_MS).unwrap();
    assert_eq!(unlocks_of(&db, "decor"), bench);
}

#[test]
fn a_decoration_is_earned_from_the_stop_that_reaches_it() {
    let mut db = db();
    let s = econ(&mut db);
    day_row_of(&db, date(T0 - 48 * HOUR_MS), 30 * HOUR_S - 10 * MIN, 0);
    open_as(&mut db, &s, "bench", T0);
    db.tick(9 * MIN, T0 + 9 * MIN_MS).unwrap();
    assert!(unlocks_of(&db, "decor").is_empty());
    db.stop_session(MIN, T0 + 10 * MIN_MS).unwrap();
    assert_eq!(
        unlocks_of(&db, "decor"),
        [("bench".into(), T0 + 10 * MIN_MS)]
    );
}

#[test]
fn one_credit_can_pass_several_marks() {
    let mut db = db();
    let s = econ(&mut db);
    day_row_of(&db, date(T0 - 48 * HOUR_MS), 29 * HOUR_S, 0);
    db.catch_up(T0 - HOUR_MS).unwrap();
    assert!(unlocks_of(&db, "decor").is_empty());
    open_as(&mut db, &s, "long", T0);
    // 31 hours at once: past the bench, the cat and the lantern, to the fence's 60 exactly.
    let now = T0 + 31 * HOUR_MS;
    db.tick(31 * HOUR_S, now).unwrap();
    assert_eq!(
        unlocks_of(&db, "decor"),
        ["bench", "fence", "lantern"].map(|id| (id.to_string(), now))
    );
    assert!(unlocks_of(&db, "animal").contains(&("cat".into(), now)));
}

#[test]
fn a_decoration_is_written_with_the_credit_that_reaches_it_or_not_at_all() {
    let mut db = db();
    let s = econ(&mut db);
    day_row_of(&db, date(T0 - 48 * HOUR_MS), 30 * HOUR_S - 10 * MIN, 0);
    open_as(&mut db, &s, "bench", T0);
    db.conn()
        .execute_batch(
            "CREATE TRIGGER refuse BEFORE INSERT ON unlocks WHEN NEW.kind = 'decor'
             BEGIN SELECT RAISE(ABORT, 'refused'); END;",
        )
        .unwrap();
    assert!(db.tick(10 * MIN, T0 + 10 * MIN_MS).is_err());
    assert_eq!(total_s(db.conn()).unwrap(), 30 * HOUR_S - 10 * MIN);
}

/// A garden from before P7b: its animals found long ago, 120 hours, and no decorations.
#[test]
fn a_garden_with_the_hours_gets_its_decorations_when_it_is_opened() {
    let mut db = db();
    day_row_of(&db, date(T0 - 48 * HOUR_MS), 120 * HOUR_S, 0);
    db.catch_up(T0 - 24 * HOUR_MS).unwrap();
    db.conn()
        .execute("DELETE FROM unlocks WHERE kind = 'decor'", [])
        .unwrap();
    let animals = unlocks_of(&db, "animal");
    assert_eq!(animals.len(), 7);
    db.close_open_sessions(T0).unwrap();
    let mut want = [
        "bench",
        "lantern",
        "fence",
        "pond",
        "birdbath",
        "beehive",
        "lantern-2",
        "lantern-3",
    ]
    .map(|id| (id.to_string(), T0));
    want.sort();
    assert_eq!(unlocks_of(&db, "decor"), want);
    assert_eq!(
        unlocks_of(&db, "animal"),
        animals,
        "the animals as they were"
    );
    let before = db.unlocks().unwrap();
    db.close_open_sessions(T0 + HOUR_MS).unwrap();
    db.get_garden(None, T0 + HOUR_MS).unwrap();
    assert_eq!(db.unlocks().unwrap(), before);
}

#[test]
fn the_animal_limit_is_checked() {
    let mut db = db();
    assert_eq!(db.get_garden(None, T0).unwrap().animals_max, 3);
    for bad in ["6", "-1", "", " 3", "3.0", "five", "99999999999999999999"] {
        assert_eq!(
            db.set_setting("animals.max", bad, T0).unwrap_err().0,
            plants::BAD_ANIMALS_MAX,
            "{bad:?}"
        );
    }
    db.set_setting("animals.max", "05", T0).unwrap();
    assert_eq!(db.settings().unwrap()["animals.max"], "5");
    assert_eq!(db.get_garden(None, T0).unwrap().animals_max, 5);
    db.set_setting("animals.max", "0", T0).unwrap();
    assert_eq!(db.get_garden(None, T0).unwrap().animals_max, 0);
    // Only the exact key is checked.
    db.set_setting("animals.maximum", "9", T0).unwrap();
}

#[test]
fn subject_changes_never_touch_plants_or_unlocks() {
    let mut db = db();
    let a = econ(&mut db);
    let b = db.create_subject("Maths", None, None, T0).unwrap().id;
    let c = db.create_subject("Chinese", None, None, T0).unwrap().id;
    day_row_of(&db, date(T0 - 48 * HOUR_MS), 2 * HOUR_S, 0);
    study_as(&mut db, &a, "pa", 10, T0);
    study_as(&mut db, &b, "pb", 10, T0 + HOUR_MS);
    study_as(&mut db, &c, "pc", 10, T0 + 2 * HOUR_MS);
    let before = (all_plants(&db), db.unlocks().unwrap());
    db.merge_subjects(&a, &b, T0 + 3 * HOUR_MS).unwrap();
    db.archive_subject(&b, true, T0 + 3 * HOUR_MS).unwrap();
    db.delete_subject(&c, T0 + 3 * HOUR_MS).unwrap();
    db.get_garden(None, T0 + 4 * HOUR_MS).unwrap();
    assert_eq!((all_plants(&db), db.unlocks().unwrap()), before);
}

/// A small seeded generator for the history below.
struct Lcg(u64);
impl Lcg {
    fn next(&mut self, n: u64) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) % n
    }
}

#[test]
fn random_histories_hold_together() {
    for seed in [1u64, 7, 42] {
        let mut rng = Lcg(seed);
        let mut db = Db::open_in_memory(T0).unwrap();
        // A zone 5 hours behind UTC, so local weeks differ from UTC ones.
        db.set_date_of(|ms| streak::fixed_zone(ms, -300));
        let subjects: Vec<String> = (0..3)
            .map(|i| {
                db.create_subject(&format!("S{i}"), None, None, T0)
                    .unwrap()
                    .id
            })
            .collect();
        let mut now = T0;
        // Long study days in the past, so marks and milestones are crossed along the way.
        for back in 1..=35 {
            day_row_of(
                &db,
                streak::fixed_zone(T0 - back * 24 * HOUR_MS, -300),
                (rng.next(4) as i64 + 1) * HOUR_S,
                HOUR_S,
            );
        }
        for _ in 0..250 {
            let subject = subjects[rng.next(3) as usize].clone();
            db.start_session(&subject, now).unwrap();
            let ticks = rng.next(9) + 1;
            for _ in 0..ticks {
                let secs = rng.next(1800) as i64;
                now += secs * 1000;
                db.tick(secs, now).unwrap();
            }
            match rng.next(10) {
                0 => {
                    db.close_open_sessions(now + 1000).unwrap();
                }
                1 => {
                    let n = all_plants(&db).len() as i64;
                    if n > 0 {
                        soft_delete_plant(&db, rng.next(n as u64) as i64);
                    }
                    db.stop_session(0, now).unwrap();
                }
                _ => {
                    db.stop_session(rng.next(90) as i64, now).unwrap();
                }
            }
            now += rng.next(6 * HOUR_MS as u64) as i64;
            if rng.next(8) == 0 {
                db.get_garden(None, now).unwrap();
            }
        }
        check_history(&db, |ms| streak::fixed_zone(ms, -300));
        let legendaries = all_plants(&db)
            .into_iter()
            .filter(|p| p.2 == "legendary")
            .count();
        assert_eq!(
            legendaries, 3,
            "every milestone was reached and planted once"
        );
    }
    // Session ids are UUIDv7s, random in their low bits, so how many epics these histories roll
    // is chance: asserting that one met the cap failed now and then. The cap's path through
    // the database is pinned by the_epic_cap_is_two_live_epics_a_local_week; here it is only
    // held to its invariant (no week over two live epics) by check_history.
}

/// Every P4 invariant a history must keep. Returns how many plants are epic rolls the cap made
/// rare.
fn check_history(db: &Db, date_of: impl Fn(i64) -> NaiveDate) -> usize {
    let plants = all_plants(db);
    // One plant per planted session, none for others.
    let planted: Vec<String> = db
        .conn()
        .prepare("SELECT id FROM sessions WHERE status = 'planted' ORDER BY id")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    let mut sown: Vec<String> = plants.iter().map(|p| p.0.clone()).collect();
    sown.sort();
    assert_eq!(sown, planted);
    assert!(planted.len() > 50, "the history planted plenty");
    // Slots 0..n-1, each once.
    let slots: Vec<i64> = plants.iter().map(|p| p.3).collect();
    assert_eq!(slots, (0..plants.len() as i64).collect::<Vec<_>>());
    // Species unlocks are the species' first plants, at their planted_at.
    let mut first: Vec<(String, i64)> = Vec::new();
    for p in &plants {
        if !first.iter().any(|(s, _)| *s == p.1) {
            first.push((p.1.clone(), p.4));
        }
    }
    let mut found = unlocks_of(db, "species");
    found.sort();
    first.sort();
    assert_eq!(found, first);
    // Animals: exactly those the total reaches.
    let total = total_s(db.conn()).unwrap();
    let mut want: Vec<&str> = plants::animals_reached(plants::animal_catalog(), total)
        .map(|a| a.id.as_str())
        .collect();
    want.sort();
    let got = unlocks_of(db, "animal");
    let mut got: Vec<&str> = got.iter().map(|(r, _)| r.as_str()).collect();
    got.sort();
    assert_eq!(got, want);
    // Decorations too.
    let mut want: Vec<String> = plants::decor_reached(plants::decor_catalog(), total)
        .map(|d| d.id.clone())
        .collect();
    want.sort();
    let mut got: Vec<String> = unlocks_of(db, "decor").into_iter().map(|u| u.0).collect();
    got.sort();
    assert_eq!(got, want);
    // Never more than two live epics in a local week; each legendary at most once.
    let mut weeks: BTreeMap<chrono::IsoWeek, i64> = BTreeMap::new();
    for p in plants.iter().filter(|p| p.2 == "epic" && !p.5) {
        *weeks.entry(date_of(p.4).iso_week()).or_default() += 1;
    }
    assert!(weeks.values().all(|n| *n <= 2), "{weeks:?}");
    for m in &species_catalog().milestones {
        assert!(plants.iter().filter(|p| p.1 == m.species).count() <= 1);
    }
    // Non-legendary plants are their session's roll, the cap aside, with the luck of the visitor
    // here then (spec 2.15): worked out again from the sessions that had ended and the plants
    // that stood.
    let runs: Vec<(i64, i64, i64, String, bool)> = db
        .conn()
        .prepare(
            "SELECT x.ended_at, r.started_at, r.ended_at, r.ended_by, x.status = 'planted' FROM runs r
             JOIN sessions x ON x.id = r.session_id WHERE x.status IN ('planted', 'discarded')
             ORDER BY r.started_at, r.id",
        )
        .unwrap()
        .query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    let (mut capped, mut lucky) = (0, 0);
    for (i, p) in plants
        .iter()
        .enumerate()
        .filter(|(_, p)| p.2 != "legendary")
    {
        let ended = runs.iter().filter(|r| r.0 <= p.4);
        let walked = visitors::walk(
            visitors::visitor_catalog(),
            ended.map(|r| StretchRun {
                started_at: r.1,
                ended_at: r.2,
                end: End::of(&r.3),
                adds: r.4,
            }),
        );
        let before: Vec<(Rarity, i64)> = plants[..i]
            .iter()
            .map(|b| (Rarity::parse(&b.2).unwrap(), b.4))
            .collect();
        let found: HashSet<String> = plants[..i].iter().map(|b| b.1.clone()).collect();
        let luck = Luck {
            times: visitors::visit_at(&walked.arrivals, &before, p.4).map_or(1, |v| v.luck),
            found: Some(&found),
        };
        lucky += usize::from(luck.times > 1);
        let run: i64 = db
            .conn()
            .query_row(
                "SELECT longest_run_s FROM sessions WHERE id = ?1",
                [&p.0],
                |r| r.get(0),
            )
            .unwrap();
        let (r, s) = plants::roll(species_catalog(), &p.0, run, 0, &luck);
        if r == Rarity::Epic && p.2 == "rare" {
            assert_eq!(p.1, plants::roll(species_catalog(), &p.0, run, 9, &luck).1);
            capped += 1;
        } else {
            assert_eq!((p.2.as_str(), p.1.as_str()), (r.as_str(), s));
        }
    }
    assert!(lucky > 10, "visitors came: {lucky}");
    capped
}
