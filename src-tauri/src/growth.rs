//! Growth rules. So far: the odds of a base plant's rarity, and the lucky visitors that better them (spec 2.3 and 2.14).
//! Pure: no clock, no storage and no randomness of its own. Times are Unix milliseconds in UTC.

use serde::Deserialize;
use std::sync::OnceLock;

const MINUTE_MS: i64 = 60_000;
const HOUR_MS: i64 = 60 * MINUTE_MS;
/// Epic plants a week may hold (spec 2.3). Luck never lifts this.
pub const EPICS_A_WEEK: u32 = 2;

// ---- lucky visitors ----

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Visitor {
    pub id: String,
    pub name: String,
    /// Focused minutes in one stretch that bring it.
    pub after_minutes: i64,
    /// What the rare and epic odds, and the odds of a species not found yet, are multiplied by.
    pub luck: f64,
    /// Plants its luck covers, and the hours it stays at most.
    pub plants: u32,
    pub hours: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    /// The longest pause that keeps a stretch going.
    pub break_minutes: i64,
    /// The same for a pause caused by a blocked app.
    pub slip_minutes: i64,
    /// Weakest first.
    pub visitors: Vec<Visitor>,
}

/// The visitor catalogue, shared with the frontend and built into the app.
pub fn catalog() -> &'static Catalog {
    static CATALOG: OnceLock<Catalog> = OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("../../assets/catalog/visitors.json"))
            .expect("visitors.json is built in and checked by the tests")
    })
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum EndedBy {
    Idle,
    /// Screen locked or system asleep.
    Locked,
    /// A blocked app or site came to the front.
    Blocked,
}

/// An unbroken run of focus, as in the `runs` table. The run under way has `ended_at` set to now.
#[derive(Clone, Copy, Debug)]
pub struct Run {
    pub started_at: i64,
    pub ended_at: i64,
    pub ended_by: EndedBy,
}

/// Focused time in the stretch the last run belongs to. A stretch is a session's runs with only short pauses between them. The pauses themselves never count.
pub fn stretch_ms(runs: &[Run]) -> i64 {
    let mut total = 0;
    let mut before: Option<&Run> = None;
    for run in runs {
        if let Some(b) = before {
            let allowed = match b.ended_by {
                EndedBy::Blocked => catalog().slip_minutes,
                EndedBy::Idle | EndedBy::Locked => catalog().break_minutes,
            };
            if run.started_at - b.ended_at > allowed * MINUTE_MS {
                total = 0;
            }
        }
        total += run.ended_at - run.started_at;
        before = Some(run);
    }
    total
}

/// A visitor in the garden.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Visit {
    pub visitor: &'static Visitor,
    pub arrived_at: i64,
    pub plants_left: u32,
}

impl Visit {
    pub fn active(&self, now: i64) -> bool {
        self.plants_left > 0 && now < self.arrived_at + self.visitor.hours * HOUR_MS
    }

    /// The visit once a plant has used some of its luck.
    pub fn after_plant(self) -> Visit {
        Visit {
            plants_left: self.plants_left.saturating_sub(1),
            ..self
        }
    }
}

/// The luck a plant is rolled with: the visitor's while it stays, otherwise 1.
pub fn luck(here: Option<Visit>, now: i64) -> f64 {
    here.filter(|v| v.active(now))
        .map_or(1.0, |v| v.visitor.luck)
}

/// Who is in the garden after the stretch has grown from `before` to `after` milliseconds.
/// Only passing a mark brings a visitor, so each one comes once a stretch. A stronger visitor is never sent off by a weaker one.
pub fn greet(here: Option<Visit>, before: i64, after: i64, now: i64) -> Option<Visit> {
    let here = here.filter(|v| v.active(now));
    let passed = |v: &&Visitor| (before + 1..=after).contains(&(v.after_minutes * MINUTE_MS));
    match catalog().visitors.iter().rfind(passed) {
        Some(new) if here.is_none_or(|v| v.visitor.luck <= new.luck) => Some(Visit {
            visitor: new,
            arrived_at: now,
            plants_left: new.plants,
        }),
        _ => here,
    }
}

// ---- rolls ----

/// Legendary is missing on purpose: it comes from milestones only, never from a roll.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Rarity {
    Common,
    Uncommon,
    Rare,
    Epic,
}
const RARITIES: [Rarity; 4] = [Rarity::Common, Rarity::Uncommon, Rarity::Rare, Rarity::Epic];

/// Weights of common, uncommon, rare and epic, by the minutes the session's longest unbroken run reached.
const ODDS: [(i64, [f64; 4]); 4] = [
    (90, [36.0, 36.0, 22.0, 6.0]),
    (60, [44.0, 38.0, 18.0, 0.0]),
    (25, [60.0, 34.0, 6.0, 0.0]),
    (0, [78.0, 20.0, 2.0, 0.0]),
];

