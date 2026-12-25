//! Base plants, animal unlocks and decorations (CLAUDE.md 2.3 "How P4 plants", 2.4 "How P4 unlocks
//! animals", 2.5 "How P7b builds decorations").
//! Pure: no I/O, no clock. `db.rs` reads the garden, calls these, and writes the rows.
//!
//! The tables are the committed catalogues, `assets/catalog/species.json`, `animals.json` and
//! `decorations.json`, read at compile time; the frontend imports the same files (`src/state/plant-rules.ts`), so
//! neither half hard-codes them. `catalogues_are_valid` checks them.
//!
//! The roll `[DEFAULT, 2026-12-21]`, in exact integer arithmetic so both halves agree to the bit:
//! - `h` = FNV-1a 32 over the session id's UTF-8 bytes; `u1 = hash32(h, 1)`, `u2 = hash32(h, 2)`,
//!   with `hash32` exactly as `src/world/world.ts` has it.
//! - The odds row is the last whose `minRunS` is at most the session's longest unbroken run.
//! - The rarity is the first of common, uncommon, rare, epic whose cumulative percent `c` has
//!   `u1 * 100 < c * 2^32`.
//! - An epic with `epicPerWeek` (2) live epics already planted in its local week (Monday to
//!   Sunday, by the local date of `planted_at`) becomes a rare.
//! - The species is the first of that rarity's, in catalogue order, whose cumulative weight `c`
//!   has `u2 * W < c * 2^32`, `W` being the rarity's total weight.
//! - Luck `L` (`visitors.rs`; 1 with no visitor here) multiplies the rare and epic percents, and
//!   the weight of a species never planted. The cuts are then shares of the new totals. `L` = 1
//!   gives the plain roll to the bit, and more luck never gives a lower rarity.
//! - A legendary owed takes the place of the roll: the first milestone, in catalogue order,
//!   that is reached (streak: the best streak >= at; hours: total counted seconds >= at * 3600)
//!   and whose species has never been planted (any plant of it, deleted or not).
//!
//! Animals and decorations unlock once the total counted seconds reach `hours * 3600`.

use std::collections::HashSet;
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

/// The species catalogue as committed.
pub const SPECIES_JSON: &str = include_str!("../../assets/catalog/species.json");
/// The animal catalogue as committed.
pub const ANIMALS_JSON: &str = include_str!("../../assets/catalog/animals.json");
/// The decoration catalogue as committed.
pub const DECORATIONS_JSON: &str = include_str!("../../assets/catalog/decorations.json");

/// The settings key of the on-screen animal cap.
pub const ANIMALS_MAX_KEY: &str = "animals.max";
/// The error for an `animals.max` value that is not a whole number from 0 to 5.
pub const BAD_ANIMALS_MAX: &str = "The animal limit is 0 to 5.";

/// Seconds in an hour, for the hours milestones and the animals' and decorations' marks.
pub const HOUR_S: i64 = 3600;

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Rarity {
    Common,
    Uncommon,
    Rare,
    Epic,
    Legendary,
}

impl Rarity {
    /// The name the `plants.rarity` column and the IPC use.
    pub fn as_str(self) -> &'static str {
        match self {
            Rarity::Common => "common",
            Rarity::Uncommon => "uncommon",
            Rarity::Rare => "rare",
            Rarity::Epic => "epic",
            Rarity::Legendary => "legendary",
        }
    }

    pub fn parse(s: &str) -> Option<Rarity> {
        [
            Rarity::Common,
            Rarity::Uncommon,
            Rarity::Rare,
            Rarity::Epic,
            Rarity::Legendary,
        ]
        .into_iter()
        .find(|r| r.as_str() == s)
    }
}

#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Species {
    pub id: String,
    pub name: String,
    pub rarity: Rarity,
    /// Its weight among its rarity's species, above 0.
    pub weight: u32,
}

#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OddsRow {
    /// The row holds from this longest run, in seconds.
    pub min_run_s: i64,
    /// Percent for each rarity of `odds_order`, adding to 100.
    pub percent: Vec<u32>,
}

#[derive(Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MilestoneKind {
    /// The best streak, in days.
    Streak,
    /// Total counted hours.
    Hours,
}

#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Milestone {
    pub kind: MilestoneKind,
    pub at: i64,
    pub species: String,
}

#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SpeciesCatalog {
    pub version: u32,
    pub species: Vec<Species>,
    pub odds: Vec<OddsRow>,
    pub odds_order: Vec<Rarity>,
    pub epic_per_week: i64,
    /// In the order they are owed.
    pub milestones: Vec<Milestone>,
}

#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Animal {
    pub id: String,
    pub name: String,
    /// Total counted hours that unlock it.
    pub hours: i64,
    #[serde(default)]
    pub night: bool,
    #[serde(default)]
    pub perches: bool,
}

