// The hands and eyes of try-mac-app.ts on a Mac, the twin of win-hand.ps1: reads one JSON order a line and answers with one JSON line. Real mouse and
// keyboard input, the windows on screen, the menu bar, and what VoiceOver sees of Tilth's pages (the accessibility tree), since WKWebView has no
// debugging port.
//
// Started as `mac-hand --desk <folder>` it is instead a plain app with one window to type in: the other app a student has open. It does what
// <folder>/order.json says ({ "title": "...", "full": true }) and writes what became of it to <folder>/state.json, where "full" is
// true once macOS is done with the way into full screen, and false once it is done with the way back ("moving" is true on the way). try-mac.sh puts
// it in bundles of their own, so that Tilth sees two apps with names of their own.
//
// Started as `mac-hand --icon <app>` it asks macOS for that app's icon, says how large the drawn picture is, and ends. macOS's icon service can stand
// still for good, and whoever asks it then waits with it: here that is a program of its own.
import AppKit
import ApplicationServices
import IOKit
import IOKit.hidsystem
import IOKit.pwr_mgt

struct Refused: Error { let why: String }

// ---- the other app ----

final class Desk: NSObject, NSApplicationDelegate, NSWindowDelegate {
  let folder: URL
  let window = NSWindow(contentRect: NSRect(x: 60, y: 200, width: 560, height: 320), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
  let text = NSTextView(frame: NSRect(x: 0, y: 0, width: 560, height: 320))
  var timer: Timer?
  var awake: NSObjectProtocol?
  /// Not the window's style, which changes while macOS still slides the window over and shows another one in its place.
  var full = false
  /// Since when it is on the way into full screen or back. macOS does not listen to being asked again meanwhile.
  var moving: Date?
  var written = ""

  init(folder: URL) { self.folder = folder }

  func applicationDidFinishLaunching(_ note: Notification) {
    // In the background it must still hear its orders at once.
    awake = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "test")
    text.autoresizingMask = [.width, .height]
    text.isAutomaticTextCompletionEnabled = false
    text.isAutomaticSpellingCorrectionEnabled = false
    window.contentView = text
    window.title = "Untitled"
    window.collectionBehavior = [.fullScreenPrimary]
    window.isReleasedWhenClosed = false
    window.isRestorable = false
    window.delegate = self
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(text)
    NSApp.activate(ignoringOtherApps: true)
    let timer = Timer(timeInterval: 0.1, target: self, selector: #selector(look), userInfo: nil, repeats: true)
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }

  func windowDidEnterFullScreen(_ note: Notification) { (full, moving) = (true, nil) }
  func windowDidExitFullScreen(_ note: Notification) { (full, moving) = (false, nil) }
  func windowDidFailToEnterFullScreen(_ window: NSWindow) { moving = nil }
  func windowDidFailToExitFullScreen(_ window: NSWindow) { moving = nil }

  @objc func look() {
    if let data = try? Data(contentsOf: folder.appendingPathComponent("order.json")),
      let order = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    {
      if let title = order["title"] as? String, title != window.title { window.title = title }
      let wanted = order["full"] as? Bool ?? false
      // macOS may drop an order without a word, and no way takes this long.
      if let since = moving, Date().timeIntervalSince(since) > 6 { moving = nil }
      if wanted != full, moving == nil {
        moving = Date()
        window.toggleFullScreen(nil)
      }
    }
    let state: [String: Any] = [
      "title": window.title, "active": NSApp.isActive, "key": window.isKeyWindow, "full": full, "text": text.string,
      "moving": moving != nil, "window": window.windowNumber,
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: state, options: [.sortedKeys]), let line = String(data: data, encoding: .utf8) else { return }
    if line != written, (try? data.write(to: folder.appendingPathComponent("state.json"), options: .atomic)) != nil { written = line }
  }
}

// ---- input ----

let source = CGEventSource(stateID: .hidSystemState)

func post(_ event: CGEvent?) throws {
  guard let event = event else { throw Refused(why: "The event could not be made.") }
  event.post(tap: .cghidEventTap)
}

func pause(_ ms: Int) { usleep(UInt32(ms) * 1000) }

func mouse(_ type: CGEventType, _ at: CGPoint, _ button: CGMouseButton = .left, clicks: Int64 = 0) throws {
  let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: at, mouseButton: button)
  if clicks > 0 { event?.setIntegerValueField(.mouseEventClickState, value: clicks) }
  try post(event)
}

