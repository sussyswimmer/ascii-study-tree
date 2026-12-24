//! What changed while the garden was out of sight (CLAUDE.md 2.11 "What's new card").
//!
//! Rules `[DEFAULT, 2026-12-23]`:
//! - `mark` keeps when the main window was last visible and what the garden had then: each
//!   subject's points, how many plants it had ever had, and how many sessions waited in the
//!   inbox. It is the one `events` row of type 'seen', written over each time, so nothing in
//!   Settings can reach it and an import leaves it behind.
//! - `whats_new` compares that with now and writes nothing. It gives None before the first mark
//!   (a first launch, and a garden from before P7), within 4 hours of the last one, and when
//!   nothing changed. The window asks before it marks.
//! - Plants are told by slot, which counts every plant ever planted, so one planted at launch
//!   with an earlier `planted_at` is new all the same. `is_new`: the first ever of its species;
//!   those come first, then slot order.
//! - Branches: subjects still there (archived ones too) with more points than then, most grown
//!   first. A subject made since counts from 0.
//! - Animals and decorations are those unlocked since, in the order they came; decorations earned
//!   at one time in the order of their hours.
//! - Freezes used and a streak that ended are worked out for the days from the one it was last
//!   seen on up to yesterday, by the streak's own rules, whether or not the garden has been read
//!   today. When more than one streak ended, the longest is told.
//! - `inbox` is how many sessions wait now. More of them than then is a change; the same few
//!   still waiting are not.

use std::collections::BTreeMap;

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db::{self, Db, DbError, Result};
use crate::plants::{self, Rarity};
use crate::streak::{self, DateOf};

/// The `events` type of the row that says when the garden was last seen.
pub const SEEN: &str = "seen";
/// How long the garden must have been out of sight: 4 hours.
pub const AWAY_MS: i64 = 4 * 3_600_000;

/// What the garden had when it was last seen: the row's payload.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
struct Had {
    points: BTreeMap<String, i64>,
    plants: i64,
    inbox: i64,
}

/// What `get_whats_new` returns.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WhatsNew {
    /// When the garden was last seen, Unix ms.
    pub since: i64,
    pub plants: Vec<NewPlant>,
    pub branches: Vec<Grown>,
    /// Animal ids, in the order they came.
    pub animals: Vec<String>,
    /// Decoration ids, in the order they were earned (P7b).
    pub decor: Vec<String>,
    pub freezes_used: i64,
    /// How long the streak that ended was, in streak days.
    pub streak_ended: Option<i64>,
    pub inbox: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NewPlant {
    pub species: String,
    pub rarity: Rarity,
    pub is_new: bool,
}

/// A branch that grew, in points.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Grown {
    pub subject_id: String,
    pub name: String,
    pub color: String,
    pub from: i64,
    pub to: i64,
}

/// The main window is visible at `now`.
pub fn mark(db: &Db, now: i64) -> Result<()> {
    let conn = db.conn();
    let points = conn
        .prepare("SELECT id, points FROM subjects")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let had = Had {
        points,
        plants: conn.query_row("SELECT COUNT(*) FROM plants", [], |r| r.get(0))?,
        inbox: db.inbox_count()?,
    };
    let payload = serde_json::to_string(&had)
        .map_err(|e| DbError(format!("The garden could not be saved ({e}).")))?;
    let known = conn.execute(
        "UPDATE events SET at = ?2, payload = ?3 WHERE type = ?1",
        params![SEEN, now, payload],
    )?;
    if known == 0 {
        conn.execute(
            "INSERT INTO events (id, at, type, payload) VALUES (?1, ?2, ?3, ?4)",
            params![Uuid::now_v7().to_string(), now, SEEN, payload],
        )?;
    }
    Ok(())
}

