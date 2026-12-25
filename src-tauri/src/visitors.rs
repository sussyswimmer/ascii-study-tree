//! Lucky visitors (CLAUDE.md 2.15): a long stretch of study brings one to the garden, and while
//! it stays the plants planted roll with luck. Pure: no I/O, no clock. `db.rs` reads the runs and
//! the plants and calls this; `plants.rs` rolls with the luck.
//!
//! The twin of `src/state/visitor-rules.ts`: both read `assets/catalog/visitors.json`, and both
//! are checked against `scripts/fixtures/visitor-vectors.json`.
//!
//! - A stretch is the focused time of the sessions the user started, run after run, across a
//!   Stop and a new Start. A pause keeps it while it is no longer than `breakMinutes`, or
//!   `slipMinutes` when the run before it ended on a blocked app; a pause adds nothing.
//! - A visitor comes at the moment the stretch reaches its `afterMinutes`. A session counts
//!   toward one from its 10th focused minute, as it does for points, so one that has come is
//!   never taken back.
//! - It stays for `hours`, or until `plants` plants have been planted since it came. A legendary
//!   is never rolled, so it uses up none.
//! - The luck is that of the strongest visitor here; between two alike, the one that came last.
//! - Nothing is stored: a visit is worked out from the runs and the plants.

use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

use crate::engine::ended_by;
use crate::plants::Rarity;

/// The visitor catalogue as committed.
pub const VISITORS_JSON: &str = include_str!("../../assets/catalog/visitors.json");

const MINUTE_MS: i64 = 60_000;
const HOUR_MS: i64 = 3_600_000;

#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Visitor {
    pub id: String,
    pub name: String,
    /// How long a stretch brings it.
    pub after_minutes: i64,
    /// What the chances of rare plants, epic plants and species not found yet are multiplied by
    /// while it is here: a whole number above 1.
    pub luck: u32,
    /// How many plants it brings luck to.
    pub plants: i64,
    /// How long it stays at most.
    pub hours: i64,
}

#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VisitorCatalog {
    pub version: u32,
    pub break_minutes: i64,
    pub slip_minutes: i64,
    /// The strongest last.
    pub visitors: Vec<Visitor>,
}

/// The committed visitor catalogue. `the_catalogue_is_valid` checks it parses and holds together.
pub fn visitor_catalog() -> &'static VisitorCatalog {
    static CATALOG: LazyLock<VisitorCatalog> = LazyLock::new(|| {
        serde_json::from_str(VISITORS_JSON)
            .expect("assets/catalog/visitors.json is checked by tests")
    });
    &CATALOG
}

/// What is wrong with a visitor catalogue, if anything: the rules this file relies on.
pub fn check_visitors(c: &VisitorCatalog) -> Result<(), String> {
    if c.slip_minutes <= 0 || c.break_minutes < c.slip_minutes {
        return Err("breakMinutes must be slipMinutes or more, and both above 0".into());
    }
    let mut ids = std::collections::HashSet::new();
    let (mut minutes, mut luck) = (0, 1);
    for v in &c.visitors {
        if v.id.is_empty() || !ids.insert(v.id.as_str()) {
            return Err(format!("visitor id {:?} empty or repeated", v.id));
        }
        if v.plants <= 0 || v.hours <= 0 {
            return Err(format!("{} brings nothing", v.id));
        }
        if v.after_minutes <= minutes || v.luck <= luck {
            return Err(format!(
                "{} must need longer and bring more than the one before",
                v.id
            ));
        }
        (minutes, luck) = (v.after_minutes, v.luck);
    }
    Ok(())
}

/// How a run stands, as the stretch reads it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    /// It goes on: no pause has begun.
    Going,
    /// A blocked app came to the front.
    Slip,
    /// Any other end.
    Break,
}

impl End {
    /// A closed run's end, from its `ended_by`.
    pub fn of(by: &str) -> End {
        if by == ended_by::DISTRACT {
            End::Slip
        } else {
            End::Break
        }
    }
}

/// A run as the stretch reads it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StretchRun {
    pub started_at: i64,
    pub ended_at: i64,
    pub end: End,
    /// Whether its focus adds to the stretch. One of a session that was discarded (under 10
    /// minutes) adds nothing, and is no pause either.
    pub adds: bool,
}

/// A visitor's coming.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Arrival<'c> {
    pub visitor: &'c Visitor,
    pub at: i64,
}

/// The runs walked to the end: who came on the way, the last stretch's focused ms, and the last
/// run's end.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Walked<'c> {
    pub arrivals: Vec<Arrival<'c>>,
    pub focus_ms: i64,
    pub last: Option<(i64, End)>,
}

