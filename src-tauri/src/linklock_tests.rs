use super::*;
use crate::classify::normalize_app;

const T0: i64 = 1_800_000_000_000;
const LINK: &str = "https://docs.example.com/essay?key=marker-xyzzy";

fn hello(name: &str) -> Said {
    Said::Hello {
        browser: name.to_string(),
        version: "1".to_string(),
    }
}

fn said(phase: Phase, here: bool) -> Said {
    Said::State {
        phase,
        here,
        stuck: false,
    }
}

/// A lock with one browser that said hello.
fn ready() -> Lock {
    let mut lock = Lock::default();
    lock.opened(1);
    lock.heard(1, Said::Host { pid: 70 }, "1", T0);
    assert_eq!(lock.state().browser, None, "not before its hello");
    lock.heard(1, hello("Google Chrome"), "1", T0);
    lock
}

/// One with a session locked and the link open.
fn on() -> Lock {
    let mut lock = ready();
    lock.begin(
        "s1",
        LINK.to_string(),
        false,
        "Ctrl+Alt+Shift+U".to_string(),
    );
    assert_eq!(lock.heard(1, said(Phase::On, true), "1", T0), []);
    lock
}

fn tell(what: &str) -> Do {
    Do::Tell(1, format!("{{\"do\":\"{what}\"}}"))
}

fn elsewhere(lock: &mut Lock, at: i64) -> Vec<Do> {
    lock.look(Place::Elsewhere, at)
}

#[test]
fn a_session_is_locked_once_the_link_shows() {
    let mut lock = ready();
    assert_eq!(lock.state().browser.as_deref(), Some("Google Chrome"));
    let todo = lock.begin("s1", LINK.to_string(), true, "F9".to_string());
    let [Do::Locked(true), Do::Tell(1, text), Do::Raise(70)] = &todo[..] else {
        panic!("{todo:?}");
    };
    let sent: serde_json::Value = serde_json::from_str(text).unwrap();
    assert_eq!(sent, json!({ "do": "lock", "link": LINK, "whole": true }));
    assert_eq!(lock.state().phase, Phase::Waiting);
    assert_eq!(lock.where_is(), None, "a sign-in on the way is not away");
    assert_eq!(elsewhere(&mut lock, T0 + 60_000), []);
    lock.heard(1, said(Phase::On, true), "1", T0);
    let state = lock.state();
    assert_eq!((state.phase, state.keys.as_str()), (Phase::On, "F9"));
    assert_eq!(lock.where_is(), Some(true));
    // The pages are never told the link.
    assert!(!serde_json::to_string(&state).unwrap().contains("marker"));
}

#[test]
fn another_app_in_front_brings_the_browser_then_the_overlay() {
    let mut lock = on();
    lock.heard(1, said(Phase::On, false), "1", T0);
    assert_eq!(elsewhere(&mut lock, T0), []);
    assert_eq!(elsewhere(&mut lock, T0 + GRACE_MS - 1), []);
    assert_eq!(lock.where_is(), Some(true), "a blink is not a distraction");
    let at = T0 + GRACE_MS;
    assert_eq!(elsewhere(&mut lock, at), [Do::Raise(70), tell("back")]);
    assert_eq!(lock.where_is(), Some(false));
    // Once: it does not fight for the front.
    assert_eq!(elsewhere(&mut lock, at + GIVE_UP_MS - 1), []);
    let over = at + GIVE_UP_MS;
    assert_eq!(elsewhere(&mut lock, over), [Do::Cover(true)]);
    assert!(lock.state().away);
    assert_eq!(elsewhere(&mut lock, over + 60_000), []);
    // The overlay itself comes to the front when it is clicked, and stays until the link shows.
    assert_eq!(lock.look(Place::Overlay, over + 61_000), []);
    let press = over + 62_000;
    assert_eq!(lock.back(press), [Do::Raise(70), tell("back")]);
    assert_eq!(lock.returns, 0);
    let back = lock.heard(1, said(Phase::On, true), "1", press + 200);
    assert_eq!(back, [Do::Cover(false)]);
    assert_eq!((lock.returns, lock.where_is()), (1, Some(true)));
    assert!(!lock.state().away);
}

