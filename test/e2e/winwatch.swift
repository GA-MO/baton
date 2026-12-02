import CoreGraphics
import Foundation
// winwatch <pid>: prints "<epoch ms> <count>" each time the number of on-screen windows of pid changes,
// polling the window list about every 2 ms. It never captures what the windows show.
setvbuf(stdout, nil, _IOLBF, 0)
let pid = Int(CommandLine.arguments[1])!
var last = -1
while true {
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
  let n = list.filter { ($0[kCGWindowOwnerPID as String] as? Int) == pid }.count
  if n != last { print(Int(Date().timeIntervalSince1970 * 1000), n); last = n }
  usleep(1000)
}
