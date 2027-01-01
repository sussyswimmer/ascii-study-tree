// desk.h on a Mac, macOS 13 or later.
//
// Everything that macOS has to say comes through the main run loop, which the window package turns:
// a hotkey, a line of the menu, a click on a notification or in the Dock, another copy. Each goes in
// one queue here, and an empty event wakes the loop, so that it reads the queue at once. This file
// never sets the app's delegate: that is the window package's.
//
// Most of it must be on the main thread. Elsewhere those functions say "not available".
// tilth_desk_running and tilth_desk_installed may be called from any thread.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ServiceManagement/ServiceManagement.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

#include <dispatch/dispatch.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <mach/mach.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

#include "desk.h"
#include "mac_rules.h"

// NSUserNotification is used on purpose: its center keeps no thread for each notification, and it
// hears a click from Notification Center long after. Activating past other apps is asked for where
// the user has just asked for the garden.
#pragma clang diagnostic ignored "-Wdeprecated-declarations"

// ---- small things ----

static size_t give(uint8_t *out, size_t room, const void *text, size_t len) {
    if (out && len) memcpy(out, text, len < room ? len : room);
    return len;
}

static size_t give_text(uint8_t *out, size_t room, NSString *text) {
    const char *utf8 = text.UTF8String;
    return utf8 ? give(out, room, utf8, strlen(utf8)) : 0u;
}

static NSString *text_of(const uint8_t *text, size_t len) {
    NSString *made = text && len ? [[NSString alloc] initWithBytes:text length:len encoding:NSUTF8StringEncoding] : nil;
    return made ?: @"";
}

static double now_s(void) { return (double)clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1e9; }

static void later(double seconds, dispatch_block_t what) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * (double)NSEC_PER_SEC)), dispatch_get_main_queue(), what);
}

// Whether this is the main thread, with the app object there to work with. The window package takes
// an app object that is there already as it is, the place in the Dock included.
static bool at_home(void) {
    if (!NSThread.isMainThread) return false;
    (void)[NSApplication sharedApplication];
    return true;
}

// Runs /usr/bin/open and does not wait for it. Foundation sees to what is left of it. `after`, when there is one, hears on the main thread whether it
// could be opened, unless this says already that it could not be tried.
static bool open_with_finder(NSString *what, void (^after)(bool opened)) {
    NSTask *task = [[NSTask alloc] init];
    task.executableURL = [NSURL fileURLWithPath:@"/usr/bin/open"];
    task.arguments = @[ what ];
    task.standardOutput = NSFileHandle.fileHandleWithNullDevice;
    task.standardError = NSFileHandle.fileHandleWithNullDevice;
    if (after) {
        task.terminationHandler = ^(NSTask *over) {
            bool opened = over.terminationReason == NSTaskTerminationReasonExit && over.terminationStatus == 0;
            dispatch_async(dispatch_get_main_queue(), ^{ after(opened); });
        };
    }
    return [task launchAndReturnError:NULL];
}

static NSString *home_folder(void) {
    const char *home = getenv("HOME");
    NSString *said = home && home[0] == '/' ? [NSFileManager.defaultManager stringWithFileSystemRepresentation:home length:strlen(home)] : nil;
    return said.length ? said : NSHomeDirectory();
}

// ---- what has happened ----

enum { QUEUE = 64 };

// Written and read on the main thread alone.
static TilthEvent queue[QUEUE];
static size_t queue_from, queue_n;

static void push(int32_t kind, int32_t value) {
    // A full queue means that nobody reads it: the oldest go.
    if (queue_n == QUEUE) {
        queue_from = (queue_from + 1u) % QUEUE;
        queue_n--;
    }
    queue[(queue_from + queue_n++) % QUEUE] = (TilthEvent){ .kind = kind, .value = value };
    if (!NSApp) return;
    NSEvent *wake = [NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                       location:NSZeroPoint
                                  modifierFlags:0
                                      timestamp:0
                                   windowNumber:0
                                        context:nil
                                        subtype:0
                                          data1:0
                                          data2:0];
    if (wake) [NSApp postEvent:wake atStart:NO];
}

// There is no descriptor to wait for: an event of its own wakes the run loop.
int32_t tilth_desk_wait_fd(void) { return -1; }

// The window that is on its way out of full screen. Its style mask may say that it is out while the
// way out still shows.
static __weak NSWindow *leaves_full;

// The window on its way into full screen, which takes no other switch until it is there, and whether
// it is to come out again then.
static __weak NSWindow *enters_full;
static bool out_once_in;

// What AppKit calls: the menus, the notifications, the Dock and a window out of full screen.
@interface TilthDeskListener : NSObject <NSUserNotificationCenterDelegate>
@end

@implementation TilthDeskListener

- (void)tilthPickLine:(NSMenuItem *)line {
    push(TILTH_EVENT_MENU, (int32_t)line.tag);
}

- (void)tilthPickSettings:(id)sender {
    (void)sender;
    push(TILTH_EVENT_SETTINGS, 0);
}

// Tilth was picked in the Dock, Finder or Launchpad while it runs. The window package hears of it
// as it always does, through the app's delegate.
- (void)tilthReopen:(NSAppleEventDescriptor *)event withReply:(NSAppleEventDescriptor *)reply {
    (void)event;
    (void)reply;
    id<NSApplicationDelegate> delegate = NSApp.delegate;
    if ([delegate respondsToSelector:@selector(applicationShouldHandleReopen:hasVisibleWindows:)]) {
        BOOL any = NO;
        for (NSWindow *window in NSApp.windows) any = any || (window.visible && !window.miniaturized);
        (void)[delegate applicationShouldHandleReopen:NSApp hasVisibleWindows:any];
    }
    push(TILTH_EVENT_SHOW, 0);
}

- (void)tilthEntersFull:(NSNotification *)note {
    enters_full = note.object;
    out_once_in = false;
    // One that never says it is there may be asked out as any other.
    later(3.0, ^{ enters_full = nil; });
}

- (void)tilthEnteredFull:(NSNotification *)note {
    enters_full = nil;
    if (!out_once_in) return;
    out_once_in = false;
    NSWindow *w = note.object;
    // In a turn of its own, because AppKit is still in the middle of the way in.
    later(0.1, ^{ if (w.styleMask & NSWindowStyleMaskFullScreen) [w toggleFullScreen:nil]; });
}

- (void)tilthLeavesFull:(NSNotification *)note {
    leaves_full = note.object;
    // One that never says it is out does not count as full for good.
    later(3.0, ^{ leaves_full = nil; });
}

// A moment later, because a window hidden at once leaves its black screen behind all the same.
- (void)tilthLeftFull:(NSNotification *)note {
    (void)note;
    later(0.1, ^{ leaves_full = nil; });
}

- (void)userNotificationCenter:(NSUserNotificationCenter *)center didActivateNotification:(NSUserNotification *)note {
    if (note.activationType != NSUserNotificationActivationTypeNone) push(TILTH_EVENT_NOTE_CLICK, 0);
    [center removeDeliveredNotification:note];
}