func click(_ at: CGPoint, right: Bool) throws {
  let button: CGMouseButton = right ? .right : .left
  try mouse(.mouseMoved, at)
  pause(120)
  try mouse(right ? .rightMouseDown : .leftMouseDown, at, button, clicks: 1)
  pause(60)
  try mouse(right ? .rightMouseUp : .leftMouseUp, at, button, clicks: 1)
}

let modifiers: [String: (key: CGKeyCode, flag: CGEventFlags)] = [
  "cmd": (55, .maskCommand), "shift": (56, .maskShift), "opt": (58, .maskAlternate), "ctrl": (59, .maskControl),
]

/// Presses one key with modifiers held, each as an event of its own as a keyboard sends them.
func press(_ key: Int, _ held: [String]) throws {
  var flags: CGEventFlags = []
  let mods = try held.map { name -> (key: CGKeyCode, flag: CGEventFlags) in
    guard let mod = modifiers[name] else { throw Refused(why: "No such modifier: \(name)") }
    return mod
  }
  func send(_ code: CGKeyCode, _ down: Bool) throws {
    let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
    event?.flags = flags
    try post(event)
    pause(30)
  }
  for mod in mods {
    flags.insert(mod.flag)
    try send(mod.key, true)
  }
  try send(CGKeyCode(key), true)
  try send(CGKeyCode(key), false)
  for mod in mods.reversed() {
    flags.remove(mod.flag)
    try send(mod.key, false)
  }
}

func typeOut(_ text: String) throws {
  for letter in text {
    let units = Array(String(letter).utf16)
    for down in [true, false] {
      let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
      event?.flags = []
      event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
      try post(event)
      pause(12)
    }
  }
}

/// Seconds since the last input, by each of the system's clocks that an app may read.
func idle() -> [String: Any] {
  var out: [String: Any] = [:]
  let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOHIDSystem"))
  if service != 0 {
    if let ns = IORegistryEntryCreateCFProperty(service, "HIDIdleTime" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? NSNumber {
      out["hid"] = ns.doubleValue / 1_000_000_000
    }
    IOObjectRelease(service)
  }
  // ~0 is kCGAnyInputEventType, which Swift does not name.
  if let any = CGEventType(rawValue: ~0) {
    out["session"] = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: any)
  }
  return out
}

var userActive: IOPMAssertionID = 0

/// Moves the mouse a pixel and back, so the time is not idle. A posted event need not count for HIDIdleTime, the clock of the keyboard and mouse
/// themselves, so the system is also told that a user is here.
func nudge(_ how: String) throws {
  if how != "active" && how != "driver" {
    let at = CGEvent(source: nil)?.location ?? CGPoint(x: 400, y: 400)
    try mouse(.mouseMoved, CGPoint(x: at.x + 1, y: at.y))
    pause(15)
    try mouse(.mouseMoved, at)
  }
  if how != "mouse" && how != "driver" {
    _ = IOPMAssertionDeclareUserActivity("test" as CFString, kIOPMUserActiveLocal, &userActive)
  }
  #if DRIVER
    if how != "mouse" && how != "active" { driverMove() }
  #endif
}

#if DRIVER
  var driver: io_connect_t = 0

  /// The same through the input driver, the nearest thing to a real mouse. Apple has long called it old, so try-mac.sh builds without it when it
  /// no longer compiles.
  func driverMove() {
    if driver == 0 {
      let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOHIDSystem"))
      guard service != 0 else { return }
      _ = IOServiceOpen(service, mach_task_self_, UInt32(kIOHIDParamConnectType), &driver)
      IOObjectRelease(service)
    }
    guard driver != 0 else { return }
    for dx in [Int32(1), Int32(-1)] {
      var data = NXEventData()
      data.mouseMove.dx = dx
      _ = IOHIDPostEvent(driver, UInt32(NX_MOUSEMOVED), IOGPoint(x: 0, y: 0), &data, UInt32(kNXEventDataVersion), 0, IOOptionBits(kIOHIDSetRelativeCursorPosition))
    }
  }
#endif

// ---- the accessibility tree ----

/// The elements of the last "tree", for "act" and "set" to name by their number.
var elements: [AXUIElement] = []

func value(_ element: AXUIElement, _ name: String) -> AnyObject? {
  var out: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, name as CFString, &out) == .success ? out : nil
}

