// Prints a line for each window on the screen that a program has open: its size, and "Tilth" when that is its title.
// No other title is printed. A window under 500 points wide is no garden and is left out.
//   usage: windows PID
import CoreGraphics

let pid = Int(CommandLine.arguments[1])!
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
for window in list where window[kCGWindowOwnerPID as String] as? Int == pid && window[kCGWindowLayer as String] as? Int == 0 {
    let box = window[kCGWindowBounds as String] as? [String: Double] ?? [:]
    let (wide, high) = (Int(box["Width"] ?? 0), Int(box["Height"] ?? 0))
    guard wide >= 500 else { continue }
    // macOS gives a title only to a program that may record the screen.
    let title = window[kCGWindowName as String] as? String
    print("\(wide)x\(high)", title == nil ? "title withheld" : title == "Tilth" ? "Tilth" : "another title")
}
