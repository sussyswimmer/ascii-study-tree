//! P5 in the database (CLAUDE.md 2.7 "How P5 detects", 3.2, 3.3): rules, the tracker's samples,
//! auto sessions, the Review inbox and lock-in. A child of `db.rs`, so it shares its private
//! helpers; the pure rules are in `classify.rs` and `engine.rs`.
//!
//! Rules `[DEFAULT, 2026-12-21]`:
//! - Rules: kind `allow`, `block` or `map`; `matchOn` `app` or `title`; a label and a pattern,
//!   each trimmed (Unicode White_Space) and 1 to 80 characters with no control character; a
//!   flag `manual` (allow only) or `mapped` (block only) or none; a map rule names a subject
//!   that is not deleted (an allow or block rule keeps none). Order is `sort`, then `id`; a new
//!   or restored rule goes last. Deleting is soft and shows in the trash as kind "rules".
//! - Seeds: `assets/seeds.json`'s allowlist, then its blocklist, in file order (sort 0..n),
//!   enabled, once: when the setting `rules.seeded` is absent, which is then set to "2" and can
//!   no longer be changed, so a seed the user deletes never comes back. A garden seeded before
//!   the web's Discord and Reddit's posts were in the file has "1" there: it gets those two once
//!   (`second_seeding`), a rule the user changed is left as it is, and then it has "2" as well.
//!   An import of an older export goes the same way.
//! - Settings: `tracker.on` and `lockin.on` are "1" or "0" (default "1"); `idle.s` is 30 to 1800
//!   whole seconds (default 120), kept as plain digits.
//! - Samples (`apply_sample`) count only while the tracker is on and available. They go to the
//!   open session if it is a manual one driven by samples, or an auto one; a manual session
//!   driven by the clock ignores them. With no session open, a STUDY sample opens an auto
//!   session at its time. An auto session 5 minutes past its last STUDY sample closes before the
//!   sample is applied (and at a save, `save`).
//! - An auto session's row keeps its focused time, its idle and distracted time as they stood at
//!   its last STUDY sample, its subject so far (`engine::Live::subject`), its longest run and
//!   `last_study_at`; written when a run starts or ends and at each save. Closing ends it at
//!   `last_study_at` ('inbox' from 10 focused minutes, else 'discarded'). It credits nothing,
//!   and writes no `session_days` or `daily` until it is planted.
//! - Lock-in (manual sessions driven by samples, `lockin.on`): a DISTRACT sample whose rule is
//!   not quiet starts an appearance when none shows: a `blocks` row (response NULL) and a show
//!   event. While one shows nothing new starts, whatever the rule of a DISTRACT sample. A STUDY
//!   or NEUTRAL sample, `lockin.on` turned off, the session ending (Stop or the launch close) or
//!   the clock taking over closes it as 'ignored' (if no answer yet) with a hide event. An IDLE
//!   sample stands for the last DISTRACT one if only IDLE ones came between (the blocked app is
//!   still in front, and nobody touches the keyboard): it leaves the overlay up, and brings it
//!   back once the rule is no longer quiet. `back` quiets that rule for 10 s, `allow5` for 5
//!   minutes, from the answer's time, which its row keeps (`responded_at`, P6). Quiet times go
//!   at the next Start.
//! - The inbox (`resolve_inbox`): see `plant_inbox_tx` and `split_tx`.

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};

use super::*;
use crate::classify::{self, Class, ClassRule, Classifier, Flag, MatchOn, RuleKind, RuleRow};
use crate::engine::{ALLOW5_QUIET_MS, BACK_QUIET_MS, Span, ended_by};

/// `tilth://sample`, `tilth://lockin`, `tilth://inbox`.
pub const SAMPLE_EVENT: &str = "tilth://sample";
pub const LOCKIN_EVENT: &str = "tilth://lockin";
pub const INBOX_EVENT: &str = "tilth://inbox";
/// `tilth://changed`: a session was started or stopped by any window, the tray or a hotkey, or
/// another garden was opened (an import, a recovery). No payload: read the garden again.
pub const CHANGED_EVENT: &str = "tilth://changed";

pub const TRACKER_KEY: &str = "tracker.on";
pub const LOCKIN_KEY: &str = "lockin.on";
pub const IDLE_KEY: &str = "idle.s";
pub const SEEDED_KEY: &str = "rules.seeded";
pub const BAD_SWITCH: &str = "Use 1 or 0.";
pub const BAD_IDLE: &str = "The idle limit is 30 to 1800 seconds.";
pub const IDLE_DEFAULT_S: i64 = 120;
pub const IDLE_MIN_S: i64 = 30;
pub const IDLE_MAX_S: i64 = 1800;
/// Longest rule label or pattern, in characters.
pub const RULE_TEXT_MAX: usize = 80;

pub const NEED_TEXT: &str = "A rule needs a label and a pattern.";
pub const BAD_RULE: &str = "Not a valid rule.";
pub const RULE_SUBJECT: &str = "Pick a subject for this rule.";
pub const GONE_RULE: &str = "That rule is gone.";
pub const NOT_IN_INBOX: &str = "That session is not in the inbox.";
pub const PICK_SUBJECT: &str = "Pick a subject first.";
pub const SPLIT_OUTSIDE: &str = "Pick a time inside the session.";
pub const BAD_ACTION: &str = "Unknown action.";
pub const NOT_SHOWING: &str = "The overlay is not showing.";

const SEEDS_JSON: &str = include_str!("../../assets/seeds.json");

/// `idle.s` read as seconds: ASCII digits only, 30 to 1800.
pub fn parse_idle(value: &str) -> Option<i64> {
    // ASCII digits, leading zeros allowed however many (as a goal's, and as the twin's
    // checkIdle): "000000120" is 120.
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let digits = value.trim_start_matches('0');
    if digits.len() > 4 {
        return None;
    }
    let n: i64 = if digits.is_empty() {
        0
    } else {
        digits.parse().ok()?
    };
    (IDLE_MIN_S..=IDLE_MAX_S).contains(&n).then_some(n)
}

/// `get_garden`'s `tracker`.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Tracker {
    /// The setting `tracker.on`.
    pub on: bool,
    /// Whether the system gives the tracker a foreground window.
    pub available: bool,
    pub titles: Titles,
}

/// Whether other apps' window titles can be read (P8): macOS's Accessibility permission, or Screen
/// Recording where that was given before.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Titles {
    /// Always, on Windows and Linux.
    On,
    /// Not, and never seen to be.
    Off,
    /// Not any more.
    Lost,
}

impl Titles {
    /// `readable`: what macOS says, None on other systems. `had`: whether it was ever on here.
    pub fn of(readable: Option<bool>, had: bool) -> Titles {
        match readable {
            None | Some(true) => Titles::On,
            Some(false) if had => Titles::Lost,
            Some(false) => Titles::Off,
        }
    }
}

/// `tilth://sample`: one sample while a session is open, or the one that opens it. Never holds
/// the app name or the title.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SampleEvent {
    pub state: classify::State,
    pub subject_id: Option<String>,
    pub rule_id: Option<String>,
    pub source: Source,
}

/// `tilth://lockin`: the overlay shows or hides.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LockinEvent {
    pub show: bool,
    pub block_id: String,
    /// The block rule's label ("YouTube").
    pub label: String,
    /// Today's goal less today's counted time, at least 0.
    pub goal_left_s: i64,
}