func values(_ element: AXUIElement, _ names: [String]) -> [AnyObject?] {
  let nothing = [AnyObject?](repeating: nil, count: names.count)
  var out: CFArray?
  guard AXUIElementCopyMultipleAttributeValues(element, names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &out) == .success,
    let list = out as? [AnyObject], list.count == names.count
  else { return nothing }
  // An attribute the element does not have comes back as an AXValue that holds the error.
  return list.map { (item: AnyObject) -> AnyObject? in
    if item is NSNull { return nil }
    if CFGetTypeID(item) == AXValueGetTypeID(), AXValueGetType(item as! AXValue) == .axError { return nil }
    return item
  }
}

func frame(_ position: AnyObject?, _ size: AnyObject?) -> CGRect? {
  guard let position = position, let size = size, CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
  var at = CGPoint.zero
  var span = CGSize.zero
  guard AXValueGetValue(position as! AXValue, .cgPoint, &at), AXValueGetValue(size as! AXValue, .cgSize, &span) else { return nil }
  let all = [at.x, at.y, span.width, span.height]
  return all.allSatisfy { $0.isFinite && abs($0) < 1_000_000 } ? CGRect(origin: at, size: span) : nil
}

/// What JSON can hold of an attribute.
func plain(_ item: AnyObject?) -> Any? {
  if let text = item as? String { return String(text.prefix(300)) }
  if let number = item as? NSNumber { return number.doubleValue.isFinite ? number : nil }
  return nil
}

let wanted = [
  "AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXValue", "AXHelp", "AXEnabled", "AXFocused", "AXPosition", "AXSize", "AXMenuItemMarkChar", "AXChildren",
]

func describe(_ element: AXUIElement, depth: Int) -> (node: [String: Any], children: [AXUIElement]) {
  let got = values(element, wanted)
  var node: [String: Any] = ["i": elements.count, "depth": depth]
  for (key, at) in [("role", 0), ("subrole", 1), ("title", 2), ("about", 3), ("value", 4), ("help", 5), ("enabled", 6), ("focused", 7), ("mark", 10)] {
    if let item = plain(got[at]) { node[key] = item }
  }
  if let box = frame(got[8], got[9]) {
    node["x"] = Double(box.minX)
    node["y"] = Double(box.minY)
    node["w"] = Double(box.width)
    node["h"] = Double(box.height)
  }
  elements.append(element)
  return (node, got[11] as? [AXUIElement] ?? [])
}

/// Everything under an app's windows ("windows"), its menus ("menubar") or its icon in the menu bar ("extras"), top down.
func tree(_ pid: pid_t, _ of: String) throws -> [[String: Any]] {
  elements = []
  let app = AXUIElementCreateApplication(pid)
  _ = AXUIElementSetMessagingTimeout(app, 3)
  var roots: [AXUIElement] = []
  switch of {
  case "windows":
    roots = value(app, "AXWindows") as? [AXUIElement] ?? []
    // A window with no frame and no title bar may be left out of AXWindows and still be a child of the app.
    for child in value(app, "AXChildren") as? [AXUIElement] ?? [] where !roots.contains(where: { CFEqual($0, child) }) {
      let role = value(child, "AXRole") as? String ?? ""
      if role != "AXMenuBar" { roots.append(child) }
    }
  case "extras", "menubar":
    if let bar = value(app, of == "extras" ? "AXExtrasMenuBar" : "AXMenuBar"), CFGetTypeID(bar) == AXUIElementGetTypeID() { roots = [bar as! AXUIElement] }
  default: throw Refused(why: "No such tree: \(of)")
  }
  var out: [[String: Any]] = []
  let end = Date().addingTimeInterval(12)
  func walk(_ element: AXUIElement, _ depth: Int) {
    if out.count >= 3000 || depth > 60 || Date() > end { return }
    let (node, children) = describe(element, depth: depth)
    out.append(node)
    for child in children { walk(child, depth + 1) }
  }
  for root in roots { walk(root, 0) }
  return out
}

/// What an app itself answers VoiceOver, and with which error: for a log, when its windows are not there.
func answers(_ pid: pid_t) -> [String: Any] {
  let app = AXUIElementCreateApplication(pid)
  _ = AXUIElementSetMessagingTimeout(app, 3)
  var out: [String: Any] = [:]
  for name in ["AXHidden", "AXFrontmost", "AXWindows", "AXChildren", "AXMainWindow", "AXFocusedWindow"] {
    var got: CFTypeRef?
    let error = AXUIElementCopyAttributeValue(app, name as CFString, &got)
    if error != .success {
      out[name] = "error \(error.rawValue)"
    } else if let list = got as? [AXUIElement] {
      out[name] = list.map { "\(value($0, "AXRole") as? String ?? "?") \(value($0, "AXSubrole") as? String ?? "?")" }
    } else if let got = got, CFGetTypeID(got) == AXUIElementGetTypeID() {
      let one = got as! AXUIElement
      out[name] = "\(value(one, "AXRole") as? String ?? "?") \(value(one, "AXSubrole") as? String ?? "?")"
    } else {
      out[name] = plain(got) ?? "nothing"
    }
  }
  return out
}

