import AppKit
import CoreGraphics
// appwatch <bundle path substring>: prints "<epoch ms> <event> <pid> input=<s>" for every launch,
// activation, deactivation and termination of an app whose bundle path contains the substring, and
// "<epoch ms> front <pid> input=<s> <name>" for every other app that becomes active; a launch also
// names the bundle, which tells Chrome from one of its helper apps. input is the
// seconds since the user's last key or mouse press, which tells a person's switch from a program's.
setvbuf(stdout, nil, _IOLBF, 0)
let match = CommandLine.arguments[1]
let center = NSWorkspace.shared.notificationCenter
let presses: [CGEventType] = [.keyDown, .flagsChanged, .leftMouseDown, .rightMouseDown]
let events: [(NSNotification.Name, String)] = [
  (NSWorkspace.didLaunchApplicationNotification, "launch"),
  (NSWorkspace.didActivateApplicationNotification, "activate"),
  (NSWorkspace.didDeactivateApplicationNotification, "deactivate"),
  (NSWorkspace.didTerminateApplicationNotification, "terminate"),
]
for (name, label) in events {
  center.addObserver(forName: name, object: nil, queue: nil) { n in
    guard let app = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
    let ms = Int(Date().timeIntervalSince1970 * 1000)
    let input = String(format: "input=%.2f", presses.map { CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: $0) }.min()!)
    if app.bundleURL?.path.contains(match) == true { print(ms, label, app.processIdentifier, input, label == "launch" ? app.bundleURL?.lastPathComponent ?? "" : "") }
    else if label == "activate" { print(ms, "front", app.processIdentifier, input, app.localizedName ?? "?") }
  }
}
RunLoop.main.run()