// macOS keeps one from an app that is in front to itself otherwise, and the streak's warning is
// sent then too.
- (BOOL)userNotificationCenter:(NSUserNotificationCenter *)center shouldPresentNotification:(NSUserNotification *)note {
    (void)center;
    (void)note;
    return YES;
}

@end

// None of those who call it keep it.
static TilthDeskListener *listener(void) {
    static TilthDeskListener *kept;
    if (!kept) kept = [[TilthDeskListener alloc] init];
    return kept;
}

// ---- the app in front ----

// The system's version as major * 1000 + minor.
int32_t tilth_desk_os_version(void) {
    @autoreleasepool {
        NSOperatingSystemVersion v = NSProcessInfo.processInfo.operatingSystemVersion;
        return (int32_t)(v.majorVersion * 1000 + v.minorVersion);
    }
}

int32_t tilth_desk_reduced_motion(void) {
    @autoreleasepool {
        return NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion ? 1 : 0;
    }
}

// The modifiers, from the session's own count of their changes, which needs no permission. One change with none more held was a key
// let go; two changes between two calls were a key pressed and let go.
int32_t tilth_desk_spare_keys(int32_t on) {
    static bool listens;
    static uint32_t changes;
    static CGEventFlags held;
    const CGEventFlags keys = kCGEventFlagMaskAlphaShift | kCGEventFlagMaskShift | kCGEventFlagMaskControl | kCGEventFlagMaskAlternate | kCGEventFlagMaskCommand;
    uint32_t count = CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState, kCGEventFlagsChanged);
    CGEventFlags now = CGEventSourceFlagsState(kCGEventSourceStateCombinedSessionState) & keys;
    uint32_t more = count - changes;
    bool pressed = listens && on && more && ((now & ~held) || more > 1u);
    listens = on != 0;
    changes = count;
    held = now;
    return pressed ? 1 : 0;
}

// The windows on screen, front to back, without the desktop's own.
static NSArray *window_list(void) {
    CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
    return list ? (NSArray *)CFBridgingRelease(list) : @[];
}

static bool number_at(NSDictionary *from, CFStringRef key, int64_t *value) {
    id said = from[(__bridge NSString *)key];
    if (![said isKindOfClass:NSNumber.class]) return false;
    *value = [(NSNumber *)said longLongValue];
    return true;
}

static NSString *string_at(NSDictionary *from, CFStringRef key) {
    id said = from[(__bridge NSString *)key];
    return [said isKindOfClass:NSString.class] ? said : nil;
}

// The list as the rules read it. NULL with none; to be freed.
static MacSeen *read_windows(NSArray *list, size_t *n) {
    *n = 0u;
    MacSeen *seen = list.count ? calloc(list.count, sizeof *seen) : NULL;
    if (!seen) return NULL;
    for (size_t i = 0u; i < list.count; i++) {
        NSDictionary *one = list[i];
        if (![one isKindOfClass:NSDictionary.class]) continue;
        MacSeen w = { .from = i };
        id bounds = one[(__bridge NSString *)kCGWindowBounds];
        CGRect at = CGRectZero;
        if (![bounds isKindOfClass:NSDictionary.class] ||
            !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)bounds, &at))
            continue;
        if (!number_at(one, kCGWindowNumber, &w.id) || !number_at(one, kCGWindowOwnerPID, &w.pid)) continue;
        (void)number_at(one, kCGWindowLayer, &w.level);
        w.at = (MacRect){ at.origin.x, at.origin.y, at.size.width, at.size.height };
        w.titled = string_at(one, kCGWindowName).length > 0u;
        const char *owner = string_at(one, kCGWindowOwnerName).UTF8String;
        if (owner) strlcpy(w.owner, owner, sizeof w.owner);
        seen[(*n)++] = w;
    }
    return seen;
}

static MacSays says(NSDictionary *session, NSString *key) {
    id said = session[key];
    return [said isKindOfClass:NSNumber.class] ? ([(NSNumber *)said boolValue] ? MAC_YES : MAC_NO) : MAC_UNSAID;
}

// Whether nobody can be at this session: the screen is locked, another user's session is in front,
// or the display sleeps. A Mac wakes itself now and then with the display off (Power Nap): programs
// run, and the app that was in front still is. True as well where there is no session at all (over
// ssh), where there is no window to read either.
static bool nobody_there(void) {
    CFDictionaryRef copied = CGSessionCopyCurrentDictionary();
    if (!copied) return true;
    NSDictionary *session = CFBridgingRelease(copied);
    return mac_session_away(says(session, @"CGSSessionScreenIsLocked"), says(session, @"kCGSSessionOnConsoleKey")) ||
           CGDisplayIsAsleep(CGMainDisplayID());
}

// Whether tccd, which keeps the permissions, says that Tilth has Accessibility now. False as well
// where it cannot be asked. Never prompts, and takes about 10 ms. The check is TCC.framework's own
// and undocumented, so it is looked up here: a macOS without it only leaves the answer out.
typedef Boolean (*TccCheck)(CFStringRef service, audit_token_t token, CFDictionaryRef options);

static bool tccd_allows(void) {
    static TccCheck tcc;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        void *library = dlopen("/System/Library/PrivateFrameworks/TCC.framework/TCC", RTLD_LAZY);
        void *found = library ? dlsym(library, "TCCAccessCheckAuditToken") : NULL;
        if (found) memcpy(&tcc, &found, sizeof tcc);
    });
    if (!tcc) return false;
    audit_token_t token = { { 0 } };
    mach_msg_type_number_t count = TASK_AUDIT_TOKEN_COUNT;
    if (task_info(mach_task_self(), TASK_AUDIT_TOKEN, (task_info_t)&token, &count) != KERN_SUCCESS) return false;
    return tcc(CFSTR("kTCCServiceAccessibility"), token, NULL) != 0;
}

// Whether macOS says that Tilth has the Accessibility permission. The system's own check can be an
// old no in a program that was running when the permission was given, so a no is checked with tccd.
// An old yes shows by itself: the apps refuse. Never prompts.
static bool trusted(void) { return AXIsProcessTrustedWithOptions(NULL) || tccd_allows(); }

// Looks in a row at which macOS did not let Tilth ask the app in front.
static uint8_t refused;

typedef struct Asking {
    AXUIElementRef app;
    double until;
    CFStringRef title;  // ours to let go of
} Asking;

// One attribute of an element, or macOS's error. The app it belongs to answers on its main thread,
// so one that is stuck is given up on when the look's time is over.
static AXError ask(AXUIElementRef element, CFStringRef attribute, double until, CFTypeRef *value) {
    *value = NULL;
    double left = until - now_s();
    // 0 would stand for the system's own limit, which is far longer.
    if (left < 0.01) return kAXErrorCannotComplete;
    (void)AXUIElementSetMessagingTimeout(element, (float)left);
    AXError error = AXUIElementCopyAttributeValue(element, attribute, value);
    return error == kAXErrorSuccess && !*value ? kAXErrorNoValue : error;
}