func element(_ order: [String: Any]) throws -> AXUIElement {
  guard let i = (order["i"] as? NSNumber)?.intValue, elements.indices.contains(i) else { throw Refused(why: "No such element.") }
  return elements[i]
}

/// What stands at a place on screen, then what holds it, up to its window: asked of the whole system, or of one app.
func stack(_ x: Double, _ y: Double, _ pid: pid_t?) throws -> [[String: Any]] {
  let whom = pid == nil ? AXUIElementCreateSystemWide() : AXUIElementCreateApplication(pid!)
  var found: AXUIElement?
  let error = AXUIElementCopyElementAtPosition(whom, Float(x), Float(y), &found)
  if error != .success { throw Refused(why: "AXUIElementCopyElementAtPosition answered \(error.rawValue)") }
  var out: [[String: Any]] = []
  var next = found
  while let here = next, out.count < 20 {
    out.append(describe(here, depth: out.count).node)
    next = nil
    if let up = value(here, "AXParent"), CFGetTypeID(up) == AXUIElementGetTypeID() { next = (up as! AXUIElement) }
  }
  return out
}

/// Asks an app for its accessibility tree the way VoiceOver ("voiceover") or another helper ("manual") does. An app that knows neither says no.
func wake(_ pid: pid_t, _ how: String) -> Bool {
  let app = AXUIElementCreateApplication(pid)
  let name = how == "voiceover" ? "AXEnhancedUserInterface" : "AXManualAccessibility"
  return AXUIElementSetAttributeValue(app, name as CFString, true as CFTypeRef) == .success
}

// ---- windows and apps ----

func windows(_ pid: Int?) -> [[String: Any]] {
  let all = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []
  return all.compactMap { (w: [String: Any]) -> [String: Any]? in
    guard let owner = (w["kCGWindowOwnerPID"] as? NSNumber)?.intValue, pid == nil || owner == pid else { return nil }
    let box = w["kCGWindowBounds"] as? [String: Any] ?? [:]
    func number(_ from: [String: Any], _ name: String, _ otherwise: Double) -> Double { (from[name] as? NSNumber)?.doubleValue ?? otherwise }
    var out: [String: Any] = ["pid": owner]
    out["id"] = Int(number(w, "kCGWindowNumber", 0))
    out["owner"] = w["kCGWindowOwnerName"] as? String ?? ""
    // Null when the window has no title or this program may not read it.
    if let title = w["kCGWindowName"] as? String { out["title"] = title } else { out["title"] = NSNull() }
    out["layer"] = Int(number(w, "kCGWindowLayer", 0))
    out["shown"] = number(w, "kCGWindowIsOnscreen", 0) != 0
    out["alpha"] = number(w, "kCGWindowAlpha", 1)
    out["x"] = number(box, "X", 0)
    out["y"] = number(box, "Y", 0)
    out["w"] = number(box, "Width", 0)
    out["h"] = number(box, "Height", 0)
    return out
  }
}

func about(_ app: NSRunningApplication) -> [String: Any] {
  let policies: [NSApplication.ActivationPolicy: String] = [.regular: "regular", .accessory: "accessory", .prohibited: "prohibited"]
  return [
    "pid": Int(app.processIdentifier), "name": app.localizedName ?? "", "bundle": app.bundleIdentifier ?? "",
    "policy": policies[app.activationPolicy] ?? "unknown", "active": app.isActive, "hidden": app.isHidden,
    "intel": app.executableArchitecture == NSBundleExecutableArchitectureX86_64,
  ]
}

/// The main screen and its part free of the menu bar and the Dock, from the top left as windows and the mouse count.
@MainActor func screen() throws -> [String: Any] {
  guard let main = NSScreen.screens.first else { throw Refused(why: "There is no screen.") }
  let full = main.frame
  let free = main.visibleFrame
  func box(_ r: NSRect) -> [String: Any] {
    ["x": Double(r.minX), "y": Double(full.maxY - r.maxY), "w": Double(r.width), "h": Double(r.height)]
  }
  return ["full": box(full), "free": box(free), "scale": Double(main.backingScaleFactor), "count": NSScreen.screens.count]
}