#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AnimalCatalog {
    pub version: u32,
    pub max_default: i64,
    pub max_limit: i64,
    pub animals: Vec<Animal>,
}

/// A decoration (spec 2.5). Several may share a name (the lanterns).
#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Decor {
    pub id: String,
    pub name: String,
    /// Total counted hours that earn it.
    pub hours: i64,
}

#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DecorCatalog {
    pub version: u32,
    /// In the order they are earned.
    pub decorations: Vec<Decor>,
}

/// The committed species catalogue. `catalogues_are_valid` checks it parses and holds together.
pub fn species_catalog() -> &'static SpeciesCatalog {
    static CATALOG: LazyLock<SpeciesCatalog> = LazyLock::new(|| {
        serde_json::from_str(SPECIES_JSON).expect("assets/catalog/species.json is checked by tests")
    });
    &CATALOG
}

/// The committed animal catalogue.
pub fn animal_catalog() -> &'static AnimalCatalog {
    static CATALOG: LazyLock<AnimalCatalog> = LazyLock::new(|| {
        serde_json::from_str(ANIMALS_JSON).expect("assets/catalog/animals.json is checked by tests")
    });
    &CATALOG
}

/// The committed decoration catalogue.
pub fn decor_catalog() -> &'static DecorCatalog {
    static CATALOG: LazyLock<DecorCatalog> = LazyLock::new(|| {
        serde_json::from_str(DECORATIONS_JSON)
            .expect("assets/catalog/decorations.json is checked by tests")
    });
    &CATALOG
}

/// The order the odds lay rarities out in.
const ROLLED: [Rarity; 4] = [Rarity::Common, Rarity::Uncommon, Rarity::Rare, Rarity::Epic];

/// What is wrong with a species catalogue, if anything: the rules the roll relies on.
pub fn check_species(c: &SpeciesCatalog) -> Result<(), String> {
    if c.species.len() < 24 {
        return Err("fewer than 24 species".into());
    }
    let mut ids = std::collections::HashSet::new();
    for s in &c.species {
        if s.id.is_empty() || !ids.insert(s.id.as_str()) {
            return Err(format!("species id {:?} empty or repeated", s.id));
        }
        if s.weight == 0 {
            return Err(format!("{} has weight 0", s.id));
        }
    }
    for r in ROLLED.iter().chain([&Rarity::Legendary]) {
        if !c.species.iter().any(|s| s.rarity == *r) {
            return Err(format!("no {} species", r.as_str()));
        }
    }
    if c.odds_order != ROLLED {
        return Err("oddsOrder must be common, uncommon, rare, epic".into());
    }
    if c.odds.first().map(|r| r.min_run_s) != Some(0) {
        return Err("the first odds row must start at 0 s".into());
    }
    for w in c.odds.windows(2) {
        if w[1].min_run_s <= w[0].min_run_s {
            return Err("odds rows must rise in minRunS".into());
        }
    }
    for row in &c.odds {
        if row.percent.len() != ROLLED.len() || row.percent.iter().sum::<u32>() != 100 {
            return Err(format!(
                "the row from {} s must hold 4 percents adding to 100",
                row.min_run_s
            ));
        }
    }
    if c.epic_per_week < 0 {
        return Err("epicPerWeek below 0".into());
    }
    for m in &c.milestones {
        if m.at <= 0 {
            return Err(format!("milestone {} at {}", m.species, m.at));
        }
        if !c
            .species
            .iter()
            .any(|s| s.id == m.species && s.rarity == Rarity::Legendary)
        {
            return Err(format!(
                "milestone species {} is not a legendary",
                m.species
            ));
        }
    }
    Ok(())
}

/// What is wrong with an animal catalogue, if anything.
pub fn check_animals(c: &AnimalCatalog) -> Result<(), String> {
    if !(0..=c.max_limit).contains(&c.max_default) {
        return Err("maxDefault must be 0 to maxLimit".into());
    }
    let mut ids = std::collections::HashSet::new();
    for a in &c.animals {
        if a.id.is_empty() || !ids.insert(a.id.as_str()) {
            return Err(format!("animal id {:?} empty or repeated", a.id));
        }
        if a.hours <= 0 {
            return Err(format!("{} unlocks at {} hours", a.id, a.hours));
        }
    }
    Ok(())
}

