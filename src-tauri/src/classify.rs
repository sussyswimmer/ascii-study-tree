//! Rule matching for the tracker (CLAUDE.md 2.7 "How P5 detects"). Pure: no I/O, no clock.
//! Its TypeScript twin is `src/state/classify.ts`; both are held to `scripts/fixtures/p5-classify.json`.
//!
//! Rules `[DEFAULT, 2026-12-21]`:
//! - A pattern is alternatives separated by `|`. Each is trimmed of Unicode White_Space (the
//!   twin trims with `/^\p{White_Space}+|\p{White_Space}+$/gu`, not `String.prototype.trim`,
//!   which also trims U+FEFF), then lowercased; empty ones are dropped. A pattern with none never
//!   matches. An alternative matches when it is a substring of the lowercased text. No regular
//!   expressions.
//! - Sites (title rules of every kind, `title_matches`): an alternative that begins with a dash and
//!   a space names a site ("- YouTube"). A hyphen, an en dash and an em dash before a space are
//!   then the same in it and in the title, so "Personal — YouTube" (a Safari profile's window)
//!   holds "- YouTube". It also matches the site's own home page, whose title begins with the
//!   name: the title's first part, which is what is left of it up to the first spaced dash or
//!   spaced bar once a leading counter ("(3) ", "(99+) ") and Edge's trailing "and 3 more pages"
//!   are taken off, is exactly the name ("(3) YouTube - Google Chrome", "Discord | Friends"). So
//!   "YouTube essay plan - Google Docs" is no page of YouTube's, and neither is "youtube - Google
//!   Search": a Google page, a search or Wikipedia right after the name is another site. After a
//!   Safari profile's name the counter stands behind an em dash: when what follows the title's first spaced em dash begins
//!   with one, its first part may be the name too ("Personal — (3) YouTube").
//! - The end of a page's title (title rules of every kind): an alternative that begins with a slash
//!   and a space ("/ X") matches only where the page's title ends, since that is where X puts its
//!   name and "1 / x - Google Search" is maths. After it may come only what a browser adds
//!   (`only_browser`): its name, the words Chromium has for a tab, Edge's "and 3 more pages" in any
//!   language, and one profile's name, which stands behind an em dash (Firefox), behind the browser's
//!   name, or before Edge's. Before Edge's name, "Search" (Bing's pages) and a part that begins with
//!   "Google " are sites, and "Brave Search" is one everywhere.
//! - Lowercasing is Rust's `str::to_lowercase` and JavaScript's `toLowerCase`: full Unicode case
//!   mapping, Final_Sigma included, no locale.
//! - The app name (`normalize_app`) is the part after the last `/` or `\`, lowercased, with a
//!   final `.exe` or `.app` taken off. Nothing else is trimmed.
//! - A sample is classed in this order:
//!   1. `idleS` at or above the idle limit: IDLE, with no subject and no rule.
//!   2. The first map rule that matches names the subject (for every other class).
//!   3. The first block rule that matches decides: STUDY with the map rule's id when the block
//!      rule is `mapped` and a map rule matched, else DISTRACT with the block rule's id.
//!   4. Else the first allow rule that matches and counts gives STUDY with its id. A `manual`
//!      allow rule counts only while a manual session is open; one that does not count is
//!      passed over for the next.
//!   5. Else NEUTRAL, with no rule (the subject from step 2 is kept).
//! - Rule order is `sort`, then `id`. Only enabled, undeleted rules take part, and a map rule
//!   only while its subject is live and not archived (`usable`).

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

/// A sample's class.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Study,
    Neutral,
    Idle,
    Distract,
}