/// When the garden was last seen and what it had. A payload that cannot be read is no mark.
fn last(db: &Db) -> Result<Option<(i64, Had)>> {
    let row: Option<(i64, Option<String>)> = db
        .conn()
        .query_row(
            "SELECT at, payload FROM events WHERE type = ?1 ORDER BY at DESC LIMIT 1",
            [SEEN],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(row.and_then(|(at, payload)| {
        let had = serde_json::from_str(payload.as_deref()?).ok()?;
        Some((at, had))
    }))
}

/// Everything new since the garden was last seen, or None (see the module notes).
pub fn whats_new(db: &Db, now: i64) -> Result<Option<WhatsNew>> {
    let Some((since, had)) = last(db)? else {
        return Ok(None);
    };
    if now - since < AWAY_MS {
        return Ok(None);
    }
    let conn = db.conn();
    let plants: Vec<NewPlant> = conn
        .prepare(
            "SELECT species, rarity,
               NOT EXISTS (SELECT 1 FROM plants q WHERE q.species = p.species AND q.slot < p.slot) AS first
             FROM plants p WHERE deleted_at IS NULL AND slot >= ?1 ORDER BY first DESC, slot",
        )?
        .query_map([had.plants], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get(2)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .filter_map(|(species, rarity, is_new)| {
            Some(NewPlant {
                species,
                rarity: Rarity::parse(&rarity)?,
                is_new,
            })
        })
        .collect();
    let mut branches: Vec<Grown> = conn
        .prepare(
            "SELECT id, name, color, points FROM subjects WHERE deleted_at IS NULL ORDER BY id",
        )?
        .query_map([], |r| {
            Ok(Grown {
                subject_id: r.get(0)?,
                name: r.get(1)?,
                color: r.get(2)?,
                from: 0,
                to: r.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    for b in &mut branches {
        b.from = had.points.get(&b.subject_id).copied().unwrap_or(0);
    }
    branches.retain(|b| b.to > b.from);
    branches.sort_by_key(|b| b.from - b.to);
    let animals: Vec<String> = conn
        .prepare("SELECT ref FROM unlocks WHERE kind = 'animal' AND at > ?1 ORDER BY at, ref")?
        .query_map([since], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut decor: Vec<(i64, String)> = conn
        .prepare("SELECT at, ref FROM unlocks WHERE kind = 'decor' AND at > ?1 ORDER BY ref")?
        .query_map([since], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    decor.sort_by_key(|(at, id)| (*at, plants::decor_rank(plants::decor_catalog(), id)));
    let decor: Vec<String> = decor.into_iter().map(|(_, id)| id).collect();
    let (freezes_used, streak_ended) = streak_since(db, since, now)?;
    let inbox = db.inbox_count()?;
    let changed = !plants.is_empty()
        || !branches.is_empty()
        || !animals.is_empty()
        || !decor.is_empty()
        || freezes_used > 0
        || streak_ended.is_some()
        || inbox > had.inbox;
    Ok(changed.then_some(WhatsNew {
        since,
        plants,
        branches,
        animals,
        decor,
        freezes_used,
        streak_ended,
        inbox,
    }))
}

/// The freezes used and the longest streak that ended on the local days from `since`'s up to
/// yesterday.
fn streak_since(db: &Db, since: i64, now: i64) -> Result<(i64, Option<i64>)> {
    let date_of: DateOf<'_> = &|ms| db.date_of(ms);
    let (from, today) = (date_of(since), date_of(now));
    let mut days = db::all_days(db.conn())?;
    let goals = db::goals_of(db.conn())?;
    // As reading the garden would leave them.
    for date in streak::unrowed(&days, today) {
        let goal_s = goals[streak::weekday(date)] * 60;
        days.insert(
            date,
            streak::Day {
                goal_s,
                ..streak::Day::default()
            },
        );
    }
    for date in streak::walk(&days, &goals, today).freezes {
        if let Some(day) = days.get_mut(&date) {
            day.freeze_used = true;
        }
    }
    let freezes = days
        .range(from..today.max(from))
        .filter(|(_, d)| d.freeze_used)
        .count() as i64;
    // A streak that stood on one day and not the next, the next day's own study aside, ended on
    // the first of them.
    let mut ended = None;
    let mut day = from;
    let mut stood = streak::walk(&days, &goals, day).streak.current;
    while day < today {
        let Some(next) = day.succ_opt() else { break };
        let then = streak::walk(&days, &goals, next).streak.current;
        let own = i64::from(days.get(&next).is_some_and(|d| d.streak_day));
        if stood > 0 && then - own == 0 {
            ended = ended.max(Some(stood));
        }
        (day, stood) = (next, then);
    }
    Ok((freezes, ended))
}

#[cfg(test)]
#[path = "seen_tests.rs"]
mod tests;
