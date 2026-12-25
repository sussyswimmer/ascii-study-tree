//! macOS only: what the desktop files ask of AppKit where Tauri has no call for it (CLAUDE.md 2.8
//! "How P8 puts Tilth on a Mac"): the Dock icon, windows that stand over every app and never take
//! the keyboard, full screen, and notifications. What the tracker asks of macOS is in `mac.rs`.
//!
//! AppKit answers the main thread only. Each function says so by doing nothing on another one,
//! or hops there itself.

// The notification classes and `ActivateIgnoringOtherApps` are deprecated; each use says why.
#![allow(deprecated)]

use std::cell::OnceCell;
use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::Once;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Imp, NSObjectProtocol, ProtocolObject, Sel};
use objc2::{
    ClassType, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationOptions, NSApplicationActivationPolicy,
    NSFloatingWindowLevel, NSPopUpMenuWindowLevel, NSRunningApplication, NSWindow,
    NSWindowAnimationBehavior, NSWindowCollectionBehavior, NSWindowDidExitFullScreenNotification,
    NSWindowStyleMask, NSWindowWillEnterFullScreenNotification,
};
use objc2_foundation::{
    NSNotification, NSNotificationCenter, NSNotificationName, NSObject, NSString,
    NSUserNotification, NSUserNotificationActivationType, NSUserNotificationCenter,
    NSUserNotificationCenterDelegate, ns_string,
};
use tauri::{AppHandle, WebviewWindow};

fn app() -> Option<Retained<NSApplication>> {
    MainThreadMarker::new().map(NSApplication::sharedApplication)
}

// ---- the Dock ----

/// Whether Tilth has its Dock icon and its menu.
pub fn in_dock() -> bool {
    app().is_some_and(|app| app.activationPolicy() == NSApplicationActivationPolicy::Regular)
}

/// Gives Tilth its Dock icon and menu, or takes them away. Tauri has a call for the second half
/// only while the app runs, and its `set_dock_visibility` marks every window as one that Hide
/// leaves standing.
pub fn set_in_dock(on: bool) {
    if let Some(app) = app() {
        app.setActivationPolicy(if on {
            NSApplicationActivationPolicy::Regular
        } else {
            NSApplicationActivationPolicy::Accessory
        });
    }
}

pub fn is_active() -> bool {
    app().is_some_and(|app| app.isActive())
}

/// Hides Tilth, which hands the keyboard to the app the user was in before. Closing a window
/// alone leaves Tilth in front with nothing to show.
pub fn step_back() {
    if let Some(app) = app() {
        app.hide(None);
    }
}

/// Undoes `step_back` or the user's Cmd+H, without coming to the front.
pub fn unhide() {
    if let Some(app) = app().filter(|app| app.isHidden()) {
        app.unhideWithoutActivation();
    }
}

/// Puts the Dock in front for a moment. An app that is already in front when it gets its Dock icon
/// back shows a menu bar that hears no click until another app has been in front; this is how
/// Electron (`app.dock.show`) goes round that.
pub fn lend_front_to_dock() {
    let docks =
        NSRunningApplication::runningApplicationsWithBundleIdentifier(ns_string!("com.apple.dock"));
    if let Some(dock) = docks.firstObject() {
        dock.activateWithOptions(NSApplicationActivationOptions::ActivateIgnoringOtherApps);
    }
}

// ---- windows ----

fn ns_window(window: &WebviewWindow) -> Option<Retained<NSWindow>> {
    MainThreadMarker::new()?;
    let window = window.ns_window().ok()?;
    // SAFETY: Tauri gives the window's own NSWindow, which is retained here, on the main thread.
    unsafe { Retained::retain(window.cast::<NSWindow>()) }
}

/// In front of every app's windows, even when macOS would not let Tilth be the app in front.
pub fn raise(window: &WebviewWindow) {
    if let Some(window) = ns_window(window) {
        window.orderFrontRegardless();
    }
}

/// Shows a window that was built hidden as one that stands over every app, a full-screen one too,
/// without bringing Tilth to the front or taking the keyboard, whether it is shown or clicked.
/// With `over_menus` it stands over the menu bar as well. From any thread; it shows a moment
/// later.
pub fn show_floating(window: &WebviewWindow, over_menus: bool) {
    float(window, over_menus, false);
}

/// `show_floating` over the menu bar too, but too faint to see and deaf to the mouse until `reveal`.
/// WebKit draws nothing for a window that is not on the screen, so one that is put there only once
/// its page has loaded still stands black until the first drawing. Not quite clear, because macOS
/// may take a clear window for one that nobody sees.
pub fn show_faint(window: &WebviewWindow) {
    float(window, true, true);
}