impl State {
    pub fn as_str(self) -> &'static str {
        match self {
            State::Study => "study",
            State::Neutral => "neutral",
            State::Idle => "idle",
            State::Distract => "distract",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RuleKind {
    Allow,
    Block,
    Map,
}

impl RuleKind {
    pub fn parse(s: &str) -> Option<RuleKind> {
        match s {
            "allow" => Some(RuleKind::Allow),
            "block" => Some(RuleKind::Block),
            "map" => Some(RuleKind::Map),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            RuleKind::Allow => "allow",
            RuleKind::Block => "block",
            RuleKind::Map => "map",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MatchOn {
    App,
    Title,
}

impl MatchOn {
    pub fn parse(s: &str) -> Option<MatchOn> {
        match s {
            "app" => Some(MatchOn::App),
            "title" => Some(MatchOn::Title),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            MatchOn::App => "app",
            MatchOn::Title => "title",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Flag {
    /// On an allow rule: counts only in a manual session (decision 43).
    Manual,
    /// On a block rule: study when a map rule matches the same sample (YouTube, 2.7).
    Mapped,
}

impl Flag {
    pub fn parse(s: &str) -> Option<Flag> {
        match s {
            "manual" => Some(Flag::Manual),
            "mapped" => Some(Flag::Mapped),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Flag::Manual => "manual",
            Flag::Mapped => "mapped",
        }
    }
}

/// One foreground sample. The title lives only here and in the tracker's thread: nothing
/// stores, logs or emits it.
#[derive(Debug, Clone, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub app: String,
    pub title: String,
    pub idle_s: i64,
}

/// What `classify` says about a sample.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Class {
    pub state: State,
    pub subject_id: Option<String>,
    pub rule_id: Option<String>,
}

impl Class {
    pub fn of(state: State) -> Class {
        Class {
            state,
            subject_id: None,
            rule_id: None,
        }
    }
}

/// A rule as classifying reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClassRule {
    pub id: String,
    pub kind: RuleKind,
    pub match_on: MatchOn,
    /// Trimmed, lowercased, non-empty alternatives.
    pub alternatives: Vec<String>,
    pub subject_id: Option<String>,
    pub flag: Option<Flag>,
}

/// A rule's fields that decide whether it takes part, and in what place.
#[derive(Debug, Clone)]
pub struct RuleRow {
    pub id: String,
    pub kind: RuleKind,
    pub match_on: MatchOn,
    pub pattern: String,
    pub subject_id: Option<String>,
    pub enabled: bool,
    pub flag: Option<Flag>,
    pub sort: i64,
    pub deleted: bool,
}

/// The rules that take part, in rule order (sort, then id): enabled and not deleted, and map
/// rules only while their subject is in `live_subjects` (live and not archived).
pub fn usable(rows: &[RuleRow], live_subjects: &HashSet<String>) -> Vec<ClassRule> {
    let mut rows: Vec<&RuleRow> = rows
        .iter()
        .filter(|r| r.enabled && !r.deleted)
        .filter(|r| {
            r.kind != RuleKind::Map
                || r.subject_id
                    .as_ref()
                    .is_some_and(|s| live_subjects.contains(s))
        })
        .collect();
    rows.sort_by(|a, b| a.sort.cmp(&b.sort).then_with(|| a.id.cmp(&b.id)));
    rows.into_iter()
        .map(|r| ClassRule {
            id: r.id.clone(),
            kind: r.kind,
            match_on: r.match_on,
            alternatives: alternatives(&r.pattern),
            subject_id: if r.kind == RuleKind::Map {
                r.subject_id.clone()
            } else {
                None
            },
            flag: r.flag,
        })
        .collect()
}

/// Trims Unicode White_Space from both ends (`str::trim`).
pub fn trim(s: &str) -> &str {
    s.trim()
}

/// A pattern's alternatives: split on `|`, trimmed, lowercased, empty ones dropped.
pub fn alternatives(pattern: &str) -> Vec<String> {
    pattern
        .split('|')
        .map(|a| trim(a).to_lowercase())
        .filter(|a| !a.is_empty())
        .collect()
}

/// The app name rules match against: after the last `/` or `\`, lowercased, without a final
/// `.exe` or `.app`.
pub fn normalize_app(app: &str) -> String {
    let base = app.rsplit(['/', '\\']).next().unwrap_or(app);
    let lower = base.to_lowercase();
    for ext in [".exe", ".app"] {
        if let Some(stem) = lower.strip_suffix(ext) {
            return stem.to_string();
        }
    }
    lower
}

/// Whether any alternative is a substring of `text` (already lowercased): an app name; a title goes
/// through `title_matches`.
pub fn matches(alternatives: &[String], text: &str) -> bool {
    alternatives.iter().any(|a| text.contains(a.as_str()))
}

/// En and em dashes that stand before a space, as hyphens.
fn plain_dashes(text: &str) -> String {
    let mut chars = text.chars().peekable();
    let mut out = String::with_capacity(text.len());
    while let Some(c) = chars.next() {
        let dash = matches!(c, '\u{2013}' | '\u{2014}') && chars.peek() == Some(&' ');
        out.push(if dash { '-' } else { c });
    }
    out
}

/// `text` without a leading "(3)" or "(99+)".
fn without_counter(text: &str) -> &str {
    let Some(inside) = text.strip_prefix('(') else {
        return text;
    };
    let rest = inside.trim_start_matches(|c: char| c.is_ascii_digit());
    if rest.len() == inside.len() {
        return text;
    }
    let rest = rest.strip_prefix('+').unwrap_or(rest);
    rest.strip_prefix(')').unwrap_or(text)
}

/// `text` without Edge's trailing " and 3 more pages".
fn without_pages(text: &str) -> &str {
    let Some(head) = text
        .strip_suffix(" more pages")
        .or_else(|| text.strip_suffix(" more page"))
    else {
        return text;
    };
    let rest = head.trim_end_matches(|c: char| c.is_ascii_digit());
    if rest.len() == head.len() {
        return text;
    }
    rest.strip_suffix(" and ").unwrap_or(text)
}

/// The first part of a lowercased title with plain dashes: where a home page has its site's name
/// (see the module notes on sites). Empty when another site's name comes next.
fn first_part(title: &str) -> &str {
    let rest = trim(without_counter(trim(title)));
    let cut = [" - ", " | "].iter().filter_map(|s| rest.find(s)).min();
    let (part, after) = rest.split_at(cut.unwrap_or(rest.len()));
    if after.strip_prefix(" - ").is_some_and(is_other_site) {
        return "";
    }
    trim(without_pages(trim(part)))
}

/// Whether what follows a name in a lowercased title begins with another site: "youtube - google
/// search" is Google's page.
fn is_other_site(after: &str) -> bool {
    is_named(after, &["search", "brave search", "wikipedia"])
        || after.starts_with("google ") && !is_named(after, &["google chrome"])
}

/// Whether a lowercased title is of the site's own page: its first part is the name, or the part
/// after a Safari profile's name is, when that begins with a counter. Without one the title holds
/// "- name" and matches as a substring.
fn is_page_of(title: &str, name: &str) -> bool {
    first_part(&plain_dashes(title)) == name
        || title.split_once(" \u{2014} ").is_some_and(|(_, page)| {
            let page = plain_dashes(trim(page));
            without_counter(&page) != page && first_part(&page) == name
        })
}

/// Browsers' own names, as they end a lowercased title.
const BROWSERS: [&str; 18] = [
    "google chrome",
    "chromium",
    "brave",
    "microsoft edge",
    "opera",
    "vivaldi",
    "yandex browser",
    "comet",
    "whale",
    "c\u{1ed1}c c\u{1ed1}c",
    "mozilla firefox",
    "firefox",
    "librewolf",
    "waterfox",
    "zen browser",
    "tor browser",
    "pale moon",
    "seamonkey",
];

/// What a browser says of a tab or a window after the page's title: Chromium's words for screen
/// readers, which a Mac gives as the title, and Firefox's private window. English only.
const LABELS: [&str; 17] = [
    "left view",
    "right view",
    "top view",
    "bottom view",
    "part of unnamed group",
    "part of group",
    "pinned",
    "permission requested,",
    "audio playing",
    "audio muted",
    "video playing in picture-in-picture mode",
    "camera and microphone recording",
    "microphone recording",
    "camera recording",
    "tab content shared",
    "high memory usage",
    "private browsing",
];

/// Whether `part` is one of `names`, alone or with more words after it ("google chrome (incognito)").
fn is_named(part: &str, names: &[&str]) -> bool {
    names.iter().any(|name| {
        part.strip_prefix(name)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with(' '))
    })
}

/// Whether `part` is a browser's name. "Brave Search" is a site.
fn is_browser(part: &str) -> bool {
    is_named(part, &BROWSERS) && !is_named(part, &["brave search"])
}

/// Whether `text` is what Edge says of a window's other tabs, in any language: words with one number
/// among them (" and 3 more pages", " und 3 weitere seiten").
fn is_other_tabs(text: &str) -> bool {
    let numbers = text
        .split(|c: char| !c.is_ascii_digit())
        .filter(|n| !n.is_empty());
    text.starts_with(' ')
        && numbers.count() == 1
        && !text.contains(|c: char| c.is_ascii_punctuation() && c != '\'')
}

/// Whether what follows a page's title in a lowercased window title is a browser's alone (see the
/// module notes on the end of a page's title).
fn only_browser(after: &str) -> bool {
    // Edge writes a zero-width space in its name, and in Spanish a colon before it.
    let after = after
        .replace('\u{200b}', "")
        .replace(": microsoft edge", " - microsoft edge")
        .replace(" \u{2013} ", " - ");
    // Each part, and whether an em dash stands before it.
    let mut parts = Vec::new();
    for (i, group) in after.split(" \u{2014} ").enumerate() {
        for (j, part) in group.split(" - ").enumerate() {
            parts.push((part, i > 0 && j == 0));
        }
    }
    let is_edge = |part: &str| is_named(part, &["microsoft edge"]);
    let in_edge = parts.iter().any(|(part, _)| is_edge(part));
    if !(parts[0].0.is_empty() || in_edge && is_other_tabs(parts[0].0)) {
        return false;
    }
    let mut profile = false;
    (1..parts.len()).all(|i| {
        let (part, em_dash) = parts[i];
        let before = parts[i - 1].0;
        // The amount of memory is a part of its own.
        if is_browser(part) || is_named(part, &LABELS) || before == "high memory usage" {
            return true;
        }
        let before_edge = parts.get(i + 1).is_some_and(|(next, _)| is_edge(next));
        let site = part.starts_with("google ") || is_named(part, &["search", "brave search"]);
        let named = em_dash || is_browser(before) || (before_edge && !site);
        named && !std::mem::replace(&mut profile, true)
    })
}

/// Whether any alternative matches a window title already lowercased: as a substring, as a site's
/// name, or at the end of the page's title (see the module notes).
pub fn title_matches(alternatives: &[String], title: &str) -> bool {
    let whole = title.trim_end();
    let plain = plain_dashes(title);
    alternatives.iter().any(|a| {
        if a.starts_with("/ ") {
            return whole
                .rfind(a.as_str())
                .is_some_and(|at| only_browser(&whole[at + a.len()..]));
        }
        if whole.contains(a.as_str()) {
            return true;
        }
        let site = plain_dashes(a);
        site.strip_prefix("- ")
            .is_some_and(|name| plain.contains(&site) || is_page_of(title, trim(name)))
    })
}

/// Classes a sample (see the module notes). `rules` are `usable` rules, in rule order.
pub fn classify(
    sample: &Sample,
    rules: &[ClassRule],
    idle_limit_s: i64,
    manual_open: bool,
) -> Class {
    if sample.idle_s >= idle_limit_s {
        return Class::of(State::Idle);
    }
    let app = normalize_app(&sample.app);
    let title = sample.title.to_lowercase();
    let hit = |r: &ClassRule| match r.match_on {
        MatchOn::App => matches(&r.alternatives, &app),
        MatchOn::Title => title_matches(&r.alternatives, &title),
    };
    let map = rules.iter().find(|r| r.kind == RuleKind::Map && hit(r));
    let subject_id = map.and_then(|r| r.subject_id.clone());
    if let Some(block) = rules.iter().find(|r| r.kind == RuleKind::Block && hit(r)) {
        return match (block.flag, map) {
            (Some(Flag::Mapped), Some(map)) => Class {
                state: State::Study,
                subject_id,
                rule_id: Some(map.id.clone()),
            },
            _ => Class {
                state: State::Distract,
                subject_id,
                rule_id: Some(block.id.clone()),
            },
        };
    }
    let allow = rules.iter().find(|r| {
        r.kind == RuleKind::Allow && (r.flag != Some(Flag::Manual) || manual_open) && hit(r)
    });
    match allow {
        Some(allow) => Class {
            state: State::Study,
            subject_id,
            rule_id: Some(allow.id.clone()),
        },
        None => Class {
            state: State::Neutral,
            subject_id,
            rule_id: None,
        },
    }
}

/// The rules, idle limit and session kind a sample is classed against, taken from the garden
/// under its lock so the tracker can class outside it.
#[derive(Debug, Clone)]
pub struct Classifier {
    pub rules: Vec<ClassRule>,
    pub idle_limit_s: i64,
    pub manual_open: bool,
}

impl Classifier {
    pub fn classify(&self, sample: &Sample) -> Class {
        classify(sample, &self.rules, self.idle_limit_s, self.manual_open)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    const FIXTURE: &str = include_str!("../../scripts/fixtures/p5-classify.json");

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct FixtureRule {
        id: String,
        kind: RuleKind,
        match_on: MatchOn,
        pattern: String,
        subject_id: Option<String>,
        enabled: bool,
        flag: Option<Flag>,
        sort: i64,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Case {
        name: String,
        rules: String,
        sample: Sample,
        idle_limit_s: i64,
        manual_open: bool,
        expect: Class,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Fixture {
        rule_sets: std::collections::BTreeMap<String, Vec<FixtureRule>>,
        cases: Vec<Case>,
        app_keys: Vec<(String, String)>,
    }

    fn fixture() -> Fixture {
        serde_json::from_str(FIXTURE).expect("p5-classify.json reads")
    }

    /// A fixture rule set as usable rules. Every subject it names is live.
    fn set(f: &Fixture, name: &str) -> Vec<ClassRule> {
        let rules = &f.rule_sets[name];
        let rows: Vec<RuleRow> = rules
            .iter()
            .map(|r| RuleRow {
                id: r.id.clone(),
                kind: r.kind,
                match_on: r.match_on,
                pattern: r.pattern.clone(),
                subject_id: r.subject_id.clone(),
                enabled: r.enabled,
                flag: r.flag,
                sort: r.sort,
                deleted: false,
            })
            .collect();
        let live = rules.iter().filter_map(|r| r.subject_id.clone()).collect();
        usable(&rows, &live)
    }

    #[test]
    fn the_shared_cases() {
        let f = fixture();
        assert!(f.cases.len() >= 30);
        for case in &f.cases {
            let rules = set(&f, &case.rules);
            let got = classify(&case.sample, &rules, case.idle_limit_s, case.manual_open);
            assert_eq!(got, case.expect, "case {:?}", case.name);
        }
    }

    #[test]
    fn every_class_is_covered_by_the_shared_cases() {
        let f = fixture();
        for state in [State::Study, State::Neutral, State::Idle, State::Distract] {
            assert!(
                f.cases.iter().any(|c| c.expect.state == state),
                "no case for {state:?}"
            );
        }
    }

    #[test]
    fn the_shared_app_keys() {
        for (raw, want) in &fixture().app_keys {
            assert_eq!(&normalize_app(raw), want, "app {raw:?}");
        }
    }

    fn rule(id: &str, kind: RuleKind, on: MatchOn, pattern: &str) -> RuleRow {
        RuleRow {
            id: id.into(),
            kind,
            match_on: on,
            pattern: pattern.into(),
            subject_id: None,
            enabled: true,
            flag: None,
            sort: 0,
            deleted: false,
        }
    }

    fn sample(app: &str, title: &str, idle_s: i64) -> Sample {
        Sample {
            app: app.into(),
            title: title.into(),
            idle_s,
        }
    }

    #[test]
    fn idle_comes_first_at_the_limit() {
        let rules = usable(
            &[rule("b", RuleKind::Block, MatchOn::App, "steam")],
            &HashSet::new(),
        );
        assert_eq!(
            classify(&sample("steam.exe", "", 120), &rules, 120, true),
            Class::of(State::Idle)
        );
        assert_eq!(
            classify(&sample("steam.exe", "", 119), &rules, 120, true).state,
            State::Distract
        );
    }

    #[test]
    fn rule_order_is_sort_then_id() {
        let mut a = rule("b-rule", RuleKind::Allow, MatchOn::Title, "docs");
        let mut b = rule("a-rule", RuleKind::Allow, MatchOn::Title, "docs");
        a.sort = 0;
        b.sort = 1;
        let rules = usable(&[b.clone(), a.clone()], &HashSet::new());
        assert_eq!(
            classify(&sample("x", "Docs", 0), &rules, 120, true).rule_id,
            Some("b-rule".into())
        );
        b.sort = 0;
        let rules = usable(&[a, b], &HashSet::new());
        assert_eq!(
            classify(&sample("x", "Docs", 0), &rules, 120, true).rule_id,
            Some("a-rule".into()),
            "same sort: by id"
        );
    }

    #[test]
    fn disabled_deleted_and_orphaned_rules_take_no_part() {
        let mut off = rule("off", RuleKind::Block, MatchOn::Title, "x");
        off.enabled = false;
        let mut gone = rule("gone", RuleKind::Block, MatchOn::Title, "x");
        gone.deleted = true;
        let mut map = rule("map", RuleKind::Map, MatchOn::Title, "x");
        map.subject_id = Some("archived".into());
        let mut none = rule("none", RuleKind::Map, MatchOn::Title, "x");
        none.subject_id = None;
        assert!(usable(&[off, gone, map, none], &HashSet::new()).is_empty());
    }

    #[test]
    fn patterns_are_plain_substrings() {
        assert_eq!(alternatives(" a | |B  "), vec!["a", "b"]);
        assert!(alternatives("|| ").is_empty());
        assert!(!matches(&alternatives("||"), "anything"));
        // No regular expressions: dots and stars are themselves.
        assert!(matches(&alternatives("a.b*"), "xa.b*y"));
        assert!(!matches(&alternatives("a.b*"), "axb"));
    }

    #[test]
    fn unicode_titles_match_without_regard_to_case() {
        let mut map = rule("m", RuleKind::Map, MatchOn::Title, "ΣΟΦΊΑ|İstanbul|STRASSE");
        map.subject_id = Some("s".into());
        let allow = rule("a", RuleKind::Allow, MatchOn::Title, "Документ");
        let live: HashSet<String> = ["s".to_string()].into();
        let rules = usable(&[map, allow], &live);
        let c = classify(&sample("x", "σοφία ДОКУМЕНТ", 0), &rules, 120, false);
        assert_eq!(
            (c.state, c.subject_id.as_deref(), c.rule_id.as_deref()),
            (State::Study, Some("s"), Some("a"))
        );
        // İ lowercases to i + combining dot in both languages, so it matches itself only.
        assert_eq!(
            classify(&sample("x", "İSTANBUL", 0), &rules, 120, false).subject_id,
            Some("s".into())
        );
        assert_eq!(
            classify(&sample("x", "istanbul", 0), &rules, 120, false).subject_id,
            None
        );
        // ß has no single-letter capital in to_lowercase: STRASSE does not match "straße".
        assert_eq!(
            classify(&sample("x", "Straße", 0), &rules, 120, false).subject_id,
            None
        );
    }
}