/// The longest pause that keeps a stretch after a run that ended so.
fn pause_ms(c: &VisitorCatalog, end: End) -> i64 {
    let minutes = match end {
        End::Slip => c.slip_minutes,
        End::Going | End::Break => c.break_minutes,
    };
    minutes * MINUTE_MS
}

/// Walks runs in time order (by start, then id). A run of no length only marks a sleep, so it is
/// passed over.
pub fn walk<'c>(c: &'c VisitorCatalog, runs: impl IntoIterator<Item = StretchRun>) -> Walked<'c> {
    let mut out = Walked {
        arrivals: Vec::new(),
        focus_ms: 0,
        last: None,
    };
    for run in runs {
        let len = run.ended_at - run.started_at;
        if len <= 0 {
            continue;
        }
        if let Some((at, end)) = out.last
            && run.started_at - at > pause_ms(c, end)
        {
            out.focus_ms = 0;
        }
        out.last = Some((run.ended_at, run.end));
        if !run.adds {
            continue;
        }
        for visitor in &c.visitors {
            let need = visitor.after_minutes * MINUTE_MS;
            if out.focus_ms < need && out.focus_ms + len >= need {
                out.arrivals.push(Arrival {
                    visitor,
                    at: run.started_at + (need - out.focus_ms),
                });
            }
        }
        out.focus_ms += len;
    }
    out
}

/// The focused ms of the stretch still going at `at`: 0 once the pause since its last run is too
/// long.
pub fn stretch_ms(c: &VisitorCatalog, walked: &Walked<'_>, at: i64) -> i64 {
    match walked.last {
        Some((_, End::Going)) => walked.focus_ms,
        Some((ended_at, end)) if at - ended_at <= pause_ms(c, end) => walked.focus_ms,
        _ => 0,
    }
}

/// A visitor that is here (`Garden.visit`).
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Visit {
    /// Its id in `assets/catalog/visitors.json`.
    pub visitor: String,
    pub arrived_at: i64,
    /// When it goes if its plants are not planted first.
    pub leaves_at: i64,
    /// How many more plants it brings luck to: 1 or more.
    pub plants_left: i64,
    /// What it multiplies the chances by.
    pub luck: u32,
}