static int32_t ask_title(void *to, MacWindow which, bool *some) {
    Asking *a = to;
    CFTypeRef window = NULL, title = NULL;
    AXError error = ask(a->app, which == MAC_MAIN_WINDOW ? kAXMainWindowAttribute : kAXFocusedWindowAttribute, a->until, &window);
    if (error == kAXErrorSuccess && CFGetTypeID(window) == AXUIElementGetTypeID())
        error = ask((AXUIElementRef)window, kAXTitleAttribute, a->until, &title);
    if (window) CFRelease(window);
    if (title && CFGetTypeID(title) == CFStringGetTypeID() && CFStringGetLength(title) > 0) {
        a->title = title;
        *some = true;
    } else if (title) {
        CFRelease(title);
    }
    return (int32_t)error;
}

// The title of the window the user is in, by the Accessibility permission; nil without it, and for
// an app that says none. Never about Tilth itself, whose main thread is the one that asks.
static NSString *front_title(pid_t pid, bool *stuck) {
    *stuck = false;
    if (!trusted()) {
        refused = 0u;
        return nil;
    }
    // Long enough for most browsers busy with a page; the tracker passes over a look or two at one
    // that is not done.
    Asking a = { .app = AXUIElementCreateApplication(pid), .until = now_s() + 0.8 };
    if (!a.app) return nil;
    MacTitle said = mac_title_among(ask_title, &a);
    CFRelease(a.app);
    if (said != MAC_REFUSED) refused = 0u;
    else if (refused < UINT8_MAX) refused++;
    *stuck = said == MAC_STUCK;
    return a.title ? (NSString *)CFBridgingRelease(a.title) : nil;
}

int32_t tilth_desk_front(TilthFront *out, uint8_t *app, size_t app_room, uint8_t *title, size_t title_room) {
    *out = (TilthFront){ .pid = -1 };
    if (!NSThread.isMainThread) return -1;
    @autoreleasepool {
        if (nobody_there()) return 0;
        NSArray *list = window_list();
        size_t n = 0u;
        MacSeen *seen = read_windows(list, &n);
        NSRunningApplication *front = mac_saver_up(seen, n) ? nil : NSWorkspace.sharedWorkspace.frontmostApplication;
        NSString *name = front.bundleURL.path ?: front.localizedName;
        if (!name) {
            free(seen);
            return 0;
        }
        pid_t pid = front.processIdentifier;
        out->pid = pid;
        if (pid == getpid()) out->flags |= TILTH_FRONT_OWN;
        NSString *words = nil;
        MacRect at;
        ptrdiff_t titled;
        if (mac_working_window(seen, n, pid, &at, &titled)) {
            out->x = at.x;
            out->y = at.y;
            out->w = at.w;
            out->h = at.h;
            out->flags |= TILTH_FRONT_PLACE;
            if (titled >= 0) words = string_at(list[seen[titled].from], kCGWindowName);
        }
        free(seen);
        if (mac_asks_title(pid == getpid(), title_room)) {
            bool stuck;
            NSString *said = front_title(pid, &stuck);
            if (said.length) words = said;
            if (stuck && !words.length) out->flags |= TILTH_FRONT_UNANSWERED;
        }
        out->app_len = give_text(app, app_room, name);
        out->title_len = give_text(title, title_room, words);
        return 1;
    }
}

// This session's own input. The hardware's clock would hear another user's typing after a fast user
// switch.
int64_t tilth_desk_idle_ms(void) {
    return mac_idle_ms(CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateCombinedSessionState, kCGAnyInputEventType));
}

// Opening what is open already brings it to the front, and unlike asking the app itself macOS lets
// a program behind another do it.
int32_t tilth_desk_forward(int64_t pid) {
    if (pid <= 0 || pid > INT32_MAX) return 0;
    @autoreleasepool {
        NSString *bundle = [NSRunningApplication runningApplicationWithProcessIdentifier:(pid_t)pid].bundleURL.path;
        return bundle && open_with_finder(bundle, nil) ? 1 : 0;
    }
}

// ---- Tilth's own main window ----

// The one with a title bar. Panels and AppKit's own windows are not it.
static NSWindow *main_window(void) {
    if (!at_home()) return nil;
    for (NSWindow *w in NSApp.windows)
        if ((w.styleMask & NSWindowStyleMaskTitled) && ![w isKindOfClass:NSPanel.class] && (w.visible || w.miniaturized)) return w;
    return nil;
}

int32_t tilth_desk_own(void) {
    @autoreleasepool {
        NSWindow *w = main_window();
        if (!w) return 0;
        int32_t how = TILTH_OWN_THERE;
        if (w.miniaturized) how |= TILTH_OWN_MINIMIZED;
        if ((w.styleMask & NSWindowStyleMaskFullScreen) || w == leaves_full || w == enters_full) how |= TILTH_OWN_FULL;
        return how;
    }
}

int32_t tilth_desk_set_own(int32_t how) {
    @autoreleasepool {
        NSWindow *w = main_window();
        if (!w) return 0;
        // It is a switch: one that is leaving already would be sent back in, and one still on its way in
        // does not hear it.
        if (how & TILTH_OWN_LEAVE_FULL) {
            if (w == enters_full) out_once_in = true;
            else if ((w.styleMask & NSWindowStyleMaskFullScreen) && w != leaves_full) [w toggleFullScreen:nil];
        }
        if (how & TILTH_OWN_RAISE) {
            if (w.miniaturized) [w deminiaturize:nil];
            [w makeKeyAndOrderFront:nil];
            [NSApp activateIgnoringOtherApps:YES];
            // macOS 14 and later let a program behind another do that only when it was asked to come forward.
            (void)tilth_desk_forward((int64_t)getpid());
        }
        return 1;
    }
}

void tilth_desk_open_panels(void) {}

// ---- screens ----

// AppKit counts from the foot of the first screen upward, and desk.h from its top down.
static double first_top(void) { return NSMaxY(NSScreen.screens.firstObject.frame); }

size_t tilth_desk_screens(TilthScreen *out, size_t room) {
    if (!at_home()) return 0u;
    @autoreleasepool {
        size_t n = 0u;
        double top = first_top();
        for (NSScreen *screen in NSScreen.screens) {
            NSRect all = screen.frame, work = screen.visibleFrame;
            if (out && n < room)
                out[n] = (TilthScreen){
                    .x = NSMinX(all),
                    .y = top - NSMaxY(all),
                    .w = NSWidth(all),
                    .h = NSHeight(all),
                    .work_x = NSMinX(work),
                    .work_y = top - NSMaxY(work),
                    .work_w = NSWidth(work),
                    .work_h = NSHeight(work),
                    .scale = 1.0,
                };
            n++;
        }
        return n;
    }
}

int32_t tilth_desk_pointer(double *x, double *y) {
    *x = 0;
    *y = 0;
    if (!at_home()) return 0;
    @autoreleasepool {
        if (!NSScreen.screens.count) return 0;
        NSPoint at = NSEvent.mouseLocation;
        *x = at.x;
        *y = first_top() - at.y;
        return 1;
    }
}

// ---- the keyboard's layout ----