/// What is wrong with a decoration catalogue, if anything: its own rows, and spec 2.5's promise
/// that every 10 total hours from 10 to 250 bring one thing, an animal or a decoration.
pub fn check_decorations(c: &DecorCatalog, animals: &AnimalCatalog) -> Result<(), String> {
    let mut ids = std::collections::HashSet::new();
    let mut last = 0;
    for d in &c.decorations {
        if d.id.is_empty() || !ids.insert(d.id.as_str()) {
            return Err(format!("decoration id {:?} empty or repeated", d.id));
        }
        if d.hours <= last {
            return Err(format!("{} at {} hours, after {last}", d.id, d.hours));
        }
        last = d.hours;
    }
    for mark in (10..=250).step_by(10) {
        let here = animals.animals.iter().filter(|a| a.hours == mark).count()
            + c.decorations.iter().filter(|d| d.hours == mark).count();
        if here != 1 {
            return Err(format!("{here} things at {mark} hours"));
        }
    }
    Ok(())
}

// ---- the hash ----

/// FNV-1a 32 over the UTF-8 bytes of `text`.
pub fn fnv1a32(text: &str) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for b in text.bytes() {
        h ^= u32::from(b);
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

/// The lowbias32 rounds of `world.ts` `mix`.
fn mix(mut h: u32) -> u32 {
    h ^= h >> 16;
    h = h.wrapping_mul(0x7feb_352d);
    h ^= h >> 15;
    h = h.wrapping_mul(0x846c_a68b);
    h ^= h >> 16;
    h
}

/// `world.ts` `hash32`: an integer hash of two uint32s.
pub fn hash32(a: u32, b: u32) -> u32 {
    mix(mix(a ^ 0x9e37_79b9) ^ b)
}

/// A session's draws: `h` from its id, `u1` for the rarity, `u2` for the species.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Draws {
    pub h: u32,
    pub u1: u32,
    pub u2: u32,
}

pub fn draws(session_id: &str) -> Draws {
    let h = fnv1a32(session_id);
    Draws {
        h,
        u1: hash32(h, 1),
        u2: hash32(h, 2),
    }
}

const TWO_32: u128 = 1 << 32;

// ---- the roll ----

/// The odds row for a longest run: the last whose `minRunS` is at most `longest_run_s`.
pub fn odds_row(c: &SpeciesCatalog, longest_run_s: i64) -> &OddsRow {
    c.odds
        .iter()
        .rev()
        .find(|r| r.min_run_s <= longest_run_s)
        .unwrap_or(&c.odds[0])
}

/// The luck a roll has: what the visitor here multiplies its chances by (`visitors.rs`), and the
/// species planted before.
#[derive(Debug, Clone, Copy)]
pub struct Luck<'a> {
    pub times: u32,
    /// None when `times` is 1 and it makes no difference.
    pub found: Option<&'a HashSet<String>>,
}

impl Luck<'_> {
    /// No visitor is here.
    pub const NONE: Luck<'static> = Luck {
        times: 1,
        found: None,
    };

    /// How many times over a species counts among its rarity's.
    fn of_species(&self, id: &str) -> u32 {
        if self.found.is_some_and(|f| f.contains(id)) {
            1
        } else {
            self.times
        }
    }
}

/// The rarity `u1` lands on: the first whose cumulative weight `c` has `u1 * W < c * 2^32`, a
/// rarity's weight being its percent, `luck` times over for rare and epic, and `W` their total
/// (100 with no luck).
pub fn rarity_of(c: &SpeciesCatalog, u1: u32, row: &OddsRow, luck: u32) -> Rarity {
    let weights = || {
        c.odds_order.iter().enumerate().map(|(i, r)| {
            let times = match r {
                Rarity::Rare | Rarity::Epic => luck,
                _ => 1,
            };
            let percent = row.percent.get(i).copied().unwrap_or(0);
            (*r, u128::from(percent) * u128::from(times))
        })
    };
    let total: u128 = weights().map(|(_, w)| w).sum();
    let mut cum: u128 = 0;
    for (r, w) in weights() {
        cum += w;
        if u128::from(u1) * total < cum * TWO_32 {
            return r;
        }
    }
    // Unreachable while the percents add to 100 (`check_species`).
    c.odds_order.last().copied().unwrap_or(Rarity::Common)
}

/// An epic becomes a rare when `epics_this_week` live epics are already planted in its week
/// and that reaches the cap. Other rarities stay.
pub fn cap_epic(c: &SpeciesCatalog, rarity: Rarity, epics_this_week: i64) -> Rarity {
    if rarity == Rarity::Epic && epics_this_week >= c.epic_per_week {
        Rarity::Rare
    } else {
        rarity
    }
}

/// The species `u2` lands on among a rarity's species in catalogue order: the first whose
/// cumulative weight `c` has `u2 * W < c * 2^32`. Under luck, one never planted weighs that many
/// times as much.
pub fn species_of<'c>(c: &'c SpeciesCatalog, rarity: Rarity, u2: u32, luck: &Luck<'_>) -> &'c str {
    let pool = || c.species.iter().filter(|s| s.rarity == rarity);
    let weigh = |s: &Species| u128::from(s.weight) * u128::from(luck.of_species(&s.id));
    let total: u128 = pool().map(weigh).sum();
    let mut cum: u128 = 0;
    let mut last = "";
    for s in pool() {
        cum += weigh(s);
        if u128::from(u2) * total < cum * TWO_32 {
            return &s.id;
        }
        last = &s.id;
    }
    // Unreachable for a rarity with species (`check_species`).
    last
}

