// What scripts/try-mac.sh needs from macOS: the windows on screen and what this Mac lets a script do.
import AppKit
import ApplicationServices

let order = CommandLine.arguments.dropFirst().first ?? ""
switch order {
case "allowed":
  print("control", AXIsProcessTrusted(), "screen", CGPreflightScreenCaptureAccess())
case "windows":
  let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
  for w in all {
    print(w["kCGWindowOwnerPID"] ?? "", w["kCGWindowLayer"] ?? "", w["kCGWindowOwnerName"] ?? "", "|", w["kCGWindowName"] ?? "(none)", "|", w["kCGWindowBounds"] as? [String: Any] ?? [:])
  }
  print("front", NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "none")
  for s in NSScreen.screens { print("screen", s.frame, s.visibleFrame, s.backingScaleFactor) }
default:
  print("Usage: mac-hand allowed | windows")
  exit(2)
}