/// Brings what `show_faint` put up into sight. From any thread, and as often as one likes.
pub fn reveal(window: &WebviewWindow) {
    let to = window.clone();
    let _ = window.run_on_main_thread(move || {
        if let Some(window) = ns_window(&to) {
            window.setIgnoresMouseEvents(false);
            window.setAlphaValue(1.0);
        }
    });
}

fn float(window: &WebviewWindow, over_menus: bool, faint: bool) {
    let to = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Some(window) = ns_window(&to) else {
            return;
        };
        keep_app_behind(&window);
        // On every desktop, and beside another app's full-screen window. Cmd+` passes it by.
        window.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        window.setLevel(if over_menus {
            NSPopUpMenuWindowLevel
        } else {
            NSFloatingWindowLevel
        });
        // Closing the garden and Cmd+H hide the app; this window stays.
        window.setCanHide(false);
        window.setAnimationBehavior(NSWindowAnimationBehavior::None);
        if faint {
            window.setIgnoresMouseEvents(true);
            window.setAlphaValue(0.01);
        }
        // Closed to the menu bar, Tilth is hidden, and a hidden app's new windows may be too. The
        // garden's window is out by then, so nothing else comes back. After Cmd+H it would.
        if !in_dock() {
            unhide();
        }
        window.orderFrontRegardless();
    });
}

/// The address is the key of the mark `keep_app_behind` leaves on a window.
static PANEL: u8 = 0;

/// A click on a window brings its app to the front, unless it is a panel that says it does not
/// (`NonactivatingPanel`), and tao makes plain windows only. So Tilth's windows answer that they
/// are such panels when they carry a mark, as Electron's panels do. The answer is added to tao's
/// own window class: changing one window's class instead would break the observers WebKit keeps on
/// it, which work by changing its class themselves.
fn keep_app_behind(window: &NSWindow) {
    static ANSWER: Once = Once::new();
    ANSWER.call_once(|| {
        let plain = NSWindow::class();
        let mut class = Some(AsRef::<AnyObject>::as_ref(window).class());
        while let Some(c) = class.filter(|c| c.superclass() != Some(plain)) {
            class = c.superclass();
        }
        let Some(class) = class else {
            eprintln!("tilth: a click on the widget may bring Tilth to the front");
            return;
        };
        let answer: unsafe extern "C-unwind" fn(&NSWindow, Sel) -> NSWindowStyleMask = style_mask;
        // SAFETY: `style_mask` takes and returns what `-[NSWindow styleMask]` does, and the type
        // string says so ("Q@:"). When the class has its own it is left alone.
        let added = unsafe {
            objc2::ffi::class_addMethod(
                std::ptr::from_ref::<AnyClass>(class).cast_mut(),
                sel!(styleMask),
                std::mem::transmute::<
                    unsafe extern "C-unwind" fn(&NSWindow, Sel) -> NSWindowStyleMask,
                    Imp,
                >(answer),
                c"Q@:".as_ptr(),
            )
        };
        if !added.as_bool() {
            eprintln!("tilth: a click on the widget may bring Tilth to the front");
        }
    });
    let object = std::ptr::from_ref(window).cast::<AnyObject>().cast_mut();
    // SAFETY: the mark is a class, which lives for good, so it needs no retain; it goes with the
    // window.
    unsafe {
        objc2::ffi::objc_setAssociatedObject(
            object,
            (&raw const PANEL).cast::<c_void>(),
            std::ptr::from_ref::<AnyClass>(NSWindow::class())
                .cast::<AnyObject>()
                .cast_mut(),
            objc2::ffi::OBJC_ASSOCIATION_ASSIGN,
        );
    }
    // The window server is told of it when a panel is made, which was before the mark. This is
    // AppKit's own setter for that; it is private, so it is asked for first.
    let prevent = sel!(_setPreventsActivation:);
    if window.respondsToSelector(prevent) {
        // SAFETY: it takes one BOOL and returns nothing, by every AppKit that has it.
        unsafe {
            let _: () = msg_send![window, _setPreventsActivation: true];
        }
    }
}

unsafe extern "C-unwind" fn style_mask(this: &NSWindow, _: Sel) -> NSWindowStyleMask {
    // SAFETY: NSWindow's own `styleMask`, on a window whose class descends from it.
    let own: NSWindowStyleMask = unsafe { msg_send![super(this, NSWindow::class()), styleMask] };
    // SAFETY: only read, and compared with null.
    let mark = unsafe {
        objc2::ffi::objc_getAssociatedObject(
            std::ptr::from_ref(this).cast::<AnyObject>(),
            (&raw const PANEL).cast::<c_void>(),
        )
    };
    if mark.is_null() {
        own
    } else {
        own | NSWindowStyleMask::NonactivatingPanel
    }
}

