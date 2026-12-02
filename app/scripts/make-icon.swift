#!/usr/bin/env swift
import AppKit

// Writes the app icon (icon.png, AppIcon.icns) and the menu bar template
// image (tray.png) into app/src-tauri/icons. Run from app/:
// `swift scripts/make-icon.swift`.

func render(_ pixels: Int, _ draw: (CGFloat) -> Void) -> Data {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
                               bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                               isPlanar: false, colorSpaceName: .deviceRGB,
                               bytesPerRow: 0, bitsPerPixel: 0)!
    rep.size = NSSize(width: pixels, height: pixels)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    draw(CGFloat(pixels))
    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
}

// Orbit's icon language (orbit/web/public/icon.svg): an ink tile, a white stroke at 72%
// and a bead lit from the top left. Baton's mark is the window logo's two strokes
// (ui/sprite.svg #logo); the front one is the bead.
func color(_ hex: Int, _ alpha: CGFloat = 1) -> NSColor {
    NSColor(srgbRed: CGFloat(hex >> 16 & 0xff) / 255, green: CGFloat(hex >> 8 & 0xff) / 255,
            blue: CGFloat(hex & 0xff) / 255, alpha: alpha)
}

func appIcon(_ size: CGFloat) {
    let ctx = NSGraphicsContext.current!.cgContext
    let margin = size * 0.098
    let rect = NSRect(x: margin, y: margin, width: size - margin * 2, height: size - margin * 2)
    let radius = rect.width * 0.225
    let tile = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)

    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowColor = color(0x000000, 0.45)
    shadow.shadowOffset = NSSize(width: 0, height: -size * 0.012)
    shadow.shadowBlurRadius = size * 0.03
    shadow.set()
    color(0x0d0c0a).setFill()
    tile.fill()
    NSGraphicsContext.restoreGraphicsState()

    NSGraphicsContext.saveGraphicsState()
    tile.addClip()
    NSGradient(colors: [color(0x211f1c), color(0x0d0c0a)])!.draw(in: rect, angle: -90)
    NSGradient(colors: [color(0xffffff, 0.07), color(0xffffff, 0)])!
        .draw(fromCenter: NSPoint(x: rect.midX, y: rect.maxY), radius: 0,
              toCenter: NSPoint(x: rect.midX, y: rect.maxY), radius: rect.width * 0.8, options: [])
    NSGraphicsContext.restoreGraphicsState()

    let rim = NSBezierPath(roundedRect: rect.insetBy(dx: size * 0.002, dy: size * 0.002),
                           xRadius: radius, yRadius: radius)
    rim.lineWidth = max(1, size * 0.004)
    NSGraphicsContext.saveGraphicsState()
    let rimPath = rim.cgPath.copy(strokingWithWidth: rim.lineWidth, lineCap: .butt, lineJoin: .round, miterLimit: 10)
    ctx.addPath(rimPath)
    ctx.clip()
    NSGradient(colors: [color(0xffffff, 0.22), color(0xffffff, 0.04)])!.draw(in: rect, angle: -90)
    NSGraphicsContext.restoreGraphicsState()

    // The logo's 18-unit box, y down, centred on the tile.
    let box = rect.width * 0.86
    let ox = rect.midX - box / 2, oy = rect.midY + box / 2
    func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: ox + x / 18 * box, y: oy - y / 18 * box) }
    let width = box * 2.9 / 18
    func stroke(_ a: CGPoint, _ b: CGPoint) -> CGPath {
        let line = CGMutablePath()
        line.move(to: a)
        line.addLine(to: b)
        return line.copy(strokingWithWidth: width, lineCap: .round, lineJoin: .round, miterLimit: 10)
    }
    ctx.addPath(stroke(pt(4.4, 10.6), pt(8.8, 6.2)))
    ctx.setFillColor(color(0xffffff, 0.72).cgColor)
    ctx.fillPath()

    let bead = stroke(pt(9.2, 11.8), pt(13.6, 7.4))
    NSGraphicsContext.saveGraphicsState()
    ctx.addPath(bead)
    ctx.clip()
    let b = bead.boundingBox
    NSGradient(colorsAndLocations: (color(0xf4f3f0), 0), (color(0x9c968c), 0.78))!
        .draw(from: NSPoint(x: b.minX, y: b.maxY), to: NSPoint(x: b.minX + b.width * 0.75, y: b.minY), options: [.drawsAfterEndingLocation])
    NSGraphicsContext.restoreGraphicsState()
}

// The same two strokes as a template image: macOS tints it for the menu bar,
// and the back stroke's half alpha keeps the app icon's front-lit reading.
func trayIcon(_ size: CGFloat) {
    let ctx = NSGraphicsContext.current!.cgContext
    let box = size * 1.36  // the strokes span 12 of the logo's 18 units
    let ox = (size - box) / 2, oy = (size + box) / 2
    func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: ox + x / 18 * box, y: oy - y / 18 * box) }
    ctx.setLineCap(.round)
    ctx.setLineWidth(box * 2.9 / 18)
    for (from, to, alpha) in [(pt(4.4, 10.6), pt(8.8, 6.2), 0.5), (pt(9.2, 11.8), pt(13.6, 7.4), 1.0)] {
        ctx.setStrokeColor(NSColor(white: 0, alpha: alpha).cgColor)
        ctx.move(to: from)
        ctx.addLine(to: to)
        ctx.strokePath()
    }
}

let fm = FileManager.default
let icons = URL(filePath: "src-tauri/icons")
let iconset = URL(filePath: ".cache/AppIcon.iconset")
try? fm.removeItem(at: iconset)
try! fm.createDirectory(at: iconset, withIntermediateDirectories: true)

for (base, scale) in [(16, 1), (16, 2), (32, 1), (32, 2), (128, 1), (128, 2), (256, 1), (256, 2), (512, 1), (512, 2)] {
    let name = scale == 1 ? "icon_\(base)x\(base).png" : "icon_\(base)x\(base)@2x.png"
    try! render(base * scale, appIcon).write(to: iconset.appending(path: name))
}
try! render(512, appIcon).write(to: icons.appending(path: "icon.png"))
try! render(44, trayIcon).write(to: icons.appending(path: "tray.png"))

let iconutil = Process()
iconutil.executableURL = URL(filePath: "/usr/bin/iconutil")
iconutil.arguments = ["-c", "icns", iconset.path, "-o", icons.appending(path: "AppIcon.icns").path]
try! iconutil.run()
iconutil.waitUntilExit()
print("Wrote icon.png, AppIcon.icns and tray.png to \(icons.path)")
