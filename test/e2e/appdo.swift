import AppKit
import ApplicationServices
// appdo <pid> cmdh|close — ⌘H posted to that process only, or AXPress on its first window's close button
let pid = pid_t(CommandLine.arguments[1])!
switch CommandLine.arguments[2] {
case "cmdh":
  let src = CGEventSource(stateID: .hidSystemState)
  for down in [true, false] {
    let e = CGEvent(keyboardEventSource: src, virtualKey: 0x04, keyDown: down)!
    e.flags = .maskCommand
    e.postToPid(pid)
    usleep(30_000)
  }
case "close":
  let app = AXUIElementCreateApplication(pid)
  var windows: CFTypeRef?
  AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windows)
  guard let w = (windows as? [AXUIElement])?.first else { print("no window"); exit(1) }
  var button: CFTypeRef?
  AXUIElementCopyAttributeValue(w, kAXCloseButtonAttribute as CFString, &button)
  guard let b = button else { print("no close button"); exit(1) }
  print(AXUIElementPerformAction(b as! AXUIElement, kAXPressAction as CFString).rawValue)
default:
  exit(2)
}