// The user's own layout, and the last Latin one for when that says nothing. macOS ends an app that
// reads them away from the main thread. To be let go of.
static TISInputSourceRef layout_source(int which) {
    return which == 0 ? TISCopyCurrentKeyboardLayoutInputSource() : TISCopyCurrentASCIICapableKeyboardLayoutInputSource();
}

static const UCKeyboardLayout *layout_data(TISInputSourceRef source) {
    CFDataRef data = source ? (CFDataRef)TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) : NULL;
    return data ? (const UCKeyboardLayout *)(const void *)CFDataGetBytePtr(data) : NULL;
}

// What the key at `place` types with Carbon's modifiers held, without blanks at its ends. Returns
// its length in `text`. An accent that waits for its letter is given as itself.
static size_t typed(const UCKeyboardLayout *layout, int32_t place, UInt32 modifiers, UniChar text[8]) {
    UInt32 dead = 0;
    UniCharCount length = 0;
    OSStatus status = UCKeyTranslate(layout, (UInt16)place, kUCKeyActionDown, (modifiers >> 8) & 0xff, LMGetKbdType(),
                                     kUCKeyTranslateNoDeadKeysMask, &dead, 8, &length, text);
    if (status != noErr) return 0u;
    size_t n = length < 8u ? (size_t)length : 8u;
    const uint16_t *rest = mac_trim(text, &n);
    memmove(text, rest, n * sizeof *text);
    return n;
}

size_t tilth_desk_key_types(uint32_t mods, uint32_t key, int32_t place, uint8_t *out, size_t room) {
    (void)key;
    if (place < 0 || place > 127 || !NSThread.isMainThread) return 0u;
    @autoreleasepool {
        NSString *words = nil;
        UInt32 held = (mods & TILTH_ALT ? optionKey : 0u) | (mods & TILTH_SHIFT ? shiftKey : 0u);
        for (int i = 0; i < 2 && !words; i++) {
            TISInputSourceRef source = layout_source(i);
            const UCKeyboardLayout *layout = layout_data(source);
            UniChar text[8];
            size_t n = layout ? typed(layout, place, held, text) : 0u;
            if (n) words = [NSString stringWithCharacters:text length:n];
            if (source) CFRelease(source);
        }
        return give_text(out, room, words);
    }
}

uint32_t tilth_desk_key_at(int32_t place) {
    if (place < 0 || place > 127 || !NSThread.isMainThread) return 0u;
    // All keys go by one layout: the first that has data.
    for (int i = 0; i < 2; i++) {
        TISInputSourceRef source = layout_source(i);
        const UCKeyboardLayout *layout = layout_data(source);
        uint32_t printed = 0u;
        if (layout) {
            UniChar text[8];
            size_t n = typed(layout, place, 0u, text);
            printed = mac_only(text, n);
        }
        if (source) CFRelease(source);
        if (layout) return printed;
    }
    return 0u;
}

// ---- hotkeys ----

enum { HOTKEYS = 16, CARBON = cmdKey | shiftKey | optionKey | controlKey };
static const OSType SIGNATURE = 'Tlth';

// What is held, by the keys it was asked for with. `number` is what macOS knows it by.
static struct Held {
    EventHotKeyRef ref;
    uint32_t mods, key;
    int32_t id;
    UInt32 number;
} held[HOTKEYS];

static UInt32 carbon_of(uint32_t mods) {
    return (mods & TILTH_CTRL ? controlKey : 0u) | (mods & TILTH_ALT ? optionKey : 0u) | (mods & TILTH_SHIFT ? shiftKey : 0u) |
           (mods & TILTH_CMD ? cmdKey : 0u);
}

// The virtual key code of a key, -1 when a Mac has no such key. A letter or digit is where Blood
// found it on the user's layout, else where a US keyboard has it.
static int32_t code_of(uint32_t key, int32_t place) {
    static const uint8_t LETTERS[26] = {
        kVK_ANSI_A, kVK_ANSI_B, kVK_ANSI_C, kVK_ANSI_D, kVK_ANSI_E, kVK_ANSI_F, kVK_ANSI_G, kVK_ANSI_H, kVK_ANSI_I,
        kVK_ANSI_J, kVK_ANSI_K, kVK_ANSI_L, kVK_ANSI_M, kVK_ANSI_N, kVK_ANSI_O, kVK_ANSI_P, kVK_ANSI_Q, kVK_ANSI_R,
        kVK_ANSI_S, kVK_ANSI_T, kVK_ANSI_U, kVK_ANSI_V, kVK_ANSI_W, kVK_ANSI_X, kVK_ANSI_Y, kVK_ANSI_Z,
    };
    static const uint8_t DIGITS[10] = {
        kVK_ANSI_0, kVK_ANSI_1, kVK_ANSI_2, kVK_ANSI_3, kVK_ANSI_4, kVK_ANSI_5, kVK_ANSI_6, kVK_ANSI_7, kVK_ANSI_8, kVK_ANSI_9,
    };
    static const uint8_t FUNCTIONS[20] = {
        kVK_F1,  kVK_F2,  kVK_F3,  kVK_F4,  kVK_F5,  kVK_F6,  kVK_F7,  kVK_F8,  kVK_F9,  kVK_F10,
        kVK_F11, kVK_F12, kVK_F13, kVK_F14, kVK_F15, kVK_F16, kVK_F17, kVK_F18, kVK_F19, kVK_F20,
    };
    static const uint8_t NAMED[14] = {
        kVK_Space, kVK_Tab, kVK_Return, kVK_Delete, kVK_Help, kVK_ForwardDelete, kVK_Home,
        kVK_End, kVK_PageUp, kVK_PageDown, kVK_UpArrow, kVK_DownArrow, kVK_LeftArrow, kVK_RightArrow,
    };
    bool letter = key >= 'A' && key <= 'Z', digit = key >= '0' && key <= '9';
    if (letter || digit) return place >= 0 && place <= 127 ? place : letter ? LETTERS[key - 'A'] : DIGITS[key - '0'];
    if (key > TILTH_KEY_F && key <= TILTH_KEY_F + 20u) return FUNCTIONS[key - TILTH_KEY_F - 1u];
    if (key >= TILTH_KEY_NAMED && key < TILTH_KEY_NAMED + 14u) return NAMED[key - TILTH_KEY_NAMED];
    return -1;
}

// Whether the combination is one of the shortcuts under Keyboard in System Settings, and on. macOS
// takes such a hotkey and then never sends it.
static bool system_has(int32_t code, UInt32 modifiers) {
    CFArrayRef copied = NULL;
    if (CopySymbolicHotKeys(&copied) != noErr || !copied) return false;
    NSArray *list = CFBridgingRelease(copied);
    for (NSDictionary *one in list) {
        int64_t on, at, with;
        if (![one isKindOfClass:NSDictionary.class]) continue;
        if (!number_at(one, kHISymbolicHotKeyEnabled, &on) || !number_at(one, kHISymbolicHotKeyCode, &at) ||
            !number_at(one, kHISymbolicHotKeyModifiers, &with))
            continue;
        if (on && at == code && (with & CARBON) == (int64_t)modifiers) return true;
    }
    return false;
}