/// Weights for one roll. Luck multiplies rare and epic. Once the week has its epics, their weight goes to rare.
pub fn weights(longest_run_ms: i64, luck: f64, epics_this_week: u32) -> [f64; 4] {
    let minutes = longest_run_ms / MINUTE_MS;
    let [common, uncommon, rare, epic] = ODDS
        .iter()
        .find(|(from, _)| minutes >= *from)
        .map_or(ODDS[3].1, |(_, w)| *w);
    if epics_this_week >= EPICS_A_WEEK {
        [common, uncommon, (rare + epic) * luck, 0.0]
    } else {
        [common, uncommon, rare * luck, epic * luck]
    }
}

/// The rarity of a session's plant. The session id fixes the draw, so luck can only keep the result or better it.
pub fn roll_rarity(session_id: &str, weights: [f64; 4]) -> Rarity {
    RARITIES[pick(&weights, draw(session_id, "rarity"))]
}

/// A species that could be planted, among those of the rolled rarity.
#[derive(Clone, Debug)]
pub struct Candidate<'a> {
    pub id: &'a str,
    pub weight: f64,
    /// Already in the Collection.
    pub found: bool,
}

/// The species of a session's plant. Luck leans toward the ones not found yet.
pub fn roll_species<'a>(session_id: &str, of: &[Candidate<'a>], luck: f64) -> Option<&'a str> {
    let weights: Vec<f64> = of
        .iter()
        .map(|c| if c.found { c.weight } else { c.weight * luck })
        .collect();
    of.get(pick(&weights, draw(session_id, "species")))
        .map(|c| c.id)
}

/// The place a draw from 0 to 1 lands on when the weights are laid end to end.
fn pick(weights: &[f64], draw: f64) -> usize {
    let mut left = draw * weights.iter().sum::<f64>();
    let mut last = 0;
    for (i, w) in weights.iter().enumerate().filter(|(_, w)| **w > 0.0) {
        last = i;
        if left < *w {
            break;
        }
        left -= w;
    }
    last
}