#[test]
fn brought_back_in_time_there_is_no_overlay() {
    let mut lock = on();
    lock.heard(1, said(Phase::On, false), "1", T0);
    elsewhere(&mut lock, T0);
    elsewhere(&mut lock, T0 + 750);
    assert_eq!(lock.heard(1, said(Phase::On, true), "1", T0 + 900), []);
    assert_eq!(lock.returns, 1);
    // What the extension did itself on the way is the same return.
    lock.heard(1, Said::Returned, "1", T0 + 950);
    assert_eq!(lock.returns, 1);
    lock.heard(1, Said::Returned, "1", T0 + 9_000);
    assert_eq!(lock.returns, 2);
}

#[test]
fn a_look_past_the_window_is_forgiven() {
    let mut lock = on();
    lock.heard(1, said(Phase::On, false), "1", T0);
    elsewhere(&mut lock, T0);
    lock.heard(1, said(Phase::On, true), "1", T0 + 500);
    lock.heard(1, said(Phase::On, false), "1", T0 + 600);
    // The clock of being away started over.
    assert_eq!(elsewhere(&mut lock, T0 + 800), []);
    assert_eq!(elsewhere(&mut lock, T0 + 600 + GRACE_MS - 1), []);
    assert_eq!(lock.returns, 0);
}

#[test]
fn the_garden_is_never_away_and_a_locked_screen_is_nowhere() {
    let mut lock = on();
    lock.heard(1, said(Phase::On, false), "1", T0);
    elsewhere(&mut lock, T0);
    elsewhere(&mut lock, T0 + 800);
    elsewhere(&mut lock, T0 + 2_100);
    assert!(lock.covered);
    assert_eq!(lock.look(Place::Tilth, T0 + 3_000), [Do::Cover(false)]);
    assert_eq!(lock.where_is(), None, "the rules say what the garden is");
    for at in 0..20 {
        assert_eq!(lock.look(Place::Tilth, T0 + 4_000 + at * 250), []);
    }
    // Locked for an hour: the time before it does not count towards being away after it.
    elsewhere(&mut lock, T0 + 10_000);
    assert_eq!(lock.look(Place::Nowhere, T0 + 10_250), []);
    assert_eq!(elsewhere(&mut lock, T0 + 3_600_000), []);
}

#[test]
fn the_browser_without_the_link_is_sent_back_and_not_covered() {
    let mut lock = on();
    lock.heard(1, said(Phase::On, false), "1", T0);
    assert_eq!(lock.look(Place::Browser, T0), []);
    let todo = lock.look(Place::Browser, T0 + GRACE_MS);
    assert_eq!(todo, [Do::Raise(70), tell("back")]);
    for at in 1..40 {
        // A file picker for an upload may take its time.
        assert_eq!(lock.look(Place::Browser, T0 + GRACE_MS + at * 250), []);
    }
    let todo = elsewhere(&mut lock, T0 + 60_000);
    assert_eq!(todo, [Do::Cover(true)], "already told to come back");
}

#[test]
fn from_another_app_into_a_window_the_extension_cannot_see_is_no_way_out() {
    let mut lock = on();
    lock.heard(1, said(Phase::On, false), "1", T0);
    // Windows does not let the browser come forward.
    let raised = T0 + GRACE_MS;
    assert_eq!(elsewhere(&mut lock, raised), [Do::Raise(70), tell("back")]);
    let mut brought = Vec::new();
    for at in 1..240 {
        brought.extend(lock.look(Place::Browser, raised + at * 250));
    }
    assert_eq!(brought, [Do::Raise(70), tell("back")], "once more");
    assert_eq!(lock.where_is(), Some(false));
}

