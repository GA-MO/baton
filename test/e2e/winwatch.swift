import CoreGraphics
import Foundation
// winwatch <pid>: prints "<epoch ms> <count> <window numbers, comma-separated>" each time the set of
// on-screen windows of pid changes, polling the window list about every 2 ms. It never captures what
// the windows show.
setvbuf(stdout, nil, _IOLBF, 0)
let pid = Int(CommandLine.arguments[1])!
var last = ""
while true {
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
  let ids = list.filter { ($0[kCGWindowOwnerPID as String] as? Int) == pid }.map { "\($0[kCGWindowNumber as String] as? Int ?? 0)" }
  let line = "\(ids.count) \(ids.joined(separator: ","))"
  if line != last { print(Int(Date().timeIntervalSince1970 * 1000), line); last = line }
  usleep(1000)
}
