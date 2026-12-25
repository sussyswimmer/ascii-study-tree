//! Notifications (CLAUDE.md 2.8 "Notifications"): what they say and whether one goes out. The
//! decisions are pure; `send` hands one to the system.
//!
//! Rules:
//! - Plant, goal and a lucky visitor's coming go out only while the main window is hidden or not in front, since otherwise
//!   the garden says it itself. A visitor's goes by the plant switch: it is about plants.
//! - Streak at risk goes out once a day, at the first look from 20:00 (local) that finds a
//!   streak of at least 1 and a goal today that is not met. The day is then spent, sent or not:
//!   in quiet hours nothing is sent, and nothing is saved up for later.
//! - No notification names an app, a site, a window title or a subject.

use chrono::NaiveDate;
use tauri::AppHandle;
#[cfg(not(target_os = "macos"))]
use tauri_plugin_notification::NotificationExt;

use crate::plants::{self, Rarity};
use crate::streak;

pub const PLANT_KEY: &str = "notify.plant";
pub const GOAL_KEY: &str = "notify.goal";
pub const STREAK_KEY: &str = "notify.streak";
pub const QUIET_KEY: &str = "notify.quiet";
pub const QUIET_DEFAULT: &str = "22:00-08:00";
pub const BAD_QUIET: &str = "Quiet hours are two different times, such as 22:00-08:00.";

/// Streak at risk goes out from this minute of the day (20:00).
const RISK_FROM: u32 = 20 * 60;

pub const GOAL_TEXT: &str = "Today's goal is met.";

/// Where Tilth went when its window was closed: a Mac has a menu bar and no tray.
pub fn hidden_text(mac: bool) -> &'static str {
    if mac {
        "Tilth is still running in the menu bar."
    } else {
        "Tilth is still running in the tray."
    }
}

/// Minutes of the day, from the first up to but not including the second; past midnight when the
/// first is later.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Quiet {
    from: u32,
    to: u32,
}

/// "HH:MM" as minutes of the day.
fn minutes(text: &str) -> Option<u32> {
    let (h, m) = text.split_once(':')?;
    let two = |s: &str| {
        (s.len() == 2 && s.bytes().all(|b| b.is_ascii_digit())).then(|| s.parse::<u32>().ok())?
    };
    let (h, m) = (two(h)?, two(m)?);
    (h < 24 && m < 60).then_some(h * 60 + m)
}

/// Reads `HH:MM-HH:MM`. Two equal times are refused: they could mean all day or never.
pub fn parse_quiet(text: &str) -> Option<Quiet> {
    let (from, to) = text.split_once('-')?;
    let (from, to) = (minutes(from)?, minutes(to)?);
    (from != to).then_some(Quiet { from, to })
}

impl Quiet {
    pub fn covers(self, minute: u32) -> bool {
        if self.from < self.to {
            (self.from..self.to).contains(&minute)
        } else {
            minute >= self.from || minute < self.to
        }
    }
}

/// Which notifications are on, and the quiet hours.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Prefs {
    pub plant: bool,
    pub goal: bool,
    pub streak: bool,
    pub quiet: Option<Quiet>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Plant,
    Goal,
    /// A lucky visitor has come (spec 2.15).
    Visitor,
    /// The first time the main window is closed to the tray.
    Hidden,
}

impl Prefs {
    pub fn is_quiet(&self, minute: u32) -> bool {
        self.quiet.is_some_and(|q| q.covers(minute))
    }

    /// Whether a notification goes out at `minute` of the local day.
    pub fn allows(&self, kind: Kind, minute: u32, in_front: bool) -> bool {
        let wanted = match kind {
            Kind::Plant | Kind::Visitor => self.plant && !in_front,
            Kind::Goal => self.goal && !in_front,
            Kind::Hidden => true,
        };
        wanted && !self.is_quiet(minute)
    }