#[test]
fn the_hotkey_lets_go_and_takes_hold_again() {
    let mut lock = on();
    lock.heard(1, said(Phase::On, false), "1", T0);
    elsewhere(&mut lock, T0);
    elsewhere(&mut lock, T0 + 800);
    elsewhere(&mut lock, T0 + 2_100);
    assert_eq!(lock.turn(), [tell("unlock"), Do::Cover(false)]);
    assert_eq!(lock.state().phase, Phase::Unlocked);
    // What the extension said before it heard of it is late.
    lock.heard(1, said(Phase::On, false), "1", T0 + 2_200);
    assert_eq!(lock.state().phase, Phase::Unlocked);
    assert_eq!(elsewhere(&mut lock, T0 + 60_000), []);
    assert_eq!(lock.where_is(), None);
    assert_eq!(lock.back(T0 + 60_000), []);
    assert_eq!(lock.turn(), [tell("relock"), Do::Raise(70)]);
    lock.heard(1, said(Phase::Unlocked, false), "1", T0 + 61_000);
    assert_eq!(lock.state().phase, Phase::Waiting);
    lock.heard(1, said(Phase::On, true), "1", T0 + 61_100);
    assert_eq!(lock.state().phase, Phase::On);
}

#[test]
fn a_browser_that_quits_takes_the_lock_with_it_and_brings_it_back() {
    let mut lock = on();
    lock.heard(1, said(Phase::On, false), "1", T0);
    elsewhere(&mut lock, T0);
    elsewhere(&mut lock, T0 + 800);
    elsewhere(&mut lock, T0 + 2_100);
    assert_eq!(lock.closed(1), [Do::Cover(false)]);
    let state = lock.state();
    assert_eq!((state.phase, state.lost), (Phase::Waiting, true));
    assert_eq!(state.browser, None);
    assert_eq!(lock.where_is(), None);
    assert_eq!(
        elsewhere(&mut lock, T0 + 60_000),
        [],
        "nothing to go back to"
    );
    // Another connection that never says hello changes nothing; the browser does.
    lock.opened(2);
    lock.heard(2, Said::Host { pid: 71 }, "1", T0);
    assert!(lock.state().lost);
    let todo = lock.heard(2, hello("Google Chrome"), "1", T0);
    assert!(matches!(&todo[..], [Do::Tell(2, text), Do::Raise(71)] if text.contains(LINK)));
    assert!(!lock.state().lost);
    // Let go of meanwhile, it stays let go of.
    lock.turn();
    lock.closed(2);
    lock.opened(3);
    assert_eq!(lock.heard(3, hello("Brave"), "1", T0), []);
    assert_eq!(lock.state().phase, Phase::Unlocked);
    assert!(matches!(&lock.turn()[..], [Do::Tell(3, _), Do::Raise(0)]));
}

#[test]
fn it_ends_with_the_session() {
    let mut lock = on();
    lock.heard(1, said(Phase::On, false), "1", T0);
    elsewhere(&mut lock, T0);
    elsewhere(&mut lock, T0 + 800);
    elsewhere(&mut lock, T0 + 2_100);
    let todo = lock.end();
    assert_eq!(todo, [tell("end"), Do::Cover(false), Do::Locked(false)]);
    assert!(lock.link.is_none(), "the link is forgotten");
    let state = lock.state();
    assert_eq!((state.phase, state.lost), (Phase::Off, false));
    assert_eq!(state.browser.as_deref(), Some("Google Chrome"), "ready");
    assert_eq!(lock.end(), []);
    assert_eq!(lock.turn(), []);
    lock.heard(1, said(Phase::On, true), "1", T0);
    assert_eq!(lock.state().phase, Phase::Off, "said too late");
    lock.begin("s2", LINK.to_string(), false, String::new());
    assert_eq!(lock.state().returns, 0);
}