static OSStatus hotkey_pressed(EventHandlerCallRef next, EventRef event, void *none) {
    (void)next;
    (void)none;
    EventHotKeyID which = { 0 };
    OSStatus status = GetEventParameter(event, kEventParamDirectObject, typeEventHotKeyID, NULL, sizeof which, NULL, &which);
    // One of the window package's own goes on to its handler.
    if (status != noErr || which.signature != SIGNATURE) return eventNotHandledErr;
    for (size_t i = 0u; i < HOTKEYS; i++)
        if (held[i].ref && held[i].number == which.id) push(TILTH_EVENT_HOTKEY, held[i].id);
    return noErr;
}

int32_t tilth_desk_hotkey_hold(int32_t id, uint32_t mods, uint32_t key, int32_t place) {
    static bool listens;
    static UInt32 numbers;
    if (!at_home()) return TILTH_NO_KEYS;
    @autoreleasepool {
        int32_t code = code_of(key, place);
        if (code < 0) return TILTH_REFUSED;
        size_t spare = HOTKEYS;
        for (size_t i = 0u; i < HOTKEYS; i++) {
            if (!held[i].ref) spare = i;
            else if (held[i].mods == mods && held[i].key == key) return held[i].id == id ? TILTH_HELD : TILTH_TAKEN;
        }
        if (spare == HOTKEYS) return TILTH_REFUSED;
        UInt32 modifiers = carbon_of(mods);
        if (system_has(code, modifiers)) return TILTH_TAKEN;
        if (!listens) {
            EventTypeSpec what = { kEventClassKeyboard, kEventHotKeyPressed };
            if (InstallEventHandler(GetApplicationEventTarget(), hotkey_pressed, 1, &what, NULL, NULL) != noErr) return TILTH_NO_KEYS;
            listens = true;
        }
        EventHotKeyID number = { .signature = SIGNATURE, .id = ++numbers };
        EventHotKeyRef ref = NULL;
        // It fails only when an app holds the keys for itself alone, and says no more than that.
        if (RegisterEventHotKey((UInt32)code, modifiers, number, GetApplicationEventTarget(), 0, &ref) != noErr || !ref) return TILTH_TAKEN;
        held[spare] = (struct Held){ .ref = ref, .mods = mods, .key = key, .id = id, .number = number.id };
        return TILTH_HELD;
    }
}

// By the keys alone: the layout, and so the place, may have changed since.
void tilth_desk_hotkey_release(uint32_t mods, uint32_t key, int32_t place) {
    (void)place;
    if (!NSThread.isMainThread) return;
    for (size_t i = 0u; i < HOTKEYS; i++) {
        if (!held[i].ref || held[i].mods != mods || held[i].key != key) continue;
        (void)UnregisterEventHotKey(held[i].ref);
        held[i] = (struct Held){ 0 };
    }
}

// ---- the menu bar's icon ----

static NSStatusItem *item;
static NSMenu *menu;       // the same one for good, so that one that is open changes its words
static NSString *tip;
static NSMutableArray<NSMenuItem *> *lines;  // what is being put together

int32_t tilth_desk_tray_show(const uint8_t *rgba, size_t len, uint32_t w, uint32_t h, uint32_t flags) {
    if (!rgba || !w || !h || w > 4096u || h > 4096u || len < (size_t)w * h * 4u || !at_home()) return 0;
    @autoreleasepool {
        NSBitmapImageRep *dots = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL
                                                                         pixelsWide:w
                                                                         pixelsHigh:h
                                                                      bitsPerSample:8
                                                                    samplesPerPixel:4
                                                                           hasAlpha:YES
                                                                           isPlanar:NO
                                                                     colorSpaceName:NSDeviceRGBColorSpace
                                                                       bitmapFormat:NSBitmapFormatAlphaNonpremultiplied
                                                                        bytesPerRow:(NSInteger)w * 4
                                                                       bitsPerPixel:32];
        if (!dots.bitmapData) return 0;
        memcpy(dots.bitmapData, rgba, (size_t)w * h * 4u);
        // 18 points high, as the menu bar's own icons are, whatever the picture's size.
        NSSize size = NSMakeSize(18.0 * w / h, 18.0);
        NSImage *image = [[NSImage alloc] initWithSize:size];
        [image addRepresentation:dots];
        dots.size = size;
        image.template = (flags & TILTH_TRAY_TEMPLATE) != 0u;
        if (!item) {
            item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
            if (menu) item.menu = menu;
        }
        item.button.image = image;
        item.button.imagePosition = NSImageOnly;
        item.button.toolTip = tip;
        return item.button ? 1 : 0;
    }
}

void tilth_desk_tray_tip(const uint8_t *text, size_t len) {
    if (!NSThread.isMainThread) return;
    @autoreleasepool {
        tip = text_of(text, len);
        item.button.toolTip = tip;
    }
}

void tilth_desk_tray_menu_begin(void) {
    if (NSThread.isMainThread) lines = [NSMutableArray array];
}

void tilth_desk_tray_menu_line(int32_t id, uint32_t flags, const uint8_t *text, size_t len) {
    if (!lines || !NSThread.isMainThread) return;
    @autoreleasepool {
        if (flags & TILTH_LINE_SEPARATOR) {
            [lines addObject:NSMenuItem.separatorItem];
            return;
        }
        NSMenuItem *line = [[NSMenuItem alloc] initWithTitle:text_of(text, len) action:@selector(tilthPickLine:) keyEquivalent:@""];
        line.target = listener();
        line.tag = id;
        line.enabled = (flags & TILTH_LINE_ENABLED) != 0u;
        line.state = flags & TILTH_LINE_CHECKED ? NSControlStateValueOn : NSControlStateValueOff;
        [lines addObject:line];
    }
}

void tilth_desk_tray_menu_end(void) {
    if (!lines || !NSThread.isMainThread) return;
    @autoreleasepool {
        if (!menu) {
            menu = [[NSMenu alloc] initWithTitle:@""];
            // Else AppKit turns the lines on by itself.
            menu.autoenablesItems = NO;
        }
        for (NSUInteger i = 0u; i < lines.count; i++) {
            NSMenuItem *line = lines[i];
            NSMenuItem *old = i < (NSUInteger)menu.numberOfItems ? [menu itemAtIndex:(NSInteger)i] : nil;
            if (old && old.separatorItem == line.separatorItem) {
                // The line that is there takes the new words, so a menu that is open stays as it is.
                if (line.separatorItem) continue;
                if (![old.title isEqualToString:line.title]) old.title = line.title;
                old.tag = line.tag;
                old.enabled = line.enabled;
                old.state = line.state;
                continue;
            }
            if (old) [menu removeItemAtIndex:(NSInteger)i];
            [menu insertItem:line atIndex:(NSInteger)i];
        }
        while (menu.numberOfItems > (NSInteger)lines.count) [menu removeItemAtIndex:menu.numberOfItems - 1];
        lines = nil;
        if (item && item.menu != menu) item.menu = menu;
    }
}