/// `tilth://inbox`.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InboxCount {
    pub count: i64,
}

/// Something for the window, queued by the database and sent by `AppState`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Sample(SampleEvent),
    Lockin(LockinEvent),
    Inbox(InboxCount),
    Planted(Planted),
    Goal(GoalReached),
    Tick(Tick),
    /// Another garden is open: an import, or one opened by a recovery (P7). All its settings are
    /// new, so whatever acts on them outside the page (hotkeys, the widget) reads them again.
    Replaced,
    /// The tracker found its first window and idle time, or lost them, or macOS gave or took the
    /// permission to read window titles: the pages say which.
    TrackerSeen,
}

impl Event {
    /// The Tauri event name.
    pub fn name(&self) -> &'static str {
        match self {
            Event::Sample(_) => SAMPLE_EVENT,
            Event::Lockin(_) => LOCKIN_EVENT,
            Event::Inbox(_) => INBOX_EVENT,
            Event::Planted(_) => "tilth://planted",
            Event::Goal(_) => "tilth://goal",
            Event::Tick(_) => "tilth://tick",
            Event::Replaced | Event::TrackerSeen => CHANGED_EVENT,
        }
    }

    /// The payload, as it crosses IPC.
    pub fn payload(&self) -> serde_json::Value {
        let v = match self {
            Event::Sample(e) => serde_json::to_value(e),
            Event::Lockin(e) => serde_json::to_value(e),
            Event::Inbox(e) => serde_json::to_value(e),
            Event::Planted(e) => serde_json::to_value(e),
            Event::Goal(e) => serde_json::to_value(e),
            Event::Tick(e) => serde_json::to_value(e),
            Event::Replaced | Event::TrackerSeen => return serde_json::Value::Null,
        };
        v.unwrap_or(serde_json::Value::Null)
    }
}

/// A rule, as `list_rules` gives it.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub id: String,
    pub kind: RuleKind,
    pub match_on: MatchOn,
    pub pattern: String,
    pub label: String,
    pub subject_id: Option<String>,
    pub enabled: bool,
    pub flag: Option<Flag>,
    pub sort: i64,
    /// Set only for rows in the trash.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<i64>,
}

/// `create_rule`'s input.
#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct RuleInput {
    pub kind: String,
    pub match_on: String,
    pub pattern: String,
    pub label: String,
    #[serde(default)]
    pub subject_id: Option<String>,
    /// Default true.
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub flag: Option<String>,
}

/// `update_rule`'s patch: a missing field is unchanged; `subjectId: null` and `flag: null` clear.
#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct RulePatch {
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub match_on: Option<String>,
    #[serde(default)]
    pub pattern: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default, deserialize_with = "present")]
    pub subject_id: Option<Option<String>>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    pub flag: Option<Option<String>>,
}

/// A session in the Review inbox.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InboxSession {
    pub id: String,
    pub subject_id: Option<String>,
    pub started_at: i64,
    pub ended_at: i64,
    pub focused_s: i64,
    pub idle_s: i64,
    pub distracted_s: i64,
    pub longest_run_s: i64,
    /// Its runs that hold time, in order, each `(started_at, ended_at)`: Split cuts them, and
    /// the panel's preview does the same.
    pub runs: Vec<(i64, i64)>,
}

/// What `resolve_inbox` did: the plant planted (plant only) and the inbox after it.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Resolved {
    pub planted: Option<Planted>,
    pub sessions: Vec<InboxSession>,
}

/// What drives the open session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Drive {
    /// A manual session on the clock (the tracker off or unavailable).
    Clock,
    /// A manual session on the tracker's samples.
    Samples,
    /// An auto session.
    Auto,
}

#[derive(Deserialize)]
struct Seeds {
    allowlist: Vec<Seed>,
    blocklist: Vec<Seed>,
}

#[derive(Deserialize)]
struct Seed {
    label: String,
    #[serde(rename = "match")]
    match_on: String,
    pattern: String,
    #[serde(default)]
    flag: Option<String>,
}

/// A rule's label or pattern, trimmed and checked.
fn clean_rule_text(s: &str) -> Result<String> {
    let t = classify::trim(s);
    if t.is_empty() || t.chars().any(char::is_control) || t.chars().count() > RULE_TEXT_MAX {
        return fail(NEED_TEXT);
    }
    Ok(t.to_string())
}

/// A rule's fields checked (see the module notes), but not its subject.
type Cleaned = (RuleKind, MatchOn, String, String, Option<Flag>);

fn clean_rule(
    kind: &str,
    match_on: &str,
    pattern: &str,
    label: &str,
    flag: Option<&str>,
) -> Result<Cleaned> {
    let (Some(kind), Some(match_on)) = (RuleKind::parse(kind), MatchOn::parse(match_on)) else {
        return fail(BAD_RULE);
    };
    let flag = match flag {
        None => None,
        Some(f) => Some(Flag::parse(f).ok_or_else(|| DbError(BAD_RULE.to_string()))?),
    };
    match (kind, flag) {
        (_, None)
        | (RuleKind::Allow, Some(Flag::Manual))
        | (RuleKind::Block, Some(Flag::Mapped)) => {}
        _ => return fail(BAD_RULE),
    }
    Ok((
        kind,
        match_on,
        clean_rule_text(pattern)?,
        clean_rule_text(label)?,
        flag,
    ))
}

/// Whether a stored rule is one `create_rule` could have kept, its subject aside (an import, P7).
pub(crate) fn is_rule(
    kind: &str,
    match_on: &str,
    pattern: &str,
    label: &str,
    flag: Option<&str>,
) -> bool {
    clean_rule(kind, match_on, pattern, label, flag)
        .is_ok_and(|(_, _, p, l, _)| p == pattern && l == label)
}

/// A map rule's subject: one that is not deleted.
fn rule_subject(tx: &Connection, kind: RuleKind, subject: Option<&str>) -> Result<Option<String>> {
    if kind != RuleKind::Map {
        return Ok(None);
    }
    let Some(id) = subject else {
        return fail(RULE_SUBJECT);
    };
    let n: i64 = tx.query_row(
        "SELECT COUNT(*) FROM subjects WHERE id = ?1 AND deleted_at IS NULL",
        [id],
        |r| r.get(0),
    )?;
    if n == 0 {
        return fail(RULE_SUBJECT);
    }
    Ok(Some(id.to_string()))
}

const RULE_COLUMNS: &str =
    "id, kind, match_on, pattern, label, subject_id, enabled, flag, sort, deleted_at";

fn bad_column(i: usize, what: &str) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(
        i,
        rusqlite::types::Type::Text,
        format!("unknown {what}").into(),
    )
}

fn rule_row(r: &Row<'_>) -> rusqlite::Result<Rule> {
    let kind: Option<String> = r.get(1)?;
    let match_on: Option<String> = r.get(2)?;
    let flag: Option<String> = r.get(7)?;
    Ok(Rule {
        id: r.get(0)?,
        kind: kind
            .as_deref()
            .and_then(RuleKind::parse)
            .ok_or_else(|| bad_column(1, "rule kind"))?,
        match_on: match_on
            .as_deref()
            .and_then(MatchOn::parse)
            .ok_or_else(|| bad_column(2, "match"))?,
        pattern: r.get(3)?,
        label: r.get(4)?,
        subject_id: r.get(5)?,
        enabled: r.get::<_, i64>(6)? != 0,
        flag: flag.as_deref().and_then(Flag::parse),
        sort: r.get(8)?,
        deleted_at: r.get(9)?,
    })
}