    /// Whether to look at the streak now: from 20:00, once for `today`, while it is wanted.
    pub fn risk_time(&self, minute: u32, today: NaiveDate, spent: Option<&str>) -> bool {
        self.streak && minute >= RISK_FROM && spent != Some(streak::date_key(today).as_str())
    }
}

/// "Streak at risk", when the streak would end with today as it stands.
pub fn risk_text(focused_s: i64, goal_s: i64, streak: i64, freeze_left: i64) -> Option<String> {
    if streak < 1 || goal_s <= 0 || focused_s >= goal_s {
        return None;
    }
    // Rounded up, so any time left never reads 0:00.
    let left = (goal_s - focused_s + 59) / 60;
    let mut text = format!(
        "{}:{:02} left today to keep your {streak}-day streak.",
        left / 60,
        left % 60
    );
    if freeze_left > 0 {
        text.push_str(" Your weekly freeze will cover a miss.");
    }
    Some(text)
}

/// "Planted a clover.", or for the first of a species "New species: Moonflower. Rare." The same
/// words as the garden's own note (`plantNote` in src/ui/shell-rules.ts).
pub fn plant_text(species: &str, rarity: Rarity, is_new: bool) -> String {
    let name = plants::species_catalog()
        .species
        .iter()
        .find(|s| s.id == species)
        .map_or_else(|| species.replace(['-', '_'], " "), |s| s.name.clone());
    if is_new {
        format!(
            "New species: {}. {}.",
            capital(&name),
            capital(rarity.as_str())
        )
    } else {
        let name = name.to_lowercase();
        let a = if name.starts_with(['a', 'e', 'i', 'o', 'u']) {
            "an"
        } else {
            "a"
        };
        format!("Planted {a} {name}.")
    }
}