void tilth_desk_tray_hide(void) {
    if (!item || !NSThread.isMainThread) return;
    @autoreleasepool {
        [NSStatusBar.systemStatusBar removeStatusItem:item];
        item = nil;
    }
}

// ---- notifications ----

// nil for a program that is in no app bundle: it has no name to send them under.
static NSUserNotificationCenter *center(void) {
    NSUserNotificationCenter *found = NSUserNotificationCenter.defaultUserNotificationCenter;
    if (found && found.delegate != listener()) found.delegate = listener();
    return found;
}

// The first one makes macOS ask the user whether Tilth may.
int32_t tilth_desk_notify(const uint8_t *title, size_t title_len, const uint8_t *body, size_t body_len) {
    if (!at_home()) return 0;
    @autoreleasepool {
        NSUserNotificationCenter *to = center();
        if (!to) return 0;
        NSUserNotification *note = [[NSUserNotification alloc] init];
        note.title = text_of(title, title_len);
        note.informativeText = text_of(body, body_len);
        note.hasActionButton = NO;
        [to deliverNotification:note];
        return 1;
    }
}

// ---- launch at login ----

// Blood keeps the launch agent. The user may have turned it off under Login Items in System
// Settings: macOS keeps that to itself and leaves the file there. Any other answer is no: a file it
// has not looked at yet still works.
int32_t tilth_desk_login(const uint8_t *name, size_t name_len) {
    @autoreleasepool {
        if (@available(macOS 13.0, *)) {
            NSString *entry = [NSString stringWithFormat:@"Library/LaunchAgents/%@.plist", text_of(name, name_len)];
            NSString *file = [home_folder() stringByAppendingPathComponent:entry];
            if ([SMAppService statusForLegacyURL:[NSURL fileURLWithPath:file]] == SMAppServiceStatusRequiresApproval) return TILTH_LOGIN_ASK;
        }
        return TILTH_LOGIN_FILE;
    }
}

// Only Windows needs it: here turning it on or off is writing the file.
int32_t tilth_desk_set_login(int32_t on, const uint8_t *name, size_t name_len, const uint8_t *exe, size_t exe_len) {
    (void)on;
    (void)name;
    (void)name_len;
    (void)exe;
    (void)exe_len;
    return 0;
}

// ---- one copy ----

// The lock lives as long as this descriptor, which is never closed.
static int lock_fd = -1, door_fd = -1;
static dispatch_source_t door_source;

static int open_dir(const uint8_t *dir, size_t len) {
    char path[PATH_MAX];
    if (!dir || len == 0u || len >= sizeof path || memchr(dir, 0, len)) return -1;
    memcpy(path, dir, len);
    path[len] = 0;
    return open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
}

// The door is a socket in the folder. A socket's path has room for 103 bytes and a home folder may
// be longer; then it is in the user's own temporary folder, named after the folder it stands for.
static bool door(int at, const uint8_t *dir, size_t len, struct sockaddr_un *name) {
    static const char FILE_NAME[] = "/tilth.sock";
    *name = (struct sockaddr_un){ .sun_family = AF_UNIX, .sun_len = sizeof *name };
    size_t room = sizeof name->sun_path;
    if (len + sizeof FILE_NAME <= room) {
        memcpy(name->sun_path, dir, len);
        memcpy(name->sun_path + len, FILE_NAME, sizeof FILE_NAME);
        return true;
    }
    struct stat of;
    char own[PATH_MAX];
    size_t n = confstr(_CS_DARWIN_USER_DIR, own, sizeof own);
    if (n == 0u || n > sizeof own || fstat(at, &of) != 0) return false;
    int wrote = snprintf(name->sun_path, room, "%s/tilth-%llx-%llx.sock", own, (unsigned long long)(uint32_t)of.st_dev, (unsigned long long)of.st_ino);
    return wrote > 0 && (size_t)wrote < room;
}

static int door_socket(void) {
    int fd = socket(AF_UNIX, SOCK_DGRAM, 0);
    if (fd < 0) return -1;
    (void)fcntl(fd, F_SETFD, FD_CLOEXEC);
    (void)fcntl(fd, F_SETFL, O_NONBLOCK);
    int yes = 1;
    (void)setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, sizeof yes);
    return fd;
}

static void door_hear(void) {
    char word[16];
    for (ssize_t n; door_fd >= 0 && (n = recv(door_fd, word, sizeof word, 0)) >= 0;)
        if (n == 4 && !memcmp(word, "show", 4u)) push(TILTH_EVENT_SHOW, 0);
}

int32_t tilth_desk_first(const uint8_t *dir, size_t dir_len) {
    if (lock_fd >= 0) return 1;
    int at = open_dir(dir, dir_len);
    if (at < 0) return -1;
    int fd = openat(at, "tilth.lock", O_RDWR | O_CREAT | O_CLOEXEC, 0600);
    int32_t said = -1;
    if (fd >= 0) {
        int got;
        do got = flock(fd, LOCK_EX | LOCK_NB);
        while (got != 0 && errno == EINTR);
        said = got == 0 ? 1 : errno == EWOULDBLOCK ? 0 : -1;
        if (said == 1) lock_fd = fd;
        else close(fd);
    }
    struct sockaddr_un name;
    if (said == 1 && door(at, dir, dir_len, &name)) {
        // A door that a crash left behind has nobody at it, or this copy would not have the lock.
        (void)unlink(name.sun_path);
        door_fd = door_socket();
        if (door_fd >= 0 && bind(door_fd, (const struct sockaddr *)&name, sizeof name) == 0) {
            (void)chmod(name.sun_path, 0600);
            door_source = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, (uintptr_t)door_fd, 0, dispatch_get_main_queue());
            if (door_source) {
                dispatch_source_set_event_handler(door_source, ^{ door_hear(); });
                dispatch_resume(door_source);
            }
        } else if (door_fd >= 0) {
            close(door_fd);
            door_fd = -1;
        }
    }
    close(at);
    return said;
}

int32_t tilth_desk_ask_first(const uint8_t *dir, size_t dir_len) {
    int at = open_dir(dir, dir_len);
    if (at < 0) return 0;
    struct sockaddr_un name;
    int fd = door(at, dir, dir_len, &name) ? door_socket() : -1;
    bool told = fd >= 0 && sendto(fd, "show", 4u, 0, (const struct sockaddr *)&name, sizeof name) == 4;
    if (fd >= 0) close(fd);
    close(at);
    return told ? 1 : 0;
}

// ---- apps, folders and this program ----

// One app: its name, a 0, the bundle's path or nothing, a 0.
static void add_app(NSMutableData *to, NSString *name, NSString *path) {
    const char *name_utf8 = name.UTF8String, *path_utf8 = path.UTF8String;
    if (!name_utf8 && !path_utf8) return;
    if (!name_utf8) name_utf8 = "";
    if (!path_utf8) path_utf8 = "";
    [to appendBytes:name_utf8 length:strlen(name_utf8) + 1u];
    [to appendBytes:path_utf8 length:strlen(path_utf8) + 1u];
}