fn next_rule_sort(tx: &Connection) -> Result<i64> {
    Ok(tx.query_row(
        "SELECT COALESCE(MAX(sort) + 1, 0) FROM rules WHERE deleted_at IS NULL",
        [],
        |r| r.get(0),
    )?)
}

fn rule_is_live(tx: &Connection, id: &str) -> Result<bool> {
    let n: i64 = tx.query_row(
        "SELECT COUNT(*) FROM rules WHERE id = ?1 AND deleted_at IS NULL",
        [id],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

#[allow(clippy::too_many_arguments)]
fn insert_rule(
    tx: &Connection,
    device: &str,
    (kind, match_on, pattern, label, flag): &Cleaned,
    subject: Option<&str>,
    enabled: bool,
    sort: i64,
    now: i64,
) -> Result<String> {
    let id = new_id();
    tx.execute(
        "INSERT INTO rules (id, kind, match_on, pattern, label, subject_id, enabled, updated_at, deleted_at,
           device_id, flag, sort)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9, ?10, ?11)",
        params![
            id,
            kind.as_str(),
            match_on.as_str(),
            pattern,
            label,
            subject,
            enabled as i64,
            now,
            device,
            flag.map(Flag::as_str),
            sort
        ],
    )?;
    Ok(id)
}

/// The seeds of a garden whose `rules.seeded` is "1": what came into the file after it was made.
/// - A Reddit rule that is on and still exactly as it was seeded gets the seed's pattern now.
/// - The web's Discord is added, last, if a rule that is on blocks the Discord app and no block
///   rule on titles, deleted and disabled ones too, blocks Discord's page already.
fn second_seeding(tx: &Connection, device: &str, seeds: &Seeds, now: i64) -> Result<()> {
    let seed = |label: &str| seeds.blocklist.iter().find(|s| s.label == label);
    if let Some(reddit) = seed("Reddit") {
        tx.execute(
            "UPDATE rules SET pattern = ?1, updated_at = ?2, device_id = ?3
             WHERE kind = 'block' AND match_on = 'title' AND label = 'Reddit' AND pattern = 'reddit'
               AND flag IS NULL AND enabled = 1 AND deleted_at IS NULL",
            params![reddit.pattern, now, device],
        )?;
    }
    let Some(web) = seed("Discord website") else {
        return Ok(());
    };
    let (mut app, mut page) = (false, false);
    let mut st = tx.prepare(
        "SELECT match_on, pattern, enabled = 1 AND deleted_at IS NULL FROM rules WHERE kind = 'block'",
    )?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        let (on, pattern, in_force): (String, String, bool) = (r.get(0)?, r.get(1)?, r.get(2)?);
        let alternatives = classify::alternatives(&pattern);
        if on == MatchOn::App.as_str() {
            app |= in_force && classify::matches(&alternatives, "discord");
        } else {
            page |= classify::title_matches(&alternatives, "discord | friends");
        }
    }
    if app && !page {
        let cleaned = clean_rule("block", &web.match_on, &web.pattern, &web.label, None)?;
        insert_rule(tx, device, &cleaned, None, true, next_rule_sort(tx)?, now)?;
    }
    Ok(())
}

/// Inserts the rule seeds once (see the module notes).
pub(super) fn seed_rules(conn: &mut Connection, device: &str, now: i64) -> Result<()> {
    let seeded: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = ?1",
            [SEEDED_KEY],
            |r| r.get(0),
        )
        .optional()?;
    if seeded.as_deref().is_some_and(|v| v != "1") {
        return Ok(());
    }
    let seeds: Seeds = serde_json::from_str(SEEDS_JSON)
        .map_err(|e| DbError(format!("The rule seeds could not be read ({e}).")))?;
    let tx = conn.transaction()?;
    if seeded.is_some() {
        second_seeding(&tx, device, &seeds, now)?;
    } else {
        let start = next_rule_sort(&tx)?;
        let all = seeds
            .allowlist
            .iter()
            .map(|s| ("allow", s))
            .chain(seeds.blocklist.iter().map(|s| ("block", s)));
        for (i, (kind, seed)) in all.enumerate() {
            let cleaned = clean_rule(
                kind,
                &seed.match_on,
                &seed.pattern,
                &seed.label,
                seed.flag.as_deref(),
            )?;
            insert_rule(&tx, device, &cleaned, None, true, start + i as i64, now)?;
        }
    }
    tx.execute(
        "INSERT INTO settings (key, value, updated_at) VALUES (?1, '2', ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![SEEDED_KEY, now],
    )?;
    tx.commit()?;
    Ok(())
}

/// `Db::reorder` for rules: `ids` first, in order, then the other live rules as they were;
/// all numbered 0..n-1. `ids` holds no repeats (checked by the caller).
pub(super) fn reorder_rules_tx(
    tx: &Connection,
    device: &str,
    ids: &[String],
    now: i64,
) -> Result<()> {
    for id in ids {
        if !rule_is_live(tx, id)? {
            return fail(GONE_RULE);
        }
    }
    let current: Vec<(String, i64)> = {
        let mut st =
            tx.prepare("SELECT id, sort FROM rules WHERE deleted_at IS NULL ORDER BY sort, id")?;
        st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?
    };
    let given: HashSet<&str> = ids.iter().map(String::as_str).collect();
    let order = ids.iter().cloned().chain(
        current
            .iter()
            .map(|(id, _)| id.clone())
            .filter(|id| !given.contains(id.as_str())),
    );
    for (i, id) in order.enumerate() {
        let sort = i as i64;
        if current.iter().any(|(c, s)| *c == id && *s == sort) {
            continue;
        }
        tx.execute(
            "UPDATE rules SET sort = ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1",
            params![id, sort, now, device],
        )?;
    }
    Ok(())
}