/// A session's roll with the epic cap, no legendaries: its rarity and species.
pub fn roll<'c>(
    c: &'c SpeciesCatalog,
    session_id: &str,
    longest_run_s: i64,
    epics_this_week: i64,
    luck: &Luck<'_>,
) -> (Rarity, &'c str) {
    let d = draws(session_id);
    let rarity = cap_epic(
        c,
        rarity_of(c, d.u1, odds_row(c, longest_run_s), luck.times),
        epics_this_week,
    );
    (rarity, species_of(c, rarity, d.u2, luck))
}

/// The legendaries owed, in milestone order: each milestone reached whose species has never
/// been planted (`planted` says whether a species ever was).
pub fn owed_legendaries(
    c: &SpeciesCatalog,
    best_streak: i64,
    total_s: i64,
    planted: impl Fn(&str) -> bool,
) -> Vec<&str> {
    c.milestones
        .iter()
        .filter(|m| match m.kind {
            MilestoneKind::Streak => best_streak >= m.at,
            MilestoneKind::Hours => total_s >= m.at * HOUR_S,
        })
        .filter(|m| !planted(&m.species))
        .map(|m| m.species.as_str())
        .collect()
}

/// What a planted session plants, before its slot is set.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Choice<'c> {
    pub species: &'c str,
    pub rarity: Rarity,
}

/// The plant for a session: the first legendary owed (`owed`, from `owed_legendaries`; empty for
/// the pre-P4 backfill), else its roll with the epic cap and the luck there is.
pub fn choose<'c>(
    c: &'c SpeciesCatalog,
    session_id: &str,
    longest_run_s: i64,
    epics_this_week: i64,
    owed: &[&'c str],
    luck: &Luck<'_>,
) -> Choice<'c> {
    if let Some(species) = owed.first() {
        return Choice {
            species,
            rarity: Rarity::Legendary,
        };
    }
    let (rarity, species) = roll(c, session_id, longest_run_s, epics_this_week, luck);
    Choice { species, rarity }
}

// ---- animals ----

/// The animals whose mark `total_s` counted seconds reach, in catalogue order.
pub fn animals_reached(c: &AnimalCatalog, total_s: i64) -> impl Iterator<Item = &Animal> {
    c.animals
        .iter()
        .filter(move |a| total_s >= a.hours * HOUR_S)
}

// ---- decorations ----

/// The decorations whose mark `total_s` counted seconds reach, in the order they are earned.
pub fn decor_reached(c: &DecorCatalog, total_s: i64) -> impl Iterator<Item = &Decor> {
    c.decorations
        .iter()
        .filter(move |d| total_s >= d.hours * HOUR_S)
}

/// Where a decoration stands in the order they are earned; one not in the catalogue is last.
pub fn decor_rank(c: &DecorCatalog, id: &str) -> usize {
    let at = c.decorations.iter().position(|d| d.id == id);
    at.unwrap_or(c.decorations.len())
}

/// An `animals.max` value: ASCII digits only (no sign, no space; leading zeros allowed, as a
/// goal's), whose value is 0 to the catalogue's limit (5). Kept as plain digits ("05" is 5).
pub fn parse_animals_max(c: &AnimalCatalog, value: &str) -> Option<i64> {
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let digits = value.trim_start_matches('0');
    if digits.len() > 2 {
        return None;
    }
    let n = if digits.is_empty() {
        0
    } else {
        digits.parse::<i64>().ok()?
    };
    (0..=c.max_limit).contains(&n).then_some(n)
}