/// How much of a picture is lit, in percent, how light it is on the whole (white is 100), and how much of it differs from another of the same size, by a grid of samples.
func ink(_ path: String, _ than: String?) throws -> [String: Any] {
  func load(_ path: String) throws -> NSBitmapImageRep {
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)), let rep = NSBitmapImageRep(data: data) else { throw Refused(why: "No picture at \(path)") }
    return rep
  }
  func light(_ rep: NSBitmapImageRep, _ x: Int, _ y: Int) -> Double {
    guard let c = rep.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB) else { return 0 }
    return Double(max(c.redComponent, c.greenComponent, c.blueComponent))
  }
  let one = try load(path)
  let other = try than.map(load)
  if let other = other, other.pixelsWide != one.pixelsWide || other.pixelsHigh != one.pixelsHigh { throw Refused(why: "The pictures differ in size.") }
  let step = max(1, one.pixelsWide / 240)
  var seen = 0
  var lit = 0
  var changed = 0
  var sum = 0.0
  for y in stride(from: 0, to: one.pixelsHigh, by: step) {
    for x in stride(from: 0, to: one.pixelsWide, by: step) {
      let here = light(one, x, y)
      seen += 1
      sum += here
      if here > 0.12 { lit += 1 }
      if let other = other, abs(here - light(other, x, y)) > 0.06 { changed += 1 }
    }
  }
  let of = Double(max(1, seen))
  return ["lit": 100 * Double(lit) / of, "mean": 100 * sum / of, "changed": 100 * Double(changed) / of]
}

/// The app each process works for: a web view's own processes are started by the system and only this says whose they are.
func responsible(_ pids: [Int]) -> [Int] {
  typealias Ask = @convention(c) (pid_t) -> pid_t
  // -2 is RTLD_DEFAULT, which Swift does not name.
  guard let found = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid") else { return pids.map { _ in 0 } }
  let ask = unsafeBitCast(found, to: Ask.self)
  return pids.map { Int(ask(pid_t($0))) }
}

// ---- orders ----

func number(_ order: [String: Any], _ name: String) throws -> Double {
  guard let n = order[name] as? NSNumber else { throw Refused(why: "\(name) is missing.") }
  return n.doubleValue
}

func words(_ order: [String: Any], _ name: String) throws -> String {
  guard let s = order[name] as? String else { throw Refused(why: "\(name) is missing.") }
  return s
}