/// The visitor here at `at`, or None. `plants` are all the garden's plants, as rarity and
/// `planted_at`, deleted ones too.
pub fn visit_at(arrivals: &[Arrival<'_>], plants: &[(Rarity, i64)], at: i64) -> Option<Visit> {
    arrivals
        .iter()
        .filter_map(|a| {
            let leaves_at = a.at + a.visitor.hours * HOUR_MS;
            let used = plants
                .iter()
                .filter(|(rarity, planted)| *rarity != Rarity::Legendary && *planted >= a.at)
                .count() as i64;
            let here = (a.at..leaves_at).contains(&at) && used < a.visitor.plants;
            here.then(|| Visit {
                visitor: a.visitor.id.clone(),
                arrived_at: a.at,
                leaves_at,
                plants_left: a.visitor.plants - used,
                luck: a.visitor.luck,
            })
        })
        .max_by_key(|v| (v.luck, v.arrived_at))
}

/// How far back a session can have ended and still matter to a visit: the longest stay, and a
/// day before it for the stretch that led to it.
pub fn look_back_ms(c: &VisitorCatalog) -> i64 {
    (c.visitors.iter().map(|v| v.hours).max().unwrap_or(0) + 24) * HOUR_MS
}

/// The note that a visitor has come, in the garden's own words (`arrivalNote` in
/// src/ui/shell-rules.ts), for a notification.
pub fn arrival_text(c: &VisitorCatalog, visit: &Visit) -> Option<String> {
    let v = c.visitors.iter().find(|v| v.id == visit.visitor)?;
    Some(format!(
        "A {} has come. Luck x{} for {} plants.",
        v.name.to_lowercase(),
        v.luck,
        v.plants
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// The vectors shared with the TS half (`scripts/check-visitors.ts`). Times are minutes.
    const SHARED: &str = include_str!("../../scripts/fixtures/visitor-vectors.json");

    fn shared() -> Value {
        serde_json::from_str(SHARED).unwrap()
    }

    fn ms(v: &Value) -> i64 {
        v.as_i64().expect("whole minutes") * MINUTE_MS
    }

    fn runs(v: &Value) -> Vec<StretchRun> {
        v.as_array()
            .unwrap()
            .iter()
            .map(|r| StretchRun {
                started_at: ms(&r[0]),
                ended_at: ms(&r[1]),
                end: r[2].as_str().map_or(End::Going, End::of),
                adds: true,
            })
            .collect()
    }

    #[test]
    fn a_discarded_session_adds_nothing_and_is_no_pause() {
        let c = visitor_catalog();
        let run = |a: i64, b: i64, adds| StretchRun {
            started_at: a * MINUTE_MS,
            ended_at: b * MINUTE_MS,
            end: End::Break,
            adds,
        };
        // 115 minutes, 9 of a session stopped too soon, then 5: the hare comes with the last.
        let walked = walk(
            c,
            [run(0, 115, true), run(117, 126, false), run(127, 132, true)],
        );
        assert_eq!(walked.focus_ms, 120 * MINUTE_MS);
        assert_eq!(walked.arrivals.len(), 1);
        assert_eq!(walked.arrivals[0].at, 132 * MINUTE_MS);
        // It cannot itself bring one, and a long pause before it still ends the stretch.
        let walked = walk(c, [run(0, 115, true), run(117, 126, false)]);
        assert_eq!(
            (walked.focus_ms, walked.arrivals.len()),
            (115 * MINUTE_MS, 0)
        );
        let walked = walk(
            c,
            [run(0, 115, true), run(126, 135, false), run(136, 140, true)],
        );
        assert_eq!(walked.focus_ms, 4 * MINUTE_MS);
    }

    #[test]
    fn the_catalogue_is_valid() {
        let c = visitor_catalog();
        check_visitors(c).unwrap();
        let v: Vec<_> = c
            .visitors
            .iter()
            .map(|v| (v.id.as_str(), v.after_minutes, v.luck, v.plants, v.hours))
            .collect();
        assert_eq!(
            v,
            [
                ("gold-hare", 120, 2, 3, 24),
                ("silver-fox", 180, 3, 3, 24),
                ("white-stag", 240, 4, 3, 24)
            ]
        );
        assert_eq!((c.break_minutes, c.slip_minutes), (10, 1));
        assert_eq!(look_back_ms(c), 48 * HOUR_MS);
        // No visitor is taken for an animal, which the garden keeps by id too.
        for a in &crate::plants::animal_catalog().animals {
            assert!(c.visitors.iter().all(|v| v.id != a.id), "{}", a.id);
        }
        let broken = |change: fn(&mut VisitorCatalog)| {
            let mut c = visitor_catalog().clone();
            change(&mut c);
            check_visitors(&c).unwrap_err()
        };
        assert!(broken(|c| c.visitors[1].id = "gold-hare".into()).contains("repeated"));
        assert!(broken(|c| c.visitors[1].luck = 2).contains("silver-fox must"));
        assert!(broken(|c| c.visitors[2].after_minutes = 180).contains("white-stag must"));
        assert!(broken(|c| c.visitors[0].luck = 1).contains("gold-hare must"));
        assert!(broken(|c| c.visitors[0].plants = 0).contains("nothing"));
        assert!(broken(|c| c.slip_minutes = 11).contains("breakMinutes"));
    }

    #[test]
    fn stretches_match_the_shared_vectors() {
        let c = visitor_catalog();
        let v = shared();
        let walks = v["walks"].as_array().unwrap();
        assert!(walks.len() > 10);
        for w in walks {
            let walked = walk(c, runs(&w["runs"]));
            let got: Vec<Value> = walked
                .arrivals
                .iter()
                .map(|a| serde_json::json!([a.visitor.id, a.at / MINUTE_MS]))
                .collect();
            assert_eq!(Value::from(got), w["arrivals"], "{}", w["name"]);
            for s in w["stretch"].as_array().unwrap() {
                assert_eq!(
                    stretch_ms(c, &walked, ms(&s[0])),
                    ms(&s[1]),
                    "{}",
                    w["name"]
                );
            }
        }
    }

    #[test]
    fn visits_match_the_shared_vectors() {
        let v = shared();
        let visits = v["visits"].as_array().unwrap();
        assert!(visits.len() > 10);
        for x in visits {
            let plants: Vec<(Rarity, i64)> = x["plants"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| (Rarity::parse(p[0].as_str().unwrap()).unwrap(), ms(&p[1])))
                .collect();
            let walked = walk(visitor_catalog(), runs(&x["runs"]));
            let got = visit_at(&walked.arrivals, &plants, ms(&x["at"])).map(|v| {
                serde_json::json!([
                    v.visitor,
                    v.arrived_at / MINUTE_MS,
                    v.leaves_at / MINUTE_MS,
                    v.plants_left,
                    v.luck
                ])
            });
            assert_eq!(got.unwrap_or(Value::Null), x["visit"], "{}", x["name"]);
        }
    }

    #[test]
    fn a_visitor_is_told_of_in_plain_words() {
        let c = visitor_catalog();
        let visit = |id: &str| Visit {
            visitor: id.into(),
            arrived_at: 0,
            leaves_at: 1,
            plants_left: 3,
            luck: 2,
        };
        assert_eq!(
            arrival_text(c, &visit("gold-hare")).as_deref(),
            Some("A gold hare has come. Luck x2 for 3 plants.")
        );
        assert_eq!(arrival_text(c, &visit("dodo")), None);
    }
}