/// A number from 0 to 1 fixed by the session and what it is for: FNV-1a over the text, then the splitmix64 finaliser so ids that differ in one digit land far apart.
/// Written out because plants must roll the same on every machine and after every update, which the standard hasher does not promise.
fn draw(session_id: &str, purpose: &str) -> f64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in purpose.bytes().chain([0]).chain(session_id.bytes()) {
        h = (h ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3);
    }
    h = (h ^ (h >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    h = (h ^ (h >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    h ^= h >> 31;
    (h >> 11) as f64 / (1u64 << 53) as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000_000;
    const MIN: i64 = MINUTE_MS;

    /// Runs from (minutes of focus, minutes of pause after it, what ended it).
    fn runs(parts: &[(i64, i64, EndedBy)]) -> Vec<Run> {
        let mut at = NOW;
        parts
            .iter()
            .map(|&(focus, pause, ended_by)| {
                let run = Run {
                    started_at: at,
                    ended_at: at + focus * MIN,
                    ended_by,
                };
                at = run.ended_at + pause * MIN;
                run
            })
            .collect()
    }
    fn visit(id: &str) -> Visit {
        let visitor = catalog()
            .visitors
            .iter()
            .find(|v| v.id == id)
            .expect("a known visitor");
        Visit {
            visitor,
            arrived_at: NOW,
            plants_left: visitor.plants,
        }
    }
    fn id(v: Option<Visit>) -> Option<&'static str> {
        v.map(|v| v.visitor.id.as_str())
    }
    fn ids(n: usize) -> impl Iterator<Item = String> {
        (0..n).map(|i| format!("0198c1f2-7a00-7000-8000-{i:012x}"))
    }

    #[test]
    fn the_catalogue_climbs() {
        let all = &catalog().visitors;
        assert_eq!(
            all[0].after_minutes, 120,
            "the first visitor comes at two hours"
        );
        assert!(all
            .windows(2)
            .all(|w| w[0].after_minutes < w[1].after_minutes && w[0].luck < w[1].luck));
        assert!(all
            .iter()
            .all(|v| v.luck > 1.0 && v.plants > 0 && v.hours > 0));
        assert!(catalog().slip_minutes < catalog().break_minutes);
    }

    #[test]
    fn a_short_break_keeps_the_stretch_and_adds_nothing() {
        assert_eq!(stretch_ms(&[]), 0);
        assert_eq!(
            stretch_ms(&runs(&[(70, 10, EndedBy::Idle), (50, 0, EndedBy::Idle)])),
            120 * MIN
        );
        assert_eq!(
            stretch_ms(&runs(&[(70, 10, EndedBy::Locked), (50, 0, EndedBy::Idle)])),
            120 * MIN
        );
    }

    #[test]
    fn a_long_break_or_a_blocked_app_starts_a_new_stretch() {
        assert_eq!(
            stretch_ms(&runs(&[(70, 11, EndedBy::Idle), (50, 0, EndedBy::Idle)])),
            50 * MIN
        );
        assert_eq!(
            stretch_ms(&runs(&[(70, 2, EndedBy::Blocked), (50, 0, EndedBy::Idle)])),
            50 * MIN
        );
        // Going straight back to work costs nothing.
        assert_eq!(
            stretch_ms(&runs(&[(70, 1, EndedBy::Blocked), (50, 0, EndedBy::Idle)])),
            120 * MIN
        );
    }

    #[test]
    fn each_mark_brings_its_visitor_once() {
        assert_eq!(id(greet(None, 0, 120 * MIN - 1, NOW)), None);
        assert_eq!(id(greet(None, 120 * MIN - 1, 120 * MIN, NOW)), Some("hare"));
        assert_eq!(
            id(greet(None, 120 * MIN, 121 * MIN, NOW)),
            None,
            "a used up hare does not come back in the same stretch"
        );
        assert_eq!(
            id(greet(None, 0, 185 * MIN, NOW)),
            Some("fox"),
            "the best of the marks passed"
        );
        assert_eq!(
            id(greet(Some(visit("fox")), 239 * MIN, 240 * MIN, NOW)),
            Some("stag")
        );
        assert_eq!(
            id(greet(Some(visit("stag")), 240 * MIN, 900 * MIN, NOW)),
            Some("stag"),
            "nothing pays for going on"
        );
    }

    #[test]
    fn a_weaker_visitor_never_sends_off_a_stronger_one() {
        let stag = visit("stag").after_plant();
        assert_eq!(
            greet(Some(stag), 119 * MIN, 120 * MIN, NOW + MIN),
            Some(stag)
        );
        let hare = visit("hare").after_plant();
        let again = greet(Some(hare), 119 * MIN, 120 * MIN, NOW + MIN).expect("a hare");
        assert_eq!(
            again.plants_left, again.visitor.plants,
            "the same visitor in a new stretch starts afresh"
        );
    }

    #[test]
    fn a_visit_ends_with_its_plants_or_its_hours() {
        let mut hare = visit("hare");
        assert_eq!(luck(None, NOW), 1.0);
        assert_eq!(luck(Some(hare), NOW + 24 * HOUR_MS - 1), 2.0);
        assert_eq!(luck(Some(hare), NOW + 24 * HOUR_MS), 1.0);
        for _ in 0..hare.visitor.plants {
            assert_eq!(luck(Some(hare), NOW), 2.0);
            hare = hare.after_plant();
        }
        assert_eq!(luck(Some(hare), NOW), 1.0);
        assert_eq!(greet(Some(hare), 121 * MIN, 122 * MIN, NOW), None);
    }

    #[test]
    fn epics_need_ninety_minutes_and_keep_to_two_a_week() {
        assert_eq!(weights(90 * MIN - 1, 4.0, 0)[3], 0.0);
        assert_eq!(weights(90 * MIN, 1.0, 0), [36.0, 36.0, 22.0, 6.0]);
        assert_eq!(weights(90 * MIN, 2.0, 1), [36.0, 36.0, 44.0, 12.0]);
        let capped = weights(90 * MIN, 4.0, EPICS_A_WEEK);
        assert_eq!(capped, [36.0, 36.0, 112.0, 0.0]);
        assert!(ids(5000).all(|s| roll_rarity(&s, capped) != Rarity::Epic));
    }

    #[test]
    fn luck_never_makes_a_roll_worse() {
        for run in [10, 25, 60, 90, 240] {
            for s in ids(2000) {
                let rolls = [1.0, 2.0, 3.0, 4.0].map(|l| roll_rarity(&s, weights(run * MIN, l, 0)));
                assert!(rolls.is_sorted(), "{s} at {run} min: {rolls:?}");
            }
        }
    }

    #[test]
    fn rolls_repeat_and_match_their_weights() {
        let w = weights(120 * MIN, 2.0, 0);
        let mut seen = [0.0; 4];
        for s in ids(20_000) {
            let r = roll_rarity(&s, w);
            assert_eq!(r, roll_rarity(&s, w));
            seen[r as usize] += 1.0;
        }
        for (n, weight) in seen.iter().zip(w) {
            assert!(
                (n / 20_000.0 - weight / 128.0).abs() < 0.015,
                "{seen:?} against {w:?}"
            );
        }
        // Pinned: a change here would reroll plants that are already in a garden.
        assert_eq!(
            draw("0198c1f2-7a00-7000-8000-000000000000", "rarity"),
            0.3602851231781602
        );
    }

    #[test]
    fn luck_leans_toward_species_not_found_yet() {
        let of = [
            Candidate {
                id: "daisy",
                weight: 1.0,
                found: true,
            },
            Candidate {
                id: "clover",
                weight: 1.0,
                found: false,
            },
        ];
        let share = |l: f64| {
            ids(10_000)
                .filter(|s| roll_species(s, &of, l) == Some("clover"))
                .count() as f64
                / 10_000.0
        };
        assert!((share(1.0) - 0.5).abs() < 0.02);
        assert!((share(3.0) - 0.75).abs() < 0.02);
        assert_eq!(roll_species("any", &[], 2.0), None);
    }
}