#[test]
fn the_browser_used_last_gets_the_lock() {
    let mut lock = ready();
    lock.opened(2);
    lock.heard(2, hello("Microsoft Edge"), "1", T0);
    assert_eq!(lock.state().browser.as_deref(), Some("Microsoft Edge"));
    lock.heard(1, Said::Seen, "1", T0);
    assert_eq!(lock.state().browser.as_deref(), Some("Google Chrome"));
    let todo = lock.begin("s1", LINK.to_string(), false, String::new());
    assert!(matches!(todo[1], Do::Tell(1, _)));
    // The other one has no say in it, and its going changes nothing.
    lock.heard(2, Said::Seen, "1", T0);
    lock.heard(2, said(Phase::On, true), "1", T0);
    assert_eq!(lock.state().phase, Phase::Waiting);
    assert_eq!(lock.state().browser.as_deref(), Some("Google Chrome"));
    assert_eq!(lock.closed(2), []);
    assert!(!lock.state().lost);
}

#[test]
fn a_link_that_leads_elsewhere_waits_for_the_user() {
    let mut lock = on();
    let stuck = Said::State {
        phase: Phase::Waiting,
        here: false,
        stuck: true,
    };
    lock.heard(1, stuck, "1", T0);
    assert!(lock.state().stuck);
    assert_eq!(elsewhere(&mut lock, T0 + 60_000), []);
    assert_eq!(lock.take_page(), [tell("here"), Do::Raise(70)]);
    lock.heard(1, said(Phase::On, true), "1", T0);
    assert!(!lock.state().stuck);
    assert_eq!(lock.take_page(), [], "only while it waits");
}

#[test]
fn an_older_extension_is_told_once_to_take_its_newer_files() {
    let mut lock = Lock::default();
    for (id, todo) in [(1, 1), (2, 0)] {
        lock.opened(id);
        assert_eq!(lock.heard(id, hello("Brave"), "2", T0).len(), todo);
        lock.closed(id);
    }
}

#[test]
fn it_reads_what_the_extension_says_and_nothing_else() {
    let read = |line: &str| serde_json::from_str::<Said>(line).is_ok();
    // As worker.js and nativehost.rs write them.
    assert!(read(r#"{"is":"host","pid":70}"#));
    assert!(read(r#"{"is":"hello","browser":"Brave","version":"1"}"#));
    assert!(read(r#"{"is":"seen"}"#));
    assert!(read(r#"{"is":"returned"}"#));
    assert!(read(
        r#"{"is":"state","phase":"unlocked","here":false,"stuck":false}"#
    ));
    for line in [
        "",
        "{}",
        r#"{"is":"open"}"#,
        r#"{"is":"state","phase":"mine"}"#,
    ] {
        assert!(!read(line), "{line}");
    }
}

#[test]
fn the_browser_is_known_by_its_process_or_its_name() {
    let other = |pid, app: &str| Front::Other {
        pid,
        app: normalize_app(app),
    };
    let no = || false;
    let chrome = "Google Chrome";
    assert_eq!(place(other(70, "chrome"), no, 70, chrome), Place::Browser);
    assert_eq!(
        place(other(71, "chrome"), no, 70, chrome),
        Place::Elsewhere,
        "another copy of it"
    );
    // Windows, where the host does not know the browser's process.
    let exe = r"C:\Program Files\Google\Chrome\Application\chrome.exe";
    assert_eq!(place(other(9, exe), no, 0, chrome), Place::Browser);
    let edge = other(9, r"C:\x\msedge.exe");
    assert_eq!(place(edge.clone(), no, 0, "Microsoft Edge"), Place::Browser);
    assert_eq!(place(edge, no, 0, chrome), Place::Elsewhere);
    let unnamed = place(other(9, ""), no, 0, "The browser");
    assert_eq!(unnamed, Place::Elsewhere);
    assert_eq!(place(Front::Own, no, 70, chrome), Place::Tilth);
    assert_eq!(place(Front::Own, || true, 70, chrome), Place::Overlay);
    assert_eq!(place(Front::Nobody, no, 70, chrome), Place::Nowhere);
}