/// The animal cap a stored setting gives: the value when it reads, else the default (3).
pub fn animals_max_from(c: &AnimalCatalog, value: Option<&str>) -> i64 {
    value
        .and_then(|v| parse_animals_max(c, v))
        .unwrap_or(c.max_default)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// The vectors shared with the TS half (`scripts/check-store.ts`).
    const SHARED: &str = include_str!("../../scripts/fixtures/p4-vectors.json");
    /// Roll vectors at every cut, made by an independent port and checked against the TS half.
    const ROLLS: &str = include_str!("../tests/fixtures/p4-rolls.json");

    fn u(v: &Value) -> u32 {
        u32::try_from(v.as_u64().expect("a uint32")).expect("a uint32")
    }

    fn cat() -> &'static SpeciesCatalog {
        species_catalog()
    }

    // The plain roll, with no visitor here: what every test but the lucky ones checks.
    fn roll<'c>(c: &'c SpeciesCatalog, id: &str, run_s: i64, epics: i64) -> (Rarity, &'c str) {
        super::roll(c, id, run_s, epics, &Luck::NONE)
    }
    fn rarity_of(c: &SpeciesCatalog, u1: u32, row: &OddsRow) -> Rarity {
        super::rarity_of(c, u1, row, 1)
    }
    fn species_of(c: &SpeciesCatalog, rarity: Rarity, u2: u32) -> &str {
        super::species_of(c, rarity, u2, &Luck::NONE)
    }

    #[test]
    fn catalogues_are_valid() {
        check_species(cat()).unwrap();
        check_animals(animal_catalog()).unwrap();
        check_decorations(decor_catalog(), animal_catalog()).unwrap();
        let c = cat();
        assert_eq!(c.species.len(), 24);
        assert_eq!(c.epic_per_week, 2);
        let count = |r: Rarity| c.species.iter().filter(|s| s.rarity == r).count();
        assert_eq!(
            [
                count(Rarity::Common),
                count(Rarity::Uncommon),
                count(Rarity::Rare),
                count(Rarity::Epic),
                count(Rarity::Legendary)
            ],
            [6, 6, 5, 4, 3]
        );
        let a = animal_catalog();
        assert_eq!((a.max_default, a.max_limit), (3, 5));
        let marks: Vec<(&str, i64)> = a.animals.iter().map(|x| (x.id.as_str(), x.hours)).collect();
        assert_eq!(
            marks,
            [
                ("snail", 1),
                ("butterfly", 5),
                ("rabbit", 10),
                ("bird", 20),
                ("cat", 40),
                ("fox", 75),
                ("owl", 100)
            ]
        );
        let d = decor_catalog();
        assert_eq!(d.decorations.len(), 21);
        let marks: Vec<(&str, i64)> = d.decorations[..7]
            .iter()
            .map(|x| (x.id.as_str(), x.hours))
            .collect();
        assert_eq!(
            marks,
            [
                ("bench", 30),
                ("lantern", 50),
                ("fence", 60),
                ("pond", 70),
                ("birdbath", 80),
                ("beehive", 90),
                ("lantern-2", 110)
            ]
        );
        let lanterns = d.decorations.iter().filter(|x| x.name == "Lantern");
        assert_eq!(lanterns.count(), 16);
        assert_eq!(d.decorations.last().map(|x| x.hours), Some(250));
        // No id means two things: `unlocks` rows are told apart by kind, lists by id alone.
        for x in &d.decorations {
            assert!(!c.species.iter().any(|s| s.id == x.id), "{}", x.id);
            assert!(!a.animals.iter().any(|b| b.id == x.id), "{}", x.id);
        }
    }

    #[test]
    fn a_broken_catalogue_is_caught() {
        let mut c = cat().clone();
        c.odds[1].percent[0] += 1;
        assert!(check_species(&c).is_err());
        let mut c = cat().clone();
        c.species[3].weight = 0;
        assert!(check_species(&c).is_err());
        let mut c = cat().clone();
        c.milestones[0].species = "daisy".into();
        assert!(check_species(&c).is_err());
        let mut c = cat().clone();
        c.odds.swap(1, 2);
        assert!(check_species(&c).is_err());
        let mut a = animal_catalog().clone();
        a.animals[1].id = "snail".into();
        assert!(check_animals(&a).is_err());
        // Decorations: an id twice or empty, a mark of 0 or out of order, two things at a mark
        // (the owl has 100 hours) and none at one.
        let broken = |change: fn(&mut Vec<Decor>)| {
            let mut d = decor_catalog().clone();
            change(&mut d.decorations);
            check_decorations(&d, animal_catalog()).unwrap_err()
        };
        assert!(broken(|d| d[1].id = "bench".into()).contains("repeated"));
        assert!(broken(|d| d[1].id = String::new()).contains("empty"));
        assert!(broken(|d| d[0].hours = 0).contains("bench at 0"));
        assert!(broken(|d| d.swap(1, 2)).contains("lantern at 50 hours, after 60"));
        assert_eq!(broken(|d| d[6].hours = 100), "2 things at 100 hours");
        assert_eq!(broken(|d| d[0].hours = 35), "0 things at 30 hours");
        assert_eq!(broken(|d| d.truncate(20)), "0 things at 250 hours");
        let mut a = animal_catalog().clone();
        a.animals.retain(|x| x.id != "cat");
        assert!(check_decorations(decor_catalog(), &a).is_err());
    }

    #[test]
    fn fnv_and_hash32_match_the_shared_vectors() {
        let v: Value = serde_json::from_str(SHARED).unwrap();
        let texts = v["texts"].as_array().unwrap();
        assert!(!texts.is_empty());
        for t in texts {
            assert_eq!(fnv1a32(t["text"].as_str().unwrap()), u(&t["fnv"]), "{t}");
        }
        let pairs = v["hash32"].as_array().unwrap();
        assert!(!pairs.is_empty());
        for p in pairs {
            assert_eq!(hash32(u(&p["a"]), u(&p["b"])), u(&p["hash"]), "{p}");
        }
        let sessions = v["sessions"].as_array().unwrap();
        assert!(!sessions.is_empty());
        for s in sessions {
            let d = draws(s["id"].as_str().unwrap());
            assert_eq!(
                (d.h, d.u1, d.u2),
                (u(&s["fnv"]), u(&s["u1"]), u(&s["u2"])),
                "{s}"
            );
        }
        // Well-known FNV-1a values, and a lowbias32 fixed point of world.ts.
        assert_eq!(fnv1a32(""), 0x811c_9dc5);
        assert_eq!(fnv1a32("a"), 0xe40c_292c);
        assert_eq!(fnv1a32("foobar"), 0xbf9c_f968);
        assert_eq!(hash32(0x9e37_79b9, 0), 0);
    }

    #[test]
    fn rolls_match_the_vectors_at_every_cut() {
        let v: Value = serde_json::from_str(ROLLS).unwrap();
        let rolls = v["rolls"].as_array().unwrap();
        assert!(rolls.len() > 100);
        for r in rolls {
            let (rarity, species) = roll(
                cat(),
                r["sessionId"].as_str().unwrap(),
                r["longestRunS"].as_i64().unwrap(),
                r["epicsThisWeek"].as_i64().unwrap(),
            );
            assert_eq!(rarity.as_str(), r["rarity"].as_str().unwrap(), "{r}");
            assert_eq!(species, r["species"].as_str().unwrap(), "{r}");
        }
    }

    #[test]
    fn lucky_rolls_match_the_shared_vectors() {
        let v: Value =
            serde_json::from_str(include_str!("../../scripts/fixtures/visitor-vectors.json"))
                .unwrap();
        let rolls = v["rolls"].as_array().unwrap();
        assert!(rolls.len() > 50);
        for r in rolls {
            let found: HashSet<String> = serde_json::from_value(r["found"].clone()).unwrap();
            let luck = Luck {
                times: u(&r["luck"]),
                found: Some(&found),
            };
            let (rarity, species) = super::roll(
                cat(),
                r["sessionId"].as_str().unwrap(),
                r["longestRunS"].as_i64().unwrap(),
                r["epicsThisWeek"].as_i64().unwrap(),
                &luck,
            );
            assert_eq!(rarity.as_str(), r["rarity"].as_str().unwrap(), "{r}");
            assert_eq!(species, r["species"].as_str().unwrap(), "{r}");
        }
    }

    #[test]
    fn luck_never_lowers_a_rarity_and_never_plants_a_legendary() {
        let c = cat();
        let found: HashSet<String> = ["daisy", "fern", "moonflower"].map(String::from).into();
        for n in 0..20_000 {
            let id = format!("luck-{n}");
            for row in &c.odds {
                let mut last = Rarity::Common;
                for times in 1..=4 {
                    let luck = Luck {
                        times,
                        found: Some(&found),
                    };
                    let (rarity, species) = super::roll(c, &id, row.min_run_s, 0, &luck);
                    assert!(
                        rarity >= last && rarity < Rarity::Legendary,
                        "{id} x{times}"
                    );
                    if times == 1 {
                        assert_eq!((rarity, species), roll(c, &id, row.min_run_s, 0));
                    }
                    last = rarity;
                }
            }
            // The week's third epic is a rare, whatever the luck.
            let luck = Luck {
                times: 4,
                found: None,
            };
            assert_ne!(super::roll(c, &id, 5400, 2, &luck).0, Rarity::Epic);
        }
    }

    /// The first id `p4-<n>` whose draws pass `ok`.
    fn find(ok: impl Fn(Draws) -> bool) -> String {
        (0..1_000_000)
            .map(|n| format!("p4-{n}"))
            .find(|id| ok(draws(id)))
            .expect("an id")
    }

    /// The smallest u1 that lands at or past cumulative percent `c`.
    fn cut(c: u128) -> u128 {
        (c * TWO_32).div_ceil(100)
    }

    #[test]
    fn the_odds_rows_turn_at_their_boundaries() {
        let c = cat();
        // Each boundary: the second before keeps the row below, the boundary takes the new one.
        for (before, at) in [(1499, 1500), (3599, 3600), (5399, 5400)] {
            assert_ne!(odds_row(c, before), odds_row(c, at));
            assert_eq!(odds_row(c, at).min_run_s, at);
        }
        assert_eq!(odds_row(c, 0).min_run_s, 0);
        assert_eq!(odds_row(c, 1_000_000).min_run_s, 5400);
        // An id in [62%, 85%): common under 25 min, uncommon from 25.
        let id = find(|d| u128::from(d.u1) >= cut(62) && u128::from(d.u1) < cut(85));
        assert_eq!(roll(c, &id, 1499, 0).0, Rarity::Common);
        assert_eq!(roll(c, &id, 1500, 0).0, Rarity::Uncommon);
        // An id in [85%, 92%): uncommon on both sides of 25 min (62 + 30 = 92).
        let id = find(|d| u128::from(d.u1) >= cut(85) && u128::from(d.u1) < cut(92));
        assert_eq!(roll(c, &id, 1499, 0).0, Rarity::Uncommon);
        assert_eq!(roll(c, &id, 1500, 0).0, Rarity::Uncommon);
        // [82%, 92%): uncommon at 59 min, rare at 60.
        let id = find(|d| u128::from(d.u1) >= cut(82) && u128::from(d.u1) < cut(92));
        assert_eq!(roll(c, &id, 3599, 0).0, Rarity::Uncommon);
        assert_eq!(roll(c, &id, 3600, 0).0, Rarity::Rare);
        // [92%, 100%): rare at 89 min, epic at 90.
        let id = find(|d| u128::from(d.u1) >= cut(92));
        assert_eq!(roll(c, &id, 5399, 0).0, Rarity::Rare);
        assert_eq!(roll(c, &id, 5400, 0).0, Rarity::Epic);
    }

    #[test]
    fn rarity_cuts_are_exact() {
        let c = cat();
        let row = odds_row(c, 0);
        // 85% of 2^32 is not whole: the last u1 under it is common, the next uncommon.
        let first_uncommon = cut(85) as u32;
        assert_eq!(rarity_of(c, first_uncommon - 1, row), Rarity::Common);
        assert_eq!(rarity_of(c, first_uncommon, row), Rarity::Uncommon);
        assert_eq!(rarity_of(c, 0, row), Rarity::Common);
        assert_eq!(rarity_of(c, u32::MAX, row), Rarity::Uncommon);
        // A rarity with 0% is never rolled: the row from 1500 s has no epic.
        assert_eq!(rarity_of(c, u32::MAX, odds_row(c, 1500)), Rarity::Rare);
        assert_eq!(rarity_of(c, u32::MAX, odds_row(c, 5400)), Rarity::Epic);
        let first_epic = cut(92) as u32;
        assert_eq!(
            rarity_of(c, first_epic - 1, odds_row(c, 5400)),
            Rarity::Rare
        );
        assert_eq!(rarity_of(c, first_epic, odds_row(c, 5400)), Rarity::Epic);
    }

    #[test]
    fn species_weight_cuts() {
        let c = cat();
        // Six commons of weight 1: u2 * 6 < k * 2^32 picks the k-th.
        let commons: Vec<&str> = c
            .species
            .iter()
            .filter(|s| s.rarity == Rarity::Common)
            .map(|s| s.id.as_str())
            .collect();
        for k in 1..commons.len() as u128 {
            let first = (k * TWO_32).div_ceil(6) as u32;
            assert_eq!(
                species_of(c, Rarity::Common, first - 1),
                commons[k as usize - 1]
            );
            assert_eq!(species_of(c, Rarity::Common, first), commons[k as usize]);
        }
        assert_eq!(species_of(c, Rarity::Common, 0), "daisy");
        assert_eq!(species_of(c, Rarity::Common, u32::MAX), "buttercup");
        // Weights count: give tulip weight 4 of 9 and it takes u2 in [2/9, 6/9).
        let mut w = c.clone();
        for s in w.species.iter_mut().filter(|s| s.rarity == Rarity::Common) {
            s.weight = if s.id == "tulip" { 4 } else { 1 };
        }
        let at = |num: u128| (num * TWO_32).div_ceil(9) as u32;
        assert_eq!(species_of(&w, Rarity::Common, at(2) - 1), "clover");
        assert_eq!(species_of(&w, Rarity::Common, at(2)), "tulip");
        assert_eq!(species_of(&w, Rarity::Common, at(6) - 1), "tulip");
        assert_eq!(species_of(&w, Rarity::Common, at(6)), "grass-tuft");
        // Five rares: the last cut.
        assert_eq!(species_of(c, Rarity::Rare, u32::MAX), "frost-iris");
    }

    #[test]
    fn the_epic_cap() {
        let c = cat();
        let id = find(|d| u128::from(d.u1) >= cut(92));
        let d = draws(&id);
        assert_eq!(roll(c, &id, 5400, 0).0, Rarity::Epic);
        assert_eq!(roll(c, &id, 5400, 1).0, Rarity::Epic);
        // The third that week plants a rare, its species drawn from the rares with the same u2.
        let (r, s) = roll(c, &id, 5400, 2);
        assert_eq!((r, s), (Rarity::Rare, species_of(c, Rarity::Rare, d.u2)));
        assert_eq!(roll(c, &id, 5400, 7).0, Rarity::Rare);
        // Other rarities are never capped.
        for r in [Rarity::Common, Rarity::Uncommon, Rarity::Rare] {
            assert_eq!(cap_epic(c, r, 9), r);
        }
    }

    #[test]
    fn legendaries_are_owed_in_milestone_order() {
        let c = cat();
        let none = |_: &str| false;
        assert!(owed_legendaries(c, 29, 100 * HOUR_S - 1, none).is_empty());
        assert_eq!(owed_legendaries(c, 30, 0, none), ["phoenix-lily"]);
        assert_eq!(
            owed_legendaries(c, 0, 100 * HOUR_S, none),
            ["glasswing-sapling"]
        );
        assert_eq!(
            owed_legendaries(c, 31, 250 * HOUR_S, none),
            ["phoenix-lily", "glasswing-sapling", "comet-vine"]
        );
        let phoenix = |s: &str| s == "phoenix-lily";
        assert_eq!(
            owed_legendaries(c, 40, 250 * HOUR_S, phoenix),
            ["glasswing-sapling", "comet-vine"]
        );
        // An owed legendary takes the place of the roll; the backfill passes none.
        let owed = owed_legendaries(c, 30, 0, none);
        let pick = choose(c, "p4-0", 5400, 0, &owed, &Luck::NONE);
        assert_eq!(
            (pick.species, pick.rarity),
            ("phoenix-lily", Rarity::Legendary)
        );
        let pick = choose(c, "p4-0", 5400, 0, &[], &Luck::NONE);
        assert_eq!((pick.rarity, pick.species), roll(c, "p4-0", 5400, 0));
    }

    #[test]
    fn animals_unlock_at_their_marks() {
        let a = animal_catalog();
        let ids = |s: i64| {
            animals_reached(a, s)
                .map(|x| x.id.as_str())
                .collect::<Vec<_>>()
        };
        assert!(ids(HOUR_S - 1).is_empty());
        assert_eq!(ids(HOUR_S), ["snail"]);
        assert_eq!(ids(5 * HOUR_S - 1), ["snail"]);
        assert_eq!(ids(20 * HOUR_S).len(), 4);
        assert_eq!(ids(100 * HOUR_S).len(), 7);
    }

    #[test]
    fn what_the_hours_bring_matches_the_shared_vectors() {
        let v: Value = serde_json::from_str(SHARED).unwrap();
        let hours = v["hours"].as_array().unwrap();
        assert!(hours.len() > 10);
        for row in hours {
            let s = row["totalS"].as_i64().unwrap();
            let animals: Vec<&str> = animals_reached(animal_catalog(), s)
                .map(|x| x.id.as_str())
                .collect();
            let decor: Vec<&str> = decor_reached(decor_catalog(), s)
                .map(|x| x.id.as_str())
                .collect();
            assert_eq!(serde_json::json!(animals), row["animals"], "at {s} s");
            assert_eq!(serde_json::json!(decor), row["decor"], "at {s} s");
        }
    }

    #[test]
    fn decorations_rank_as_they_are_earned() {
        let c = decor_catalog();
        assert_eq!(decor_rank(c, "bench"), 0);
        assert!(decor_rank(c, "lantern-2") < decor_rank(c, "lantern-10"));
        assert!(decor_rank(c, "lantern-16") < decor_rank(c, "statue"));
    }

    #[test]
    fn the_animal_limit_parses() {
        let a = animal_catalog();
        for (v, n) in [
            ("0", 0),
            ("3", 3),
            ("5", 5),
            ("05", 5),
            ("000", 0),
            ("0000005", 5),
        ] {
            assert_eq!(parse_animals_max(a, v), Some(n), "{v:?}");
        }
        for bad in [
            "",
            "6",
            "10",
            "-1",
            "+3",
            " 3",
            "3 ",
            "3.0",
            "1e0",
            "three",
            "３",
            "99999999999999999999",
        ] {
            assert_eq!(parse_animals_max(a, bad), None, "{bad:?}");
        }
        assert_eq!(animals_max_from(a, None), 3);
        assert_eq!(animals_max_from(a, Some("x")), 3);
        assert_eq!(animals_max_from(a, Some("0")), 0);
    }

    #[test]
    fn rarity_names() {
        for r in [
            Rarity::Common,
            Rarity::Uncommon,
            Rarity::Rare,
            Rarity::Epic,
            Rarity::Legendary,
        ] {
            assert_eq!(Rarity::parse(r.as_str()), Some(r));
            assert_eq!(
                serde_json::to_string(&r).unwrap(),
                format!("\"{}\"", r.as_str())
            );
        }
        assert_eq!(Rarity::parse("Epic"), None);
    }
}