// The name Finder shows for a bundle, in the user's language.
static NSString *shown_name(NSString *path) {
    NSString *name = [NSFileManager.defaultManager displayNameAtPath:path];
    // With "Show all filename extensions" on, Finder shows this one too.
    if ([name hasSuffix:@".app"]) return [name substringToIndex:name.length - 4u];
    return name.length ? name : path.lastPathComponent.stringByDeletingPathExtension;
}

// The apps with a Dock icon, by their bundle, or by their name when they have none, as the app in
// front is read.
size_t tilth_desk_running(uint8_t *out, size_t room) {
    @autoreleasepool {
        NSMutableData *all = [NSMutableData data];
        for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
            if (app.activationPolicy != NSApplicationActivationPolicyRegular || app.processIdentifier == getpid()) continue;
            NSString *path = app.bundleURL.path;
            add_app(all, path ? shown_name(path) : app.localizedName, path);
        }
        return give(out, room, all.bytes, all.length);
    }
}

// The bundles in a folder and, `deep` levels down, in the folders there. Links to folders are not
// followed, and the walk ends with its entries or its time.
static void find_apps(NSString *folder, int deep, int *left, double until, NSMutableData *to) {
    NSFileManager *files = NSFileManager.defaultManager;
    for (NSString *name in [files contentsOfDirectoryAtPath:folder error:NULL]) {
        if (*left == 0 || now_s() > until) return;
        --*left;
        if ([name hasPrefix:@"."]) continue;
        @autoreleasepool {
            NSString *path = [folder stringByAppendingPathComponent:name];
            struct stat is;
            if ([name.pathExtension caseInsensitiveCompare:@"app"] == NSOrderedSame) add_app(to, shown_name(path), path);
            else if (deep > 0 && lstat(path.fileSystemRepresentation, &is) == 0 && S_ISDIR(is.st_mode))
                find_apps(path, deep - 1, left, until, to);
        }
    }
}

size_t tilth_desk_installed(uint8_t *out, size_t room) {
    // A list longer than the room is asked for again at once: the same one is given then.
    static pthread_mutex_t one = PTHREAD_MUTEX_INITIALIZER;
    static NSData *last;
    static double last_at;
    pthread_mutex_lock(&one);
    size_t len;
    @autoreleasepool {
        if (!last || now_s() - last_at > 2.0) {
            NSMutableData *all = [NSMutableData data];
            NSArray<NSString *> *folders = @[
                @"/Applications",
                @"/System/Applications",
                // Safari, which macOS 13 and later keep apart from the rest and show with them.
                @"/System/Cryptexes/App/System/Applications",
                [home_folder() stringByAppendingPathComponent:@"Applications"],
            ];
            int left = 5000;
            double until = now_s() + 3.0;
            // One level down: Utilities, and the folders some apps come in.
            for (NSString *folder in folders) find_apps(folder, 1, &left, until, all);
            last = all;
            last_at = now_s();
        }
        len = give(out, room, last.bytes, last.length);
        if (len <= room) last = nil;
    }
    pthread_mutex_unlock(&one);
    return len;
}

size_t tilth_desk_folder(int32_t which, uint8_t *out, size_t room) {
    @autoreleasepool {
        NSString *home = home_folder();
        switch (which) {
            case TILTH_FOLDER_HOME: return give_text(out, room, home);
            case TILTH_FOLDER_DATA: return give_text(out, room, [home stringByAppendingPathComponent:@"Library/Application Support"]);
            case TILTH_FOLDER_DOWNLOADS: return give_text(out, room, [home stringByAppendingPathComponent:@"Downloads"]);
            default: return 0u;
        }
    }
}

size_t tilth_desk_exe(uint8_t *out, size_t room) {
    char said[PATH_MAX], whole[PATH_MAX];
    uint32_t size = sizeof said;
    if (_NSGetExecutablePath(said, &size) != 0) return 0u;
    const char *path = realpath(said, whole) ? whole : said;
    return give(out, room, path, strlen(path));
}

int64_t tilth_desk_pid(void) { return getpid(); }

// ---- the file dialog ----

// The one that is open, and what came of the last. It is a window like any other, so the run loop goes on while it is up.
static NSOpenPanel *dialog;
static NSString *dialog_path;
static bool dialog_failed;

int32_t tilth_desk_dialog_open(const uint8_t *title, size_t len) {
    if (!at_home()) return 0;
    if (dialog) {
        tilth_desk_dialog_raise();
        return 1;
    }
    @autoreleasepool {
        NSOpenPanel *panel = [NSOpenPanel openPanel];
        if (!panel) return 0;
        // An open panel has no title bar to say it in.
        panel.message = text_of(title, len);
        panel.canChooseFiles = YES;
        panel.canChooseDirectories = NO;
        panel.allowsMultipleSelection = NO;
        panel.allowedContentTypes = @[ UTTypeJSON ];
        dialog = panel;
        [panel beginWithCompletionHandler:^(NSModalResponse said) {
            NSString *path = said == NSModalResponseOK ? dialog.URL.path : nil;
            dialog_failed = said == NSModalResponseOK && !path;
            dialog_path = [path copy];
            dialog = nil;
            push(TILTH_EVENT_PICKED, 0);
        }];
        return 1;
    }
}

void tilth_desk_dialog_raise(void) { [dialog makeKeyAndOrderFront:nil]; }

int64_t tilth_desk_dialog_picked(uint8_t *out, size_t room) {
    if (dialog_failed) return -1;
    return (int64_t)give_text(out, room, dialog_path);
}

void tilth_desk_dialog_drop(void) { [dialog cancel:nil]; }

// ---- the permission for window titles ----

// Whether Tilth has the Accessibility permission, and apps do not refuse it all the same.
static bool may_ask_apps(void) { return mac_allowed(trusted(), refused, refused > 0u && mac_by_app(tilth_desk_os_version())); }

int32_t tilth_desk_titles(void) { return may_ask_apps() || CGPreflightScreenCaptureAccess() ? TILTH_TITLES_ON : TILTH_TITLES_OFF; }

// One press at a time.
static bool asking;

static void asked(bool up) {
    asking = false;
    push(TILTH_EVENT_ASKED, up ? 1 : 0);
}

// Looks for macOS's prompt every 150 ms. Where none comes up in a second and a half, as on a Mac
// that has asked before, the pane of System Settings is opened.
static void watch_prompt(NSData *before, int looks) {
    later(0.15, ^{
        size_t n = 0u;
        MacSeen *seen = read_windows(window_list(), &n);
        bool up = mac_prompt_showed(before.bytes, before.length / sizeof(int64_t), seen, n, getpid());
        free(seen);
        if (!up && looks > 1) {
            watch_prompt(before, looks - 1);
            return;
        }
        if (up) {
            asked(true);
            return;
        }
        NSString *pane = @"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
        if (!open_with_finder(pane, ^(bool opened) { asked(opened); })) asked(false);
    });
}

