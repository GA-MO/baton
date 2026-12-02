import AppKit
// prints "<epoch ms> <pid> <name>" every 250 ms
setvbuf(stdout, nil, _IOLBF, 0)
while true {
  RunLoop.current.run(until: Date().addingTimeInterval(CommandLine.arguments.count > 1 ? Double(CommandLine.arguments[1])! : 0.25))
  let a = NSWorkspace.shared.frontmostApplication
  print(Int(Date().timeIntervalSince1970 * 1000), a?.processIdentifier ?? -1, a?.localizedName ?? "?")
}