/// Brings a rule back from the trash, last in the order.
pub(super) fn restore_rule_tx(tx: &Connection, device: &str, id: &str, now: i64) -> Result<()> {
    let deleted: Option<Option<i64>> = tx
        .query_row("SELECT deleted_at FROM rules WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .optional()?;
    if !matches!(deleted, Some(Some(_))) {
        return fail("That is not in the trash.");
    }
    let sort = next_rule_sort(tx)?;
    tx.execute(
        "UPDATE rules SET deleted_at = NULL, sort = ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1",
        params![id, sort, now, device],
    )?;
    Ok(())
}

/// Closes the lock-in appearance showing, if any, answering its `blocks` row with `response`
/// unless it was answered. `pressed_at` is when a button was pressed, None when none was (the row's
/// `responded_at`, migration 006). Returns the appearance closed.
pub(super) fn hide_lock_tx(
    tx: &Connection,
    live: &mut LiveSession,
    response: &str,
    pressed_at: Option<i64>,
) -> Result<Option<Showing>> {
    let Some(show) = live.lock.take() else {
        return Ok(None);
    };
    tx.execute(
        "UPDATE blocks SET response = ?2, responded_at = ?3 WHERE id = ?1 AND response IS NULL",
        params![show.block_id, response, pressed_at],
    )?;
    Ok(Some(show))
}

/// Writes an open auto session's row as its memory stands.
fn persist_auto_tx(tx: &Connection, device: &str, live: &LiveSession, now: i64) -> Result<()> {
    let e = &live.engine;
    tx.execute(
        "UPDATE sessions SET subject_id = ?2, focused_s = ?3, idle_s = ?4, distracted_s = ?5,
           longest_run_s = ?6, last_study_at = ?7, updated_at = ?8, device_id = ?9
         WHERE id = ?1",
        params![
            live.id,
            e.subject(),
            e.focus_s(),
            e.kept_idle_ms() / 1000,
            e.kept_distract_ms() / 1000,
            e.longest_run_ms() / 1000,
            e.last_study_at,
            now,
            device
        ],
    )?;
    touch_run(tx, live)?;
    Ok(())
}

/// Closes an open auto session at its last STUDY sample: to the inbox from 10 focused minutes,
/// else discarded. With its memory, its row first takes what the memory knows. Its open run
/// ends with `by`. Returns the session as closed and whether it went to the inbox.
pub(super) fn close_auto_tx(
    tx: &Connection,
    device: &str,
    row: &Session,
    live: Option<&mut LiveSession>,
    by: &'static str,
    now: i64,
) -> Result<(Session, bool)> {
    let mut session = row.clone();
    let last_study = match live.as_deref() {
        Some(l) => {
            let e = &l.engine;
            session.focused_s = e.focus_s();
            session.idle_s = e.kept_idle_ms() / 1000;
            session.distracted_s = e.kept_distract_ms() / 1000;
            session.subject_id = e.subject().map(str::to_string);
            session.state = e.state;
            e.last_study_at
        }
        None => tx.query_row(
            "SELECT last_study_at FROM sessions WHERE id = ?1",
            [&row.id],
            |r| r.get(0),
        )?,
    };
    let longest = finish_runs_tx(tx, &session, live, by)?;
    let inbox = growth::counted(session.focused_s);
    tx.execute(
        "UPDATE sessions SET subject_id = ?2, ended_at = ?3, status = ?4, focused_s = ?5, idle_s = ?6,
           distracted_s = ?7, longest_run_s = ?8, last_study_at = ?9, updated_at = ?10, device_id = ?11
         WHERE id = ?1",
        params![
            session.id,
            session.subject_id,
            last_study.unwrap_or(session.started_at),
            if inbox { "inbox" } else { "discarded" },
            session.focused_s,
            session.idle_s,
            session.distracted_s,
            longest,
            last_study,
            now,
            device
        ],
    )?;
    Ok((session, inbox))
}

/// A subject for a session from the inbox: `given` if live and not archived, else the
/// session's own if it is, else "Pick a subject first.".
fn inbox_subject(tx: &Connection, given: Option<&str>, current: Option<&str>) -> Result<String> {
    if let Some(id) = given {
        let (archived, _) = live_subject(tx, id)?;
        if archived {
            return fail(ARCHIVED);
        }
        return Ok(id.to_string());
    }
    if let Some(id) = current
        && let Ok((false, _)) = live_subject(tx, id)
    {
        return Ok(id.to_string());
    }
    fail(PICK_SUBJECT)
}

/// A session's runs in time order, as spans.
fn spans_of(tx: &Connection, session_id: &str) -> Result<Vec<Span>> {
    let mut st = tx.prepare(
        "SELECT started_at, ended_at FROM runs WHERE session_id = ?1 ORDER BY started_at, id",
    )?;
    let rows = st
        .query_map([session_id], |r| {
            Ok(Span {
                started_at: r.get(0)?,
                ended_at: r.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// A day's row and goal: its row's goal, or the current goal of its weekday.
fn day_and_goal(tx: &Connection, goals: &[i64; 7], day: NaiveDate) -> Result<(Option<Day>, i64)> {
    let row = day_row(tx, day)?;
    let goal_s = row.map_or(goals[streak::weekday(day)] * 60, |r| r.goal_s);
    Ok((row, goal_s))
}

/// What planting an inbox session did: its plant, the goal it reached today, and the
/// seconds it put on each local day.
type InboxPlanted = (Option<Planted>, Option<GoalReached>, Vec<(NaiveDate, i64)>);

/// Plants an inbox session (spec 2.7 "The Review inbox"): its focused minutes are credited now,
/// in time order along its runs (`engine::minutes_along`), each on the local day its last
/// focused ms falls on, with its run's bonus and the goal bonus against that day's `daily`
/// seconds as they stand plus the session's earlier minutes on it (P3's weights and cap,
/// thousandths, floor). Its focused seconds go to `session_days` and `daily` on the days they
/// fall on (`engine::seconds_by_day`); a day lifted to its goal becomes a streak day, and only
/// today's reports the goal. Then its points go to its subject and the tree, animals
/// and decorations unlock, and it plants its base plant (planted now, odds by its longest run, owed
/// legendaries first).
fn plant_inbox_tx(
    tx: &Transaction<'_>,
    device: &str,
    date_of: &dyn Fn(i64) -> NaiveDate,
    s: &InboxSession,
    subject: &str,
    now: i64,
) -> Result<InboxPlanted> {
    let today = date_of(now);
    // Past days keep the goal they had before anything is added to them.
    apply_freezes(tx, today, now)?;
    let goals = goals_of(tx)?;
    let spans = spans_of(tx, &s.id)?;
    let mut days: BTreeMap<NaiveDate, (Option<Day>, i64, i64)> = BTreeMap::new();
    let mut milli = 0;
    for minute in engine::minutes_along(&spans, s.focused_s, s.ended_at) {
        let day = date_of(minute.at);
        let entry = match days.entry(day) {
            std::collections::btree_map::Entry::Occupied(e) => e.into_mut(),
            std::collections::btree_map::Entry::Vacant(e) => {
                let (row, goal_s) = day_and_goal(tx, &goals, day)?;
                e.insert((row, goal_s, 0))
            }
        };
        let before = entry.0.map_or(0, |r| r.focused_s) + entry.2 * growth::POINT_S;
        milli += growth::weight(minute.run_bonus, growth::goal_met(before, entry.1));
        entry.2 += 1;
    }
    let points = growth::points_of(milli);
    let mut goal = None;
    let by_day = engine::seconds_by_day(&spans, s.focused_s, s.ended_at, date_of);
    for &(day, secs) in &by_day {
        let (row, goal_s) = day_and_goal(tx, &goals, day)?;
        tx.execute(
            "INSERT INTO session_days (id, session_id, date, focused_s, updated_at, device_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(session_id, date) DO UPDATE SET
               focused_s = focused_s + excluded.focused_s,
               updated_at = excluded.updated_at, device_id = excluded.device_id",
            params![new_id(), s.id, streak::date_key(day), secs, now, device],
        )?;
        if let Some(reached) = add_to_day(tx, day, row, goal_s, secs, now, day == today)? {
            goal = Some(reached);
        }
    }
    Db::ensure_tree(tx, device, None, now)?;
    if points > 0 {
        tx.execute(
            "UPDATE subjects SET points = points + ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1",
            params![subject, points, now, device],
        )?;
        tx.execute(
            "UPDATE tree SET total_points = total_points + ?1, updated_at = ?2, device_id = ?3",
            params![points, now, device],
        )?;
    }
    unlock_by_hours(tx, device, now)?;
    tx.execute(
        "UPDATE sessions SET subject_id = ?2, points = ?3, status = 'planted', updated_at = ?4, device_id = ?5
         WHERE id = ?1",
        params![s.id, subject, points, now, device],
    )?;
    let sown = Sown {
        id: &s.id,
        longest_run_s: s.longest_run_s,
        ended_at: now,
    };
    let planted = plant_tx(tx, device, date_of, &sown, Some(today), now)?;
    Ok((planted, goal, by_day))
}

/// Splits an inbox session at `at`, strictly inside it. Runs before `at` stay; runs after it
/// move to a new session; a run across it is cut, its first half ending at `at` ('split'), its
/// second half a new run of the new session from `at` keeping the old end and `ended_by`. The
/// original keeps its id and `[started_at, at)`; the new session (a new UUIDv7) takes `[at,
/// ended_at)`, the subject and the source. Focused time: the first part's runs' whole seconds,
/// the rest to the second. Idle and distracted time are shared by wall time (`engine::share`:
/// the first part the floor). Each part with under 10 focused minutes is discarded; the others
/// stay in the inbox.
fn split_tx(tx: &Connection, device: &str, s: &InboxSession, at: i64, now: i64) -> Result<()> {
    if !(s.started_at < at && at < s.ended_at) {
        return fail(SPLIT_OUTSIDE);
    }
    let second = new_id();
    let (idle1, idle2) = engine::share(s.idle_s, at - s.started_at, s.ended_at - s.started_at);
    let (dis1, dis2) = engine::share(s.distracted_s, at - s.started_at, s.ended_at - s.started_at);
    // The new session first, so its runs can point to it.
    tx.execute(
        "INSERT INTO sessions (id, subject_id, source, started_at, ended_at, focused_s, idle_s, distracted_s,
           longest_run_s, points, status, updated_at, deleted_at, device_id, last_study_at)
         SELECT ?2, subject_id, source, ?3, ended_at, 0, ?4, ?5, 0, 0, 'discarded', ?6, NULL, ?7, last_study_at
         FROM sessions WHERE id = ?1",
        params![s.id, second, at, idle2, dis2, now, device],
    )?;
    let runs: Vec<(String, i64, i64, Option<String>)> = {
        let mut st = tx.prepare(
            "SELECT id, started_at, ended_at, ended_by FROM runs WHERE session_id = ?1
             ORDER BY started_at, id",
        )?;
        st.query_map([&s.id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?
        .collect::<rusqlite::Result<_>>()?
    };
    let (mut first_ms, mut longest1, mut longest2) = (0, 0, 0);
    for (id, start, end, by) in runs {
        if end <= at {
            first_ms += end - start;
            longest1 = longest1.max(end - start);
        } else if start >= at {
            tx.execute(
                "UPDATE runs SET session_id = ?2 WHERE id = ?1",
                params![id, second],
            )?;
            longest2 = longest2.max(end - start);
        } else {
            tx.execute(
                "UPDATE runs SET ended_at = ?2, ended_by = ?3 WHERE id = ?1",
                params![id, at, ended_by::SPLIT],
            )?;
            tx.execute(
                "INSERT INTO runs (id, session_id, started_at, ended_at, ended_by) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![new_id(), second, at, end, by],
            )?;
            first_ms += at - start;
            longest1 = longest1.max(at - start);
            longest2 = longest2.max(end - at);
        }
    }
    let focused1 = (first_ms / 1000).clamp(0, s.focused_s);
    let focused2 = s.focused_s - focused1;
    let status = |f: i64| {
        if growth::counted(f) {
            "inbox"
        } else {
            "discarded"
        }
    };
    tx.execute(
        "UPDATE sessions SET ended_at = ?2, focused_s = ?3, idle_s = ?4, distracted_s = ?5,
           longest_run_s = ?6, status = ?7, updated_at = ?8, device_id = ?9
         WHERE id = ?1",
        params![
            s.id,
            at,
            focused1,
            idle1,
            dis1,
            longest1 / 1000,
            status(focused1),
            now,
            device
        ],
    )?;
    tx.execute(
        "UPDATE sessions SET focused_s = ?2, longest_run_s = ?3, status = ?4 WHERE id = ?1",
        params![second, focused2, longest2 / 1000, status(focused2)],
    )?;
    Ok(())
}

impl Db {
    // ---- events ----

    /// The events queued since the last call, oldest first.
    pub fn take_events(&mut self) -> Vec<Event> {
        std::mem::take(&mut self.events)
    }

    /// Queues an event for the sink.
    pub fn queue(&mut self, event: Event) {
        self.events.push(event);
    }

    fn push_sample(&mut self, class: &Class, source: Source) {
        self.events.push(Event::Sample(SampleEvent {
            state: class.state,
            subject_id: class.subject_id.clone(),
            rule_id: class.rule_id.clone(),
            source,
        }));
    }

    pub(super) fn push_lockin(&mut self, show: bool, s: &Showing, at: i64) -> Result<()> {
        let today = self.today(at)?;
        self.events.push(Event::Lockin(LockinEvent {
            show,
            block_id: s.block_id.clone(),
            label: s.label.clone(),
            goal_left_s: (today.goal_s - today.focused_s).max(0),
        }));
        Ok(())
    }

    /// Queues `tilth://inbox` when the inbox no longer holds `before` sessions.
    pub(super) fn inbox_changed(&mut self, before: i64) -> Result<()> {
        let count = self.inbox_count()?;
        if count != before {
            self.events.push(Event::Inbox(InboxCount { count }));
        }
        Ok(())
    }

    // ---- settings ----

    fn switch_on(&self, key: &str) -> Result<bool> {
        let value: Option<String> = self
            .conn
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| {
                r.get(0)
            })
            .optional()?;
        Ok(value.as_deref() != Some("0"))
    }

    /// The setting `tracker.on` (default on).
    pub fn tracker_on(&self) -> Result<bool> {
        self.switch_on(TRACKER_KEY)
    }

    /// The setting `lockin.on` (default on).
    pub fn lockin_on(&self) -> Result<bool> {
        self.switch_on(LOCKIN_KEY)
    }

    /// The idle limit in seconds: `idle.s`, else 120.
    pub fn idle_limit_s(&self) -> Result<i64> {
        let value: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                [IDLE_KEY],
                |r| r.get(0),
            )
            .optional()?;
        Ok(value
            .as_deref()
            .and_then(parse_idle)
            .unwrap_or(IDLE_DEFAULT_S))
    }

    /// Whether the system gives the tracker a foreground window. Set by the OS layer; false
    /// until it says so.
    pub fn set_tracker_available(&mut self, available: bool) {
        if self.tracker_available != available {
            self.tracker_available = available;
            self.queue(Event::TrackerSeen);
        }
    }

    pub fn tracker_available(&self) -> bool {
        self.tracker_available
    }

    /// Whether macOS lets Tilth read window titles; None (at first, and on other systems) where
    /// nobody has to be asked. Set by the OS layer. Queues `TrackerSeen` when it changes.
    pub fn set_titles_readable(&mut self, readable: Option<bool>) {
        let was = std::mem::replace(&mut self.titles_readable, readable);
        if was.is_some() && was != readable {
            self.queue(Event::TrackerSeen);
        }
    }

    /// `Tracker::titles`. The first time macOS lets them be read, that is noted (`TITLES_KEY`).
    pub(super) fn titles(&self, now: i64) -> Result<Titles> {
        let had: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                [TITLES_KEY],
                |r| r.get(0),
            )
            .optional()?;
        let had = had.as_deref() == Some("1");
        if self.titles_readable == Some(true) && !had {
            self.conn.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, '1', ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                params![TITLES_KEY, now],
            )?;
        }
        Ok(Titles::of(self.titles_readable, had))
    }

    /// Whether samples count: the tracker on and available.
    pub fn tracking(&self) -> Result<bool> {
        Ok(self.tracker_available && self.tracker_on()?)
    }

    // ---- rules ----

    /// Live rules in rule order.
    pub fn list_rules(&self) -> Result<Vec<Rule>> {
        let sql =
            format!("SELECT {RULE_COLUMNS} FROM rules WHERE deleted_at IS NULL ORDER BY sort, id");
        let mut st = self.conn.prepare(&sql)?;
        let rows = st
            .query_map([], rule_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub(super) fn trashed_rules(&self) -> Result<Vec<Rule>> {
        let sql = format!(
            "SELECT {RULE_COLUMNS} FROM rules WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, id"
        );
        let mut st = self.conn.prepare(&sql)?;
        let rows = st
            .query_map([], rule_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    fn rule(&self, id: &str) -> Result<Rule> {
        let sql = format!("SELECT {RULE_COLUMNS} FROM rules WHERE id = ?1");
        self.conn
            .query_row(&sql, [id], rule_row)
            .optional()?
            .ok_or_else(|| DbError(GONE_RULE.to_string()))
    }

    pub fn create_rule(&mut self, input: &RuleInput, now: i64) -> Result<Rule> {
        let cleaned = clean_rule(
            &input.kind,
            &input.match_on,
            &input.pattern,
            &input.label,
            input.flag.as_deref(),
        )?;
        let tx = self.conn.transaction()?;
        let subject = rule_subject(&tx, cleaned.0, input.subject_id.as_deref())?;
        let sort = next_rule_sort(&tx)?;
        let id = insert_rule(
            &tx,
            &self.device_id,
            &cleaned,
            subject.as_deref(),
            input.enabled.unwrap_or(true),
            sort,
            now,
        )?;
        tx.commit()?;
        self.rule(&id)
    }

    /// Changes a live rule. The rule as patched is checked whole, as `create_rule` checks one.
    pub fn update_rule(&mut self, id: &str, patch: &RulePatch, now: i64) -> Result<Rule> {
        let current = self.rule(id)?;
        if current.deleted_at.is_some() {
            return fail(GONE_RULE);
        }
        let flag = match &patch.flag {
            Some(f) => f.clone(),
            None => current.flag.map(|f| f.as_str().to_string()),
        };
        let cleaned = clean_rule(
            patch.kind.as_deref().unwrap_or(current.kind.as_str()),
            patch
                .match_on
                .as_deref()
                .unwrap_or(current.match_on.as_str()),
            patch.pattern.as_deref().unwrap_or(&current.pattern),
            patch.label.as_deref().unwrap_or(&current.label),
            flag.as_deref(),
        )?;
        let subject = match &patch.subject_id {
            Some(s) => s.clone(),
            None => current.subject_id.clone(),
        };
        let enabled = patch.enabled.unwrap_or(current.enabled);
        let tx = self.conn.transaction()?;
        let subject = rule_subject(&tx, cleaned.0, subject.as_deref())?;
        let (kind, match_on, pattern, label, flag) = &cleaned;
        tx.execute(
            "UPDATE rules SET kind = ?2, match_on = ?3, pattern = ?4, label = ?5, subject_id = ?6,
               enabled = ?7, flag = ?8, updated_at = ?9, device_id = ?10
             WHERE id = ?1",
            params![
                id,
                kind.as_str(),
                match_on.as_str(),
                pattern,
                label,
                subject,
                enabled as i64,
                flag.map(Flag::as_str),
                now,
                self.device_id
            ],
        )?;
        tx.commit()?;
        self.rule(id)
    }

    /// Soft-deletes a rule.
    pub fn delete_rule(&mut self, id: &str, now: i64) -> Result<()> {
        let n = self.conn.execute(
            "UPDATE rules SET deleted_at = ?2, updated_at = ?2, device_id = ?3
             WHERE id = ?1 AND deleted_at IS NULL",
            params![id, now, self.device_id],
        )?;
        if n == 0 {
            return fail(GONE_RULE);
        }
        Ok(())
    }

    /// Puts `ids` first, in order, and the other live rules after them as they were.
    pub fn reorder_rules(&mut self, ids: &[String], now: i64) -> Result<()> {
        self.reorder(Kind::Rule, ids, None, now)
    }

    /// The rules, idle limit and session kind samples are classed against now.
    pub fn classifier(&self) -> Result<Classifier> {
        let mut st = self.conn.prepare(
            "SELECT id, kind, match_on, pattern, subject_id, enabled, flag, sort FROM rules
             WHERE deleted_at IS NULL",
        )?;
        let rows: Vec<RuleRow> = st
            .query_map([], |r| {
                let kind: Option<String> = r.get(1)?;
                let match_on: Option<String> = r.get(2)?;
                let flag: Option<String> = r.get(6)?;
                Ok((
                    kind.as_deref().and_then(RuleKind::parse),
                    match_on.as_deref().and_then(MatchOn::parse),
                    RuleRow {
                        id: r.get(0)?,
                        kind: RuleKind::Allow,
                        match_on: MatchOn::Title,
                        pattern: r.get(3)?,
                        subject_id: r.get(4)?,
                        enabled: r.get::<_, i64>(5)? != 0,
                        flag: flag.as_deref().and_then(Flag::parse),
                        sort: r.get(7)?,
                        deleted: false,
                    },
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .into_iter()
            .filter_map(|(kind, match_on, row)| {
                Some(RuleRow {
                    kind: kind?,
                    match_on: match_on?,
                    ..row
                })
            })
            .collect();
        let mut st = self
            .conn
            .prepare("SELECT id FROM subjects WHERE deleted_at IS NULL AND archived = 0")?;
        let live: HashSet<String> = st
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let rules: Vec<ClassRule> = classify::usable(&rows, &live);
        Ok(Classifier {
            rules,
            idle_limit_s: self.idle_limit_s()?,
            manual_open: open_session_tx(&self.conn)?.is_some_and(|s| s.source == Source::Manual),
        })
    }

    // ---- the tracker ----

    /// What drives the open session, from its memory (picked up first if missing). None when
    /// no session is open.
    pub fn drive(&mut self, now: i64) -> Result<Option<(String, Drive)>> {
        let Some(open) = self.ensure_live(now)? else {
            return Ok(None);
        };
        let live = self.live.as_ref().filter(|l| l.id == open.id);
        Ok(live.map(|l| {
            let drive = match (l.engine.source, l.sampled) {
                (Source::Auto, _) => Drive::Auto,
                (Source::Manual, true) => Drive::Samples,
                (Source::Manual, false) => Drive::Clock,
            };
            (l.id.clone(), drive)
        }))
    }

    /// Hands the open manual session from samples to the clock (the tracker went off or
    /// away): its samples so far were saved by the caller; a lock-in appearance closes as
    /// ignored. Its open run goes on with the clock's time.
    pub fn to_clock(&mut self, now: i64) -> Result<()> {
        let Some(mut live) = self.live.clone() else {
            return Ok(());
        };
        if live.engine.source != Source::Manual || !live.sampled {
            return Ok(());
        }
        let tx = self.conn.transaction()?;
        let hidden = hide_lock_tx(&tx, &mut live, "ignored", None)?;
        tx.commit()?;
        live.sampled = false;
        live.front = None;
        // Without samples there is no last sample's class (types.ts: null without the tracker).
        live.engine.state = None;
        self.live = Some(live);
        if let Some(show) = hidden {
            self.push_lockin(false, &show, now)?;
        }
        Ok(())
    }

    /// Hands the open manual session from the clock to samples (the tracker came on): the
    /// clock's time up to `now` was ticked by the caller; the first sample covers 0, as a
    /// session's first sample does, and sets the origin.
    pub fn to_samples(&mut self, _now: i64) {
        if let Some(live) = self.live.as_mut()
            && live.engine.source == Source::Manual
            && !live.sampled
        {
            live.sampled = true;
            live.engine.last_at = None;
        }
    }

    /// Applies one classed sample taken at `at` (see the module notes). Queues `tilth://sample`
    /// (while a session is open, or when this one opens one), `tilth://lockin` and
    /// `tilth://inbox`.
    pub fn apply_sample(&mut self, class: &Class, at: i64) -> Result<()> {
        if !self.tracking()? {
            return Ok(());
        }
        let mut open = self.ensure_live(at)?;
        let before = self.inbox_count()?;
        if let Some(row) = open.as_ref().filter(|s| s.source == Source::Auto)
            && self
                .live
                .as_ref()
                .is_some_and(|l| l.engine.due_to_close(at))
        {
            let mut live = self.live.clone();
            let tx = self.conn.transaction()?;
            close_auto_tx(
                &tx,
                &self.device_id,
                row,
                live.as_mut(),
                ended_by::CLOSE,
                at,
            )?;
            tx.commit()?;
            self.live = None;
            open = None;
        }
        match open {
            Some(s) if s.source == Source::Manual => self.sample_manual(class, at)?,
            Some(_) => self.sample_auto(class, at)?,
            None if class.state == classify::State::Study => self.open_auto(class, at)?,
            None => {}
        }
        self.inbox_changed(before)
    }

    fn sample_manual(&mut self, class: &Class, at: i64) -> Result<()> {
        let Some(mut live) = self.live.clone() else {
            return Ok(());
        };
        if !live.sampled {
            return Ok(());
        }
        let lockin_on = self.lockin_on()?;
        let changes = live.engine.apply(class, at);
        // What is in front as far as lock-in goes: an IDLE sample does not say, so the rule of the
        // DISTRACT sample before it stands.
        match class.state {
            classify::State::Distract => live.front = class.rule_id.clone(),
            classify::State::Idle => {}
            _ => live.front = None,
        }
        let tx = self.conn.transaction()?;
        write_runs(&tx, &mut live, &changes)?;
        // The blocked app left the front (a STUDY or NEUTRAL sample): the appearance goes. While
        // one shows, a DISTRACT sample starts nothing new, whatever its rule (the contract's
        // "while showing, nothing new"; the twin does the same).
        let mut hidden = None;
        if live.lock.is_some() && (live.front.is_none() || !lockin_on) {
            hidden = hide_lock_tx(&tx, &mut live, "ignored", None)?;
        }
        let mut shown = None;
        if live.lock.is_none()
            && lockin_on
            && let Some(rule) = &live.front
            && self.quiet.get(rule).is_none_or(|until| at >= *until)
        {
            let label: String = tx
                .query_row("SELECT label FROM rules WHERE id = ?1", [rule], |r| {
                    r.get(0)
                })
                .optional()?
                .unwrap_or_default();
            let block_id = new_id();
            tx.execute(
                "INSERT INTO blocks (id, session_id, rule_id, at, response, device_id)
                 VALUES (?1, ?2, ?3, ?4, NULL, ?5)",
                params![block_id, live.id, rule, at, self.device_id],
            )?;
            let show = Showing {
                block_id,
                rule_id: rule.clone(),
                label,
            };
            live.lock = Some(show.clone());
            shown = Some(show);
        }
        tx.commit()?;
        self.live = Some(live);
        self.push_sample(class, Source::Manual);
        if let Some(show) = hidden {
            self.push_lockin(false, &show, at)?;
        }
        if let Some(show) = shown {
            self.push_lockin(true, &show, at)?;
        }
        Ok(())
    }

    fn sample_auto(&mut self, class: &Class, at: i64) -> Result<()> {
        let Some(mut live) = self.live.clone() else {
            return Ok(());
        };
        let changes = live.engine.apply(class, at);
        if !changes.is_empty() {
            let tx = self.conn.transaction()?;
            write_runs(&tx, &mut live, &changes)?;
            persist_auto_tx(&tx, &self.device_id, &live, at)?;
            tx.commit()?;
        }
        self.live = Some(live);
        self.push_sample(class, Source::Auto);
        Ok(())
    }

    fn open_auto(&mut self, class: &Class, at: i64) -> Result<()> {
        let id = new_id();
        let mut live = LiveSession::new(&id, Source::Auto, at, true);
        let changes = live.engine.apply(class, at);
        let tx = self.conn.transaction()?;
        let inserted = tx.execute(
            "INSERT INTO sessions (id, subject_id, source, started_at, ended_at, status, updated_at, deleted_at,
               device_id, last_study_at)
             VALUES (?1, ?2, 'auto', ?3, NULL, 'open', ?3, NULL, ?4, ?3)",
            params![id, class.subject_id, at, self.device_id],
        );
        // Another process opened a session first: this sample is dropped.
        if let Err(rusqlite::Error::SqliteFailure(e, _)) = &inserted
            && e.code == rusqlite::ErrorCode::ConstraintViolation
        {
            return Ok(());
        }
        inserted?;
        write_runs(&tx, &mut live, &changes)?;
        persist_auto_tx(&tx, &self.device_id, &live, at)?;
        tx.commit()?;
        self.live = Some(live);
        self.credit = None;
        self.push_sample(class, Source::Auto);
        Ok(())
    }

    /// The 60 s save of a session driven by samples (spec 3.1). A manual one: its focus since
    /// the last save is credited (`tilth://tick`, and the goal it reached). An auto one: closed
    /// if 5 minutes have passed since its last STUDY sample, else its row and open run saved.
    /// None for an auto session, a clock-driven one (the clock ticks it) or none open.
    pub fn save(&mut self, now: i64) -> Result<Option<(Tick, Option<GoalReached>)>> {
        let Some(open) = self.ensure_live(now)? else {
            return Ok(None);
        };
        let Some(mut live) = self.live.clone() else {
            return Ok(None);
        };
        match open.source {
            Source::Manual if live.sampled => {
                let done = self.credit_open(Feed::Samples, now)?;
                Ok(Some((done.tick, done.goal)))
            }
            Source::Manual => Ok(None),
            Source::Auto => {
                let before = self.inbox_count()?;
                let closing = live.engine.due_to_close(now);
                let tx = self.conn.transaction()?;
                if closing {
                    close_auto_tx(
                        &tx,
                        &self.device_id,
                        &open,
                        Some(&mut live),
                        ended_by::CLOSE,
                        now,
                    )?;
                } else {
                    persist_auto_tx(&tx, &self.device_id, &live, now)?;
                }
                tx.commit()?;
                self.live = if closing { None } else { Some(live) };
                self.inbox_changed(before)?;
                Ok(None)
            }
        }
    }

    /// Stop with an auto session open: it closes as it would on its own ('stop').
    pub(super) fn stop_auto(
        &mut self,
        open: &Session,
        now: i64,
    ) -> Result<(StopResult, Tick, Option<GoalReached>)> {
        let before = self.inbox_count()?;
        let mut live = self.live.clone().filter(|l| l.id == open.id);
        let tx = self.conn.transaction()?;
        let (session, inbox) = close_auto_tx(
            &tx,
            &self.device_id,
            open,
            live.as_mut(),
            ended_by::STOP,
            now,
        )?;
        let (_, total) = Db::ensure_tree(&tx, &self.device_id, None, now)?;
        tx.commit()?;
        self.live = None;
        self.inbox_changed(before)?;
        let tick = Tick {
            subject_id: session.subject_id.clone().unwrap_or_default(),
            points_delta: 0,
            total_points: total,
            focused_s: session.focused_s,
        };
        Ok((
            StopResult {
                session,
                counted: inbox,
                planted: None,
            },
            tick,
            None,
        ))
    }

    /// The answer to the lock-in overlay at `at`: "back" (Back to work) or "allow5" (Allow 5
    /// min). Hides it and quiets its rule (10 s, or 5 minutes).
    pub fn lockin_respond(&mut self, action: &str, at: i64) -> Result<()> {
        let quiet_ms = match action {
            "back" => BACK_QUIET_MS,
            "allow5" => ALLOW5_QUIET_MS,
            _ => return fail(BAD_ACTION),
        };
        let Some(mut live) = self.live.clone().filter(|l| l.lock.is_some()) else {
            return fail(NOT_SHOWING);
        };
        let tx = self.conn.transaction()?;
        let hidden = hide_lock_tx(&tx, &mut live, action, Some(at))?;
        tx.commit()?;
        self.live = Some(live);
        if let Some(show) = hidden {
            self.quiet.insert(show.rule_id.clone(), at + quiet_ms);
            self.push_lockin(false, &show, at)?;
        }
        Ok(())
    }

    /// The lock-in appearance showing, if any, as `tilth://lockin` would carry it.
    pub fn lockin_showing(&self, now: i64) -> Result<Option<LockinEvent>> {
        let Some(show) = self.live.as_ref().and_then(|l| l.lock.as_ref()) else {
            return Ok(None);
        };
        let today = self.today(now)?;
        Ok(Some(LockinEvent {
            show: true,
            block_id: show.block_id.clone(),
            label: show.label.clone(),
            goal_left_s: (today.goal_s - today.focused_s).max(0),
        }))
    }

    // ---- the inbox ----

    pub fn inbox_count(&self) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM sessions WHERE status = 'inbox' AND deleted_at IS NULL",
            [],
            |r| r.get(0),
        )?)
    }

    /// The sessions in the Review inbox, oldest first.
    pub fn list_inbox(&self) -> Result<Vec<InboxSession>> {
        let mut st = self.conn.prepare(
            "SELECT id, subject_id, started_at, COALESCE(ended_at, started_at), focused_s, idle_s,
               distracted_s, longest_run_s
             FROM sessions WHERE status = 'inbox' AND deleted_at IS NULL ORDER BY started_at, id",
        )?;
        let mut rows = st
            .query_map([], inbox_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for s in &mut rows {
            s.runs = spans_of(&self.conn, &s.id)?
                .iter()
                .filter(|r| r.ended_at > r.started_at)
                .map(|r| (r.started_at, r.ended_at))
                .collect();
        }
        Ok(rows)
    }

    /// Plants, reassigns, splits or discards an inbox session (spec 2.7): `action` is "plant"
    /// (`subjectId` needed unless the session's own is live and not archived), "reassign"
    /// (`subjectId` needed), "split" (`splitAt`, Unix ms, strictly inside it) or "discard".
    /// Queues `tilth://planted`, `tilth://goal` (today only) and `tilth://inbox`.
    pub fn resolve_inbox(
        &mut self,
        id: &str,
        action: &str,
        subject_id: Option<&str>,
        split_at: Option<i64>,
        now: i64,
    ) -> Result<Resolved> {
        if !matches!(action, "plant" | "reassign" | "split" | "discard") {
            return fail(BAD_ACTION);
        }
        let before = self.inbox_count()?;
        let tx = self.conn.transaction()?;
        let session = tx
            .query_row(
                "SELECT id, subject_id, started_at, COALESCE(ended_at, started_at), focused_s, idle_s,
                   distracted_s, longest_run_s
                 FROM sessions WHERE id = ?1 AND status = 'inbox' AND deleted_at IS NULL",
                [id],
                inbox_row,
            )
            .optional()?;
        let Some(session) = session else {
            return fail(NOT_IN_INBOX);
        };
        let mut planted = None;
        let mut goal = None;
        let mut by_day = Vec::new();
        match action {
            "plant" => {
                let subject = inbox_subject(&tx, subject_id, session.subject_id.as_deref())?;
                (planted, goal, by_day) = plant_inbox_tx(
                    &tx,
                    &self.device_id,
                    &*self.date_of,
                    &session,
                    &subject,
                    now,
                )?;
            }
            "reassign" => {
                if subject_id.is_none() {
                    return fail(PICK_SUBJECT);
                }
                let subject = inbox_subject(&tx, subject_id, None)?;
                tx.execute(
                    "UPDATE sessions SET subject_id = ?2, updated_at = ?3, device_id = ?4 WHERE id = ?1",
                    params![id, subject, now, self.device_id],
                )?;
            }
            "split" => {
                let Some(at) = split_at else {
                    return fail(SPLIT_OUTSIDE);
                };
                split_tx(&tx, &self.device_id, &session, at, now)?;
            }
            _ => {
                tx.execute(
                    "UPDATE sessions SET status = 'discarded', updated_at = ?2, device_id = ?3 WHERE id = ?1",
                    params![id, now, self.device_id],
                )?;
            }
        }
        tx.commit()?;
        // The open manual session weighs its minutes against the other sessions' time on each
        // day it holds; what was just planted on such a day is other sessions' time too.
        if let Some(credit) = self.credit.as_mut() {
            for (day, secs) in by_day {
                if let Some(share) = credit.days.get_mut(&day) {
                    share.other_s += secs;
                }
            }
        }
        if let Some(p) = &planted {
            self.events.push(Event::Planted(p.clone()));
        }
        if let Some(g) = goal {
            self.events.push(Event::Goal(g));
        }
        self.inbox_changed(before)?;
        Ok(Resolved {
            planted,
            sessions: self.list_inbox()?,
        })
    }
}

fn inbox_row(r: &Row<'_>) -> rusqlite::Result<InboxSession> {
    Ok(InboxSession {
        id: r.get(0)?,
        subject_id: r.get(1)?,
        started_at: r.get(2)?,
        ended_at: r.get(3)?,
        focused_s: r.get(4)?,
        idle_s: r.get(5)?,
        distracted_s: r.get(6)?,
        longest_run_s: r.get(7)?,
        // Filled in by `list_inbox`, the only caller that shows them.
        runs: Vec::new(),
    })
}