int32_t tilth_desk_ask_titles(void) {
    if (!at_home()) return TILTH_ASK_NO;
    if (asking || tilth_desk_titles() == TILTH_TITLES_ON) return TILTH_ASK_UP;
    @autoreleasepool {
        size_t n = 0u;
        MacSeen *seen = read_windows(window_list(), &n);
        NSMutableData *before = [NSMutableData data];
        for (size_t i = 0u; i < n; i++) [before appendBytes:&seen[i].id length:sizeof seen[i].id];
        free(seen);
        NSDictionary *options = @{ (__bridge NSString *)kAXTrustedCheckOptionPrompt : @YES };
        (void)AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options);
        asking = true;
        watch_prompt(before, 10);
        return TILTH_ASK_LATER;
    }
}

// ---- App Nap ----

// The Mac may still go to sleep. Asking twice is asking once.
void tilth_desk_stay_awake(int32_t on) {
    static id<NSObject> activity;
    if (!NSThread.isMainThread || (activity != nil) == (on != 0)) return;
    @autoreleasepool {
        NSProcessInfo *process = NSProcessInfo.processInfo;
        if (on) {
            activity = [process beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep reason:@"Counting study time"];
        } else {
            [process endActivity:activity];
            activity = nil;
        }
    }
}

// ---- the Dock, and Tilth's own windows ----

static bool want_dock;

static bool in_dock(void) { return NSApp.activationPolicy == NSApplicationActivationPolicyRegular; }

// Brings the garden's window to the front of everything, out of the Dock if it was put there. One
// that is not on the screen is left alone: the app shows it itself. The widget and the overlay are
// panels.
static void front_garden(void) {
    for (NSWindow *window in NSApp.windows) {
        if ([window isKindOfClass:NSPanel.class] || !(window.styleMask & NSWindowStyleMaskTitled)) continue;
        if (!window.visible && !window.miniaturized) continue;
        if (window.miniaturized) [window deminiaturize:nil];
        [window makeKeyAndOrderFront:nil];
        [NSApp activateIgnoringOtherApps:YES];
        [window orderFrontRegardless];
        return;
    }
}

static void into_dock(void) {
    if (!want_dock) return;
    (void)[NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    front_garden();
    // Coming into the Dock takes macOS a moment, and may put the window behind again.
    later(0.1, ^{
        if (want_dock) front_garden();
    });
}

// Shown: called whenever the garden is opened. Hidden: called once its window is out of sight, or at
// the start before there is one.
void tilth_desk_dock(int32_t shown) {
    if (!at_home()) return;
    @autoreleasepool {
        want_dock = shown != 0;
        if (want_dock) {
            if (NSApp.hidden) [NSApp unhideWithoutActivation];
            if (in_dock()) {
                front_garden();
            } else if (NSApp.active) {
                // An app that is in front already gets no menu bar when it comes into the Dock. So
                // the Dock has the front for a moment.
                [[NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.apple.dock"].firstObject
                    activateWithOptions:NSApplicationActivateIgnoringOtherApps];
                later(0.01, ^{ into_dock(); });
            } else {
                into_dock();
            }
            return;
        }
        if (NSApp.activationPolicy == NSApplicationActivationPolicyAccessory) return;
        if (!NSApp.active) {
            (void)[NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
            if (NSApp.hidden) [NSApp unhideWithoutActivation];
            return;
        }
        // Hiding gives the keyboard back to the app behind. Cmd+W lights its menu's title for a
        // moment, and the menu bar would keep it lit without the wait. Then Tilth is shown again, as
        // an app with no window but the widget, so that VoiceOver can read that.
        [NSApp hide:nil];
        later(0.25, ^{
            if (want_dock) return;
            (void)[NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
            if (NSApp.hidden) [NSApp unhideWithoutActivation];
        });
    }
}

// About and Settings at the top of the app's own menu, over what the window package put there.
static void fill_app_menu(NSMenu *own) {
    NSMenuItem *about = [[NSMenuItem alloc] initWithTitle:@"About Tilth" action:@selector(orderFrontStandardAboutPanel:) keyEquivalent:@""];
    about.target = NSApp;
    NSMenuItem *settings = [[NSMenuItem alloc] initWithTitle:@"Settings..." action:@selector(tilthPickSettings:) keyEquivalent:@","];
    settings.keyEquivalentModifierMask = NSEventModifierFlagCommand;
    settings.target = listener();
    [own insertItem:about atIndex:0];
    [own insertItem:NSMenuItem.separatorItem atIndex:1];
    [own insertItem:settings atIndex:2];
    [own insertItem:NSMenuItem.separatorItem atIndex:3];
}

// What can only be done once the window package has started the app, which its menu bar shows, and
// done again for what it makes later. Cheap when there is nothing to do.
static void settle(void) {
    static __weak NSMenu *filled;
    static bool listens;
    NSMenu *own = NSApp.mainMenu.itemArray.firstObject.submenu;
    if (!own) return;
    if (own != filled) {
        fill_app_menu(own);
        filled = own;
    }
    if (!listens) {
        listens = true;
        // A click on a notification from before this start is heard too.
        (void)center();
        [NSAppleEventManager.sharedAppleEventManager setEventHandler:listener()
                                                         andSelector:@selector(tilthReopen:withReply:)
                                                       forEventClass:kCoreEventClass
                                                          andEventID:kAEReopenApplication];
        NSNotificationCenter *told = NSNotificationCenter.defaultCenter;
        [told addObserver:listener() selector:@selector(tilthEntersFull:) name:NSWindowWillEnterFullScreenNotification object:nil];
        [told addObserver:listener() selector:@selector(tilthEnteredFull:) name:NSWindowDidEnterFullScreenNotification object:nil];
        [told addObserver:listener() selector:@selector(tilthLeavesFull:) name:NSWindowWillExitFullScreenNotification object:nil];
        [told addObserver:listener() selector:@selector(tilthLeftFull:) name:NSWindowDidExitFullScreenNotification object:nil];
    }
    // Tilth's own panels, the widget and the overlay, which the window package puts on every desktop.
    // Closing the garden and Cmd+H hide the app; these stay. Cmd+` passes them by.
    for (NSWindow *window in NSApp.windows) {
        if (![window isKindOfClass:NSPanel.class] || !(window.styleMask & NSWindowStyleMaskNonactivatingPanel)) continue;
        NSWindowCollectionBehavior where = window.collectionBehavior;
        if (!(where & NSWindowCollectionBehaviorCanJoinAllSpaces)) continue;
        NSWindowCollectionBehavior should = (where & ~(NSWindowCollectionBehavior)NSWindowCollectionBehaviorParticipatesInCycle) |
                                            NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorIgnoresCycle;
        if (where != should) window.collectionBehavior = should;
        if (!window.canHide) continue;
        window.canHide = NO;
        window.animationBehavior = NSWindowAnimationBehaviorNone;
    }
}

int32_t tilth_desk_next(TilthEvent *out) {
    *out = (TilthEvent){ 0 };
    if (!NSThread.isMainThread) return 0;
    if (queue_n == 0u) {
        @autoreleasepool {
            if (NSApp) settle();
            door_hear();
        }
    }
    if (queue_n == 0u) return 0;
    *out = queue[queue_from];
    queue_from = (queue_from + 1u) % QUEUE;
    queue_n--;
    return 1;
}