@MainActor func obey(_ order: [String: Any]) throws -> Any {
  switch order["do"] as? String ?? "" {
  case "allowed": return ["control": AXIsProcessTrusted(), "screen": CGPreflightScreenCaptureAccess()]
  case "idle": return idle()
  case "nudge":
    try nudge(order["how"] as? String ?? "all")
    return idle()
  case "front":
    guard let app = NSWorkspace.shared.frontmostApplication else { return NSNull() }
    return about(app)
  case "menu-owner":
    // The app whose menus the menu bar shows.
    guard let app = NSWorkspace.shared.menuBarOwningApplication else { return NSNull() }
    return about(app)
  case "apps": return NSRunningApplication.runningApplications(withBundleIdentifier: try words(order, "bundle")).map(about)
  case "windows": return windows((order["pid"] as? NSNumber)?.intValue)
  case "screen": return try screen()
  case "click":
    try click(CGPoint(x: try number(order, "x"), y: try number(order, "y")), right: order["right"] as? Bool ?? false)
    return true
  case "move":
    try mouse(.mouseMoved, CGPoint(x: try number(order, "x"), y: try number(order, "y")))
    return true
  case "keys":
    try press(Int(try number(order, "key")), order["held"] as? [String] ?? [])
    return true
  case "type":
    try typeOut(try words(order, "text"))
    return true
  case "wake": return wake(pid_t(try number(order, "pid")), try words(order, "how"))
  case "tree": return try tree(pid_t(try number(order, "pid")), order["of"] as? String ?? "windows")
  case "announce":
    // What System Settings tells every app when its switch for Accessibility is turned: an app keeps macOS's answer until it hears this.
    DistributedNotificationCenter.default().postNotificationName(
      Notification.Name("com.apple.accessibility.api"), object: nil, userInfo: nil, deliverImmediately: true)
    return true
  case "answers": return answers(pid_t(try number(order, "pid")))
  case "at": return try stack(try number(order, "x"), try number(order, "y"), (order["pid"] as? NSNumber)?.int32Value)
  case "act":
    let action = try words(order, "action")
    let error = AXUIElementPerformAction(try element(order), action as CFString)
    if error != .success { throw Refused(why: "\(action) answered \(error.rawValue)") }
    return true
  case "full":
    let on = order["on"] as? Bool ?? true
    let error = AXUIElementSetAttributeValue(try element(order), "AXFullScreen" as CFString, on as CFTypeRef)
    if error != .success { throw Refused(why: "AXFullScreen answered \(error.rawValue)") }
    return true
  case "place":
    // Moves a window and gives it a size, as dragging it would, and says where it says it is then. VoiceOver's mode is off
    // meanwhile: with it macOS slides a window to its new place, and a size asked for on the way is lost.
    let window = try element(order)
    let app = AXUIElementCreateApplication(pid_t(try number(order, "pid")))
    let spoken = value(app, "AXEnhancedUserInterface") as? Bool ?? false
    if spoken { AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, false as CFTypeRef) }
    defer { if spoken { AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, true as CFTypeRef) } }
    var at = CGPoint(x: try number(order, "x"), y: try number(order, "y"))
    var size = CGSize(width: try number(order, "w"), height: try number(order, "h"))
    guard let place = AXValueCreate(.cgPoint, &at), let large = AXValueCreate(.cgSize, &size) else { throw Refused(why: "No such place.") }
    for (name, value) in [("AXPosition", place), ("AXSize", large), ("AXPosition", place)] {
      let error = AXUIElementSetAttributeValue(window, name as CFString, value)
      if error != .success { throw Refused(why: "\(name) answered \(error.rawValue)") }
    }
    return describe(window, depth: 0).node
  case "attribute":
    // One attribute that holds an element or a plain value, such as a window's AXCloseButton: the element's place, or the value.
    guard let got = value(try element(order), try words(order, "name")) else { return NSNull() }
    if CFGetTypeID(got) == AXUIElementGetTypeID() {
      let inner = got as! AXUIElement
      return describe(inner, depth: 0).node
    }
    return plain(got) ?? NSNull()
  case "ink": return try ink(try words(order, "path"), order["than"] as? String)
  case "responsible": return responsible((order["pids"] as? [NSNumber] ?? []).map { $0.intValue })
  case "end": return true
  case let other: throw Refused(why: "No such order: \(other)")
  }
}

@MainActor func reply(_ line: String) {
  var answer: [String: Any]
  var last = false
  do {
    guard let order = (try JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { throw Refused(why: "Not an order.") }
    last = order["do"] as? String == "end"
    answer = ["ok": true, "value": try obey(order)]
  } catch let refused as Refused {
    answer = ["ok": false, "error": refused.why]
  } catch {
    answer = ["ok": false, "error": "\(error)"]
  }
  if !JSONSerialization.isValidJSONObject(answer) { answer = ["ok": false, "error": "The answer is not JSON."] }
  let data = (try? JSONSerialization.data(withJSONObject: answer)) ?? Data("{\"ok\":false,\"error\":\"unwritable\"}".utf8)
  FileHandle.standardOutput.write(data + Data("\n".utf8))
  if last { exit(0) }
}

let arguments = CommandLine.arguments
if let at = arguments.firstIndex(of: "--desk"), arguments.count > at + 1 {
  let desk = Desk(folder: URL(fileURLWithPath: arguments[at + 1]))
  let app = NSApplication.shared
  app.setActivationPolicy(.regular)
  app.delegate = desk
  // The app does not keep its delegate.
  withExtendedLifetime(desk) { app.run() }
} else if let at = arguments.firstIndex(of: "--icon"), arguments.count > at + 1 {
  let icon = NSWorkspace.shared.icon(forFile: arguments[at + 1])
  icon.size = NSSize(width: 128, height: 128)
  print(icon.tiffRepresentation?.count ?? 0)
} else {
  // Orders are read on a thread of their own and obeyed on the main one, whose run loop keeps NSWorkspace's and NSScreen's answers up to date.
  Thread.detachNewThread {
    while let line = readLine() {
      if line.isEmpty { continue }
      DispatchQueue.main.async { reply(line) }
    }
    exit(0)
  }
  RunLoop.main.run()
}