fn capital(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// Hands a notification to the system (`appkit::notify` says why a Mac has its own way).
#[cfg(target_os = "macos")]
pub fn send(app: &AppHandle, text: &str) {
    if let Err(e) = crate::appkit::notify(app, "Tilth", text) {
        eprintln!("tilth: a notification was not sent: {e}");
    }
}

/// Runs `open` when a notification is clicked. Main thread.
#[cfg(target_os = "macos")]
pub fn on_click(app: &AppHandle, open: fn(&AppHandle)) {
    crate::appkit::on_notification_click(app, open);
}

/// Hands a notification to the system. Never on the main thread: on Linux it may first open the
/// session bus.
#[cfg(not(target_os = "macos"))]
pub fn send(app: &AppHandle, text: &str) {
    let sent = app
        .notification()
        .builder()
        .title("Tilth")
        .body(text)
        .show();
    if let Err(e) = sent {
        eprintln!("tilth: a notification was not sent: {e}");
    }
}

/// Runs `open` when a notification is clicked. The system reports it on a thread of its own.
#[cfg(not(target_os = "macos"))]
pub fn on_click(app: &AppHandle, open: fn(&AppHandle)) {
    let to = app.clone();
    let listened = app.notification().on_action(move |action| {
        if action.action_id() == "tap" {
            let app = to.clone();
            let _ = to.run_on_main_thread(move || open(&app));
        }
    });
    if let Err(e) = listened {
        eprintln!("tilth: a click on a notification will not open the garden: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: Prefs = Prefs {
        plant: true,
        goal: true,
        streak: true,
        quiet: None,
    };

    fn quiet(text: &str) -> Prefs {
        Prefs {
            quiet: Some(parse_quiet(text).unwrap()),
            ..ALL
        }
    }

    #[test]
    fn quiet_hours_are_two_different_times() {
        for good in ["22:00-08:00", "00:00-23:59", "12:30-12:31"] {
            assert!(parse_quiet(good).is_some(), "{good}");
        }
        for bad in [
            "",
            "22:00",
            "22:00-",
            "-08:00",
            "22:00-22:00",
            "24:00-08:00",
            "22:60-08:00",
            "9:00-17:00",
            "22:00-08:00-09:00",
            "22:00 - 08:00",
            "+2:00-08:00",
            "22-08",
        ] {
            assert!(parse_quiet(bad).is_none(), "{bad:?}");
        }
    }

    #[test]
    fn quiet_hours_may_run_past_midnight() {
        let night = parse_quiet("22:00-08:00").unwrap();
        assert!(night.covers(22 * 60));
        assert!(night.covers(23 * 60 + 59));
        assert!(night.covers(0));
        assert!(night.covers(7 * 60 + 59));
        assert!(!night.covers(8 * 60));
        assert!(!night.covers(21 * 60 + 59));
        let day = parse_quiet("09:00-17:00").unwrap();
        assert!(day.covers(9 * 60));
        assert!(!day.covers(17 * 60));
        assert!(!day.covers(0));
    }

    #[test]
    fn plant_and_goal_wait_for_the_garden_to_be_out_of_sight() {
        for kind in [Kind::Plant, Kind::Goal, Kind::Visitor] {
            assert!(ALL.allows(kind, 600, false));
            assert!(!ALL.allows(kind, 600, true));
            assert!(!quiet("09:00-11:00").allows(kind, 600, false));
            assert!(quiet("09:00-10:00").allows(kind, 600, false));
        }
        assert!(
            !Prefs {
                plant: false,
                ..ALL
            }
            .allows(Kind::Plant, 600, false)
        );
        assert!(!Prefs { goal: false, ..ALL }.allows(Kind::Goal, 600, false));
        // The note about the tray follows a close, whatever is in front, but not in quiet hours.
        assert!(ALL.allows(Kind::Hidden, 600, true));
        assert!(!quiet("09:00-11:00").allows(Kind::Hidden, 600, false));
    }

    #[test]
    fn the_streak_is_looked_at_once_a_day_from_eight() {
        let day = NaiveDate::from_ymd_opt(2026, 12, 23).unwrap();
        assert!(!ALL.risk_time(19 * 60 + 59, day, None));
        assert!(ALL.risk_time(20 * 60, day, None));
        assert!(ALL.risk_time(23 * 60 + 59, day, Some("2026-12-22")));
        assert!(!ALL.risk_time(21 * 60, day, Some("2026-12-23")));
        let off = Prefs {
            streak: false,
            ..ALL
        };
        assert!(!off.risk_time(21 * 60, day, None));
    }

    #[test]
    fn the_streak_is_at_risk_only_with_a_goal_unmet() {
        assert_eq!(
            risk_text(48 * 60, 120 * 60, 6, 0).as_deref(),
            Some("1:12 left today to keep your 6-day streak.")
        );
        assert_eq!(
            risk_text(3599, 3600, 1, 1).as_deref(),
            Some(
                "0:01 left today to keep your 1-day streak. Your weekly freeze will cover a miss."
            )
        );
        assert_eq!(risk_text(0, 7200, 0, 1), None, "no streak");
        assert_eq!(risk_text(0, 0, 5, 1), None, "a rest day");
        assert_eq!(risk_text(7200, 7200, 5, 1), None, "met");
    }

    #[test]
    fn a_plant_is_told_as_the_garden_tells_it() {
        assert_eq!(
            plant_text("clover", Rarity::Common, false),
            "Planted a clover."
        );
        assert_eq!(
            plant_text("moonflower", Rarity::Rare, true),
            "New species: Moonflower. Rare."
        );
        let of = |name: &str| {
            plants::species_catalog()
                .species
                .iter()
                .find(|s| s.name.to_lowercase() == name)
                .unwrap()
        };
        let orchid = of("aurora orchid");
        assert_eq!(
            plant_text(&orchid.id, orchid.rarity, false),
            "Planted an aurora orchid."
        );
        let tuft = of("grass tuft");
        assert_eq!(
            plant_text(&tuft.id, tuft.rarity, true),
            "New species: Grass tuft. Common."
        );
    }
}