// ---- full screen ----

/// Whether the window fills its screen in full screen, by AppKit's word: tao says it does not as
/// soon as it is asked to leave.
pub fn fills_screen(window: &WebviewWindow) -> bool {
    ns_window(window).is_some_and(|w| w.styleMask().contains(NSWindowStyleMask::FullScreen))
}

/// Runs `entering` just before the window goes to full screen, while it still has its own place,
/// and `left` once it is all the way back. Both on the main thread, for as long as Tilth runs.
pub fn watch_full_screen(
    app: &AppHandle,
    window: &WebviewWindow,
    entering: fn(&AppHandle),
    left: fn(&AppHandle),
) {
    let Some(window) = ns_window(window) else {
        return;
    };
    let watch = |name: &NSNotificationName, run: fn(&AppHandle)| {
        let app = app.clone();
        let block = RcBlock::new(move |_: NonNull<NSNotification>| run(&app));
        // SAFETY: the object is a window, AppKit posts these on the main thread, and with no queue
        // the block runs there too. The center keeps the block and its observer.
        let _ = unsafe {
            NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
                Some(name),
                Some(&window),
                None,
                &block,
            )
        };
    };
    // SAFETY: AppKit's own constants.
    watch(unsafe { NSWindowWillEnterFullScreenNotification }, entering);
    watch(unsafe { NSWindowDidExitFullScreenNotification }, left);
}

// ---- notifications ----

// The older of macOS's two notification centers: deprecated, and still working. The newer one wants
// a permission asked in code and, by reports, refuses an app that is only signed ad hoc. The
// notification plugin uses this one as well, but it keeps a thread waiting for each notification
// and asks the system twice a second whether it is still there, for as long as it lies in
// Notification Center. This hears a click at any time and waits for nothing.

struct Clicks {
    app: AppHandle,
    open: fn(&AppHandle),
}

define_class!(
    // SAFETY: NSObject asks nothing of its subclasses, and this one has no Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Clicks]
    struct Listener;

    unsafe impl NSObjectProtocol for Listener {}

    unsafe impl NSUserNotificationCenterDelegate for Listener {
        #[unsafe(method(userNotificationCenter:didActivateNotification:))]
        fn clicked(&self, center: &NSUserNotificationCenter, notification: &NSUserNotification) {
            if notification.activationType() != NSUserNotificationActivationType::None {
                (self.ivars().open)(&self.ivars().app);
            }
            center.removeDeliveredNotification(notification);
        }

        // macOS keeps one from an app that is in front to itself otherwise, and the streak's
        // warning is sent then too.
        #[unsafe(method(userNotificationCenter:shouldPresentNotification:))]
        fn shows(&self, _: &NSUserNotificationCenter, _: &NSUserNotification) -> bool {
            true
        }
    }
);

thread_local! {
    /// The center does not keep its listener.
    static LISTENER: OnceCell<Retained<Listener>> = const { OnceCell::new() };
}

/// None for a program that is in no app bundle (`tauri dev`): it has no name to send them under.
fn center() -> Option<Retained<NSUserNotificationCenter>> {
    // SAFETY: a class method without arguments; it returns null where there is no bundle.
    unsafe {
        msg_send![
            NSUserNotificationCenter::class(),
            defaultUserNotificationCenter
        ]
    }
}

/// Runs `open` when one of Tilth's notifications is clicked, from the banner or later from
/// Notification Center. Main thread.
pub fn on_notification_click(app: &AppHandle, open: fn(&AppHandle)) {
    let (Some(main), Some(center)) = (MainThreadMarker::new(), center()) else {
        return;
    };
    LISTENER.with(|kept| {
        let listener = kept.get_or_init(|| {
            let this = Listener::alloc(main).set_ivars(Clicks {
                app: app.clone(),
                open,
            });
            // SAFETY: NSObject's plain init.
            unsafe { msg_send![super(this), init] }
        });
        // SAFETY: `LISTENER` keeps it for as long as the main thread runs.
        unsafe { center.setDelegate(Some(ProtocolObject::from_ref(&**listener))) };
    });
}

/// Shows a notification under Tilth's own name and icon. The first one makes macOS ask the user
/// whether Tilth may. From any thread.
pub fn notify(app: &AppHandle, title: &str, text: &str) -> tauri::Result<()> {
    let (title, text) = (title.to_string(), text.to_string());
    app.run_on_main_thread(move || {
        let Some(center) = center() else {
            return;
        };
        let note = NSUserNotification::new();
        note.setTitle(Some(&NSString::from_str(&title)));
        note.setInformativeText(Some(&NSString::from_str(&text)));
        note.setHasActionButton(false);
        center.deliverNotification(&note);
    })
}
