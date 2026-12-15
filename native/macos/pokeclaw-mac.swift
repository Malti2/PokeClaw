import Foundation
import AppKit
import ApplicationServices
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

// MARK: - JSON Helpers

func printJSON(_ value: Any) {
    if let data = try? JSONSerialization.data(withJSONObject: value, options: []),
       let str = String(data: data, encoding: .utf8) {
        print(str)
    } else {
        print("{\"error\":\"failed to serialize JSON\"}")
    }
}

func fail(_ message: String, extra: [String: Any] = [:]) -> Never {
    var payload: [String: Any] = ["error": message]
    for (k, v) in extra { payload[k] = v }
    printJSON(payload)
    exit(1)
}

// MARK: - CLI Arg Parsing

private let BOOLEAN_FLAGS: Set<String> = [
    "all", "hover", "clear", "submit", "paste", "interactive-only"
]

struct Args {
    let command: String
    let flags: [String: String]
    let boolFlags: Set<String>

    init(_ argv: [String]) {
        guard argv.count >= 2 else {
            fail("Usage: pokeclaw-mac <permissions|apps|app-action|windows|window-action|snapshot|click|drag|scroll|type|hotkey|screenshot> [options]")
        }
        self.command = argv[1]
        var f: [String: String] = [:]
        var b: Set<String> = []
        var i = 2
        while i < argv.count {
            let arg = argv[i]
            if arg.hasPrefix("--") {
                let key = String(arg.dropFirst(2))
                if BOOLEAN_FLAGS.contains(key) {
                    if i + 1 < argv.count && (argv[i + 1].lowercased() == "true" || argv[i + 1].lowercased() == "false") {
                        f[key] = argv[i + 1]
                        i += 2
                    } else {
                        b.insert(key)
                        i += 1
                    }
                } else if i + 1 < argv.count {
                    // Always consume the next token as the flag value, even if it starts with "--"
                    f[key] = argv[i + 1]
                    i += 2
                } else {
                    b.insert(key)
                    i += 1
                }
            } else {
                i += 1
            }
        }
        self.flags = f
        self.boolFlags = b
    }

    func str(_ key: String) -> String? { flags[key] }
    func reqStr(_ key: String) -> String {
        guard let v = flags[key], !v.isEmpty else { fail("Missing required flag --\(key)") }
        return v
    }
    func int(_ key: String, default def: Int) -> Int {
        guard let s = flags[key], let v = Int(s) else { return def }
        return v
    }
    func dbl(_ key: String) -> Double? {
        guard let s = flags[key] else { return nil }
        return Double(s)
    }
    func has(_ key: String) -> Bool {
        if boolFlags.contains(key) { return true }
        if let v = flags[key]?.lowercased() { return v == "true" || v == "1" || v == "yes" }
        return false
    }
}

// MARK: - AX Helpers

func axAttr(_ el: AXUIElement, _ attr: String) -> AnyObject? {
    var val: AnyObject?
    let err = AXUIElementCopyAttributeValue(el, attr as CFString, &val)
    return err == .success ? val : nil
}

func axString(_ el: AXUIElement, _ attr: String) -> String? {
    guard let v = axAttr(el, attr) else { return nil }
    if let s = v as? String, !s.isEmpty { return s }
    return nil
}

func axBool(_ el: AXUIElement, _ attr: String) -> Bool? {
    guard let v = axAttr(el, attr) else { return nil }
    if let b = v as? Bool { return b }
    if let n = v as? NSNumber { return n.boolValue }
    return nil
}

func axPoint(_ el: AXUIElement, _ attr: String) -> CGPoint? {
    guard let v = axAttr(el, attr) else { return nil }
    var pt = CGPoint.zero
    if CFGetTypeID(v) == AXValueGetTypeID() {
        let axVal = v as! AXValue
        if AXValueGetValue(axVal, .cgPoint, &pt) { return pt }
    }
    return nil
}

func axSize(_ el: AXUIElement, _ attr: String) -> CGSize? {
    guard let v = axAttr(el, attr) else { return nil }
    var sz = CGSize.zero
    if CFGetTypeID(v) == AXValueGetTypeID() {
        let axVal = v as! AXValue
        if AXValueGetValue(axVal, .cgSize, &sz) { return sz }
    }
    return nil
}

func axActions(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    let err = AXUIElementCopyActionNames(el, &names)
    guard err == .success, let arr = names as? [String] else { return [] }
    return arr
}

func axChildren(_ el: AXUIElement) -> [AXUIElement] {
    guard let v = axAttr(el, kAXChildrenAttribute) else { return [] }
    return (v as? [AXUIElement]) ?? []
}

func axWindows(_ appEl: AXUIElement) -> [AXUIElement] {
    guard let v = axAttr(appEl, kAXWindowsAttribute) else { return [] }
    return (v as? [AXUIElement]) ?? []
}

func normalizeRole(_ raw: String) -> String {
    let trimmed = raw.hasPrefix("AX") ? String(raw.dropFirst(2)) : raw
    // Convert PascalCase like "StaticText", "TextField", "PopUpButton" -> "static text", "text field", "pop up button"
    var out = ""
    for (idx, ch) in trimmed.enumerated() {
        if ch.isUppercase && idx > 0 {
            let prev = trimmed[trimmed.index(trimmed.startIndex, offsetBy: idx - 1)]
            if prev.isLowercase {
                out.append(" ")
            }
        }
        out.append(ch.lowercased())
    }
    return out
}

func shortValue(_ el: AXUIElement, role: String) -> String {
    if role == "secure text field" { return "••••" }
    guard let v = axAttr(el, kAXValueAttribute) else { return "" }
    let s: String
    if let str = v as? String {
        s = str
    } else if let num = v as? NSNumber {
        s = num.stringValue
    } else {
        return ""
    }
    let clean = s.replacingOccurrences(of: "\n", with: "\\n").trimmingCharacters(in: .whitespaces)
    if clean.count > 120 {
        return String(clean.prefix(117)) + "..."
    }
    return clean
}

func resolveApp(query: String?) -> NSRunningApplication? {
    let apps = NSWorkspace.shared.runningApplications
    guard let q = query, !q.isEmpty else {
        return NSWorkspace.shared.frontmostApplication
    }
    if let pid = Int32(q) {
        return apps.first(where: { $0.processIdentifier == pid })
    }
    let lower = q.lowercased()
    if let exact = apps.first(where: { ($0.localizedName ?? "").lowercased() == lower || ($0.bundleIdentifier ?? "").lowercased() == lower }) {
        return exact
    }
    return apps.first(where: { ($0.localizedName ?? "").lowercased().contains(lower) || ($0.bundleIdentifier ?? "").lowercased().contains(lower) })
}

func resolveAXPath(_ path: String) -> (AXUIElement, pid_t)? {
    // Format: pid:1234/w:0/1/2  or  pid:1234/c:0/1/2
    let parts = path.split(separator: "/")
    guard parts.count >= 2, parts[0].hasPrefix("pid:"),
          let pid = Int32(parts[0].dropFirst(4)) else {
        return nil
    }
    var cur: AXUIElement = AXUIElementCreateApplication(pid)
    for part in parts.dropFirst() {
        if part.hasPrefix("w:") {
            guard let idx = Int(part.dropFirst(2)) else { return nil }
            let wins = axWindows(cur)
            guard idx >= 0 && idx < wins.count else { return nil }
            cur = wins[idx]
        } else if part.hasPrefix("c:") {
            guard let idx = Int(part.dropFirst(2)) else { return nil }
            let kids = axChildren(cur)
            guard idx >= 0 && idx < kids.count else { return nil }
            cur = kids[idx]
        } else {
            guard let idx = Int(part) else { return nil }
            let kids = axChildren(cur)
            guard idx >= 0 && idx < kids.count else { return nil }
            cur = kids[idx]
        }
    }
    return (cur, pid)
}

// MARK: - Commands

func cmdPermissions() {
    let ax = AXIsProcessTrusted()
    let screenRec = CGPreflightScreenCaptureAccess()
    let screens: [[String: Any]] = NSScreen.screens.enumerated().map { (idx, s) in
        [
            "index": idx + 1,
            "primary": idx == 0,
            "x": Int(s.frame.origin.x),
            "y": Int(s.frame.origin.y),
            "w": Int(s.frame.size.width),
            "h": Int(s.frame.size.height),
            "scale": s.backingScaleFactor
        ]
    }
    printJSON([
        "accessibility": ax,
        "screenRecording": screenRec,
        "screens": screens
    ])
}

func cmdApps(_ args: Args) {
    let includeAll = args.has("all")
    let apps = NSWorkspace.shared.runningApplications.filter { app in
        includeAll || app.activationPolicy == .regular
    }
    let out: [[String: Any]] = apps.map { app in
        [
            "name": app.localizedName ?? "",
            "bundleId": app.bundleIdentifier ?? "",
            "pid": app.processIdentifier,
            "active": app.isActive,
            "hidden": app.isHidden
        ]
    }
    printJSON(out)
}

func cmdAppAction(_ args: Args) {
    let action = args.reqStr("action").lowercased()
    let target = args.reqStr("target")

    if action == "open" {
        let url: URL
        if target.contains("://") {
            guard let u = URL(string: target) else { fail("Invalid URL: \(target)") }
            url = u
        } else {
            let expanded = (target as NSString).expandingTildeInPath
            url = URL(fileURLWithPath: expanded)
        }
        let ok = NSWorkspace.shared.open(url)
        if !ok { fail("Failed to open \(target)") }
        printJSON(["ok": true, "message": "Opened \(target)"])
        return
    }

    if let app = resolveApp(query: target) {
        switch action {
        case "activate", "focus", "launch":
            if app.isHidden { app.unhide() }
            let ok = app.activate()
            printJSON(["ok": ok, "message": "Activated \(app.localizedName ?? target) (pid \(app.processIdentifier))"])
            return
        case "hide":
            let ok = app.hide()
            printJSON(["ok": ok, "message": "Hid \(app.localizedName ?? target)"])
            return
        case "quit":
            let ok = app.terminate()
            printJSON(["ok": ok, "message": "Quit requested for \(app.localizedName ?? target)"])
            return
        default:
            fail("Unknown app action: \(action). Use launch, activate, hide, quit, or open.")
        }
    }

    if action == "launch" || action == "activate" || action == "focus" {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        proc.arguments = ["-a", target]
        let pipe = Pipe()
        proc.standardError = pipe
        do {
            try proc.run()
            proc.waitUntilExit()
        } catch {
            fail("Failed to launch \(target): \(error.localizedDescription)")
        }
        if proc.terminationStatus != 0 {
            let errStr = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            fail("Could not launch \"\(target)\": \(errStr.trimmingCharacters(in: .whitespacesAndNewlines))")
        }
        printJSON(["ok": true, "message": "Launched \(target)"])
        return
    }

    fail("App \"\(target)\" is not running.")
}

func listWindowsRaw(appFilter: String?) -> [[String: Any]] {
    guard let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        return []
    }
    let filterLower = appFilter?.lowercased()
    let filterPid = appFilter.flatMap { Int32($0) }
    var out: [[String: Any]] = []
    for w in info {
        let layer = (w[kCGWindowLayer as String] as? Int) ?? -1
        if layer != 0 { continue }
        let owner = (w[kCGWindowOwnerName as String] as? String) ?? ""
        let pid = (w[kCGWindowOwnerPID as String] as? Int32) ?? 0
        if let fp = filterPid {
            if pid != fp { continue }
        } else if let fl = filterLower, !fl.isEmpty {
            if !owner.lowercased().contains(fl) { continue }
        }
        let wid = (w[kCGWindowNumber as String] as? Int) ?? 0
        let title = (w[kCGWindowName as String] as? String) ?? ""
        let bounds = (w[kCGWindowBounds as String] as? [String: Any]) ?? [:]
        let x = Int((bounds["X"] as? Double) ?? 0)
        let y = Int((bounds["Y"] as? Double) ?? 0)
        let width = Int((bounds["Width"] as? Double) ?? 0)
        let height = Int((bounds["Height"] as? Double) ?? 0)
        if width <= 1 || height <= 1 { continue }
        out.append([
            "id": wid,
            "app": owner,
            "pid": pid,
            "title": title,
            "x": x,
            "y": y,
            "w": width,
            "h": height
        ])
    }
    return out
}

func cmdWindows(_ args: Args) {
    printJSON(listWindowsRaw(appFilter: args.str("app")))
}

func cmdWindowAction(_ args: Args) {
    guard AXIsProcessTrusted() else {
        fail("Accessibility permission not granted. Enable your terminal in System Settings -> Privacy & Security -> Accessibility.", extra: ["needsAccessibility": true])
    }
    let action = args.reqStr("action").lowercased()
    guard let app = resolveApp(query: args.str("app")) else {
        fail("Target app not found.")
    }
    let appEl = AXUIElementCreateApplication(app.processIdentifier)
    let wins = axWindows(appEl)
    if wins.isEmpty {
        fail("No accessible windows found for \(app.localizedName ?? "app").")
    }
    let titleSub = args.str("title")?.lowercased()
    let win: AXUIElement
    if let sub = titleSub, !sub.isEmpty {
        guard let matched = wins.first(where: { (axString($0, kAXTitleAttribute) ?? "").lowercased().contains(sub) }) else {
            fail("No window matching title \"\(args.str("title") ?? "")\" found for \(app.localizedName ?? "app").")
        }
        win = matched
    } else {
        win = wins[0]
    }
    let winTitle = axString(win, kAXTitleAttribute) ?? "(untitled)"

    switch action {
    case "focus", "raise":
        app.activate()
        AXUIElementPerformAction(win, kAXRaiseAction as CFString)
        AXUIElementSetAttributeValue(win, kAXMainAttribute as CFString, kCFBooleanTrue)
        printJSON(["ok": true, "message": "Focused window \"\(winTitle)\" of \(app.localizedName ?? "app")"])
    case "move":
        guard let x = args.dbl("x"), let y = args.dbl("y") else { fail("move requires --x and --y") }
        var pt = CGPoint(x: x, y: y)
        if let val = AXValueCreate(.cgPoint, &pt) {
            let err = AXUIElementSetAttributeValue(win, kAXPositionAttribute as CFString, val)
            if err != .success { fail("Failed to move window (AXError \(err.rawValue))") }
        }
        printJSON(["ok": true, "message": "Moved window \"\(winTitle)\" to \(Int(x)),\(Int(y))"])
    case "resize":
        guard let w = args.dbl("w"), let h = args.dbl("h") else { fail("resize requires --w and --h") }
        var sz = CGSize(width: w, height: h)
        if let val = AXValueCreate(.cgSize, &sz) {
            let err = AXUIElementSetAttributeValue(win, kAXSizeAttribute as CFString, val)
            if err != .success { fail("Failed to resize window (AXError \(err.rawValue))") }
        }
        printJSON(["ok": true, "message": "Resized window \"\(winTitle)\" to \(Int(w))x\(Int(h))"])
    case "minimize":
        let err = AXUIElementSetAttributeValue(win, kAXMinimizedAttribute as CFString, kCFBooleanTrue)
        if err != .success { fail("Failed to minimize window (AXError \(err.rawValue))") }
        printJSON(["ok": true, "message": "Minimized window \"\(winTitle)\""])
    case "close":
        if let btn = axAttr(win, kAXCloseButtonAttribute) {
            let err = AXUIElementPerformAction(btn as! AXUIElement, kAXPressAction as CFString)
            if err != .success { fail("Failed to close window (AXError \(err.rawValue))") }
            printJSON(["ok": true, "message": "Closed window \"\(winTitle)\""])
        } else {
            fail("Window has no accessible close button.")
        }
    default:
        fail("Unknown window action: \(action). Use focus, move, resize, minimize, or close.")
    }
}

func cmdSnapshot(_ args: Args) {
    guard AXIsProcessTrusted() else {
        fail("Accessibility permission not granted. Enable your terminal in System Settings -> Privacy & Security -> Accessibility.", extra: ["needsAccessibility": true])
    }
    guard let app = resolveApp(query: args.str("app")) else {
        fail("No matching running application found.")
    }
    let maxDepth = args.int("depth", default: 8)
    let maxNodes = args.int("max-nodes", default: 400)
    let pid = app.processIdentifier
    let appEl = AXUIElementCreateApplication(pid)

    var totalVisited = 0
    let maxVisit = max(maxNodes * 3, 1200)

    func walk(_ el: AXUIElement, path: String, index: Int, depth: Int) -> [String: Any]? {
        if depth > maxDepth || totalVisited >= maxVisit { return nil }
        totalVisited += 1

        let rawRole = axString(el, kAXRoleAttribute) ?? ""
        let role = normalizeRole(rawRole)
        let rawSubrole = axString(el, kAXSubroleAttribute) ?? ""
        let subrole = rawSubrole.isEmpty ? "" : normalizeRole(rawSubrole)
        let title = axString(el, kAXTitleAttribute) ?? ""
        let desc = axString(el, kAXDescriptionAttribute) ?? ""
        let help = axString(el, kAXHelpAttribute) ?? ""
        let name = !title.isEmpty ? title : (!desc.isEmpty ? desc : help)
        let val = shortValue(el, role: role)
        let enabled = axBool(el, kAXEnabledAttribute) ?? true
        let focused = axBool(el, kAXFocusedAttribute) ?? false
        let actions = axActions(el)

        let pos = axPoint(el, kAXPositionAttribute)
        let sz = axSize(el, kAXSizeAttribute)
        let x = pos.map { Int($0.x.rounded()) } ?? -1
        let y = pos.map { Int($0.y.rounded()) } ?? -1
        let w = sz.map { Int($0.width.rounded()) } ?? -1
        let h = sz.map { Int($0.height.rounded()) } ?? -1

        var kidsOut: [[String: Any]] = []
        if depth < maxDepth && totalVisited < maxVisit {
            let children = axChildren(el)
            let cap = min(children.count, 150)
            for idx in 0..<cap {
                if totalVisited >= maxVisit { break }
                if let childNode = walk(children[idx], path: "\(path)/\(idx)", index: idx + 1, depth: depth + 1) {
                    kidsOut.append(childNode)
                }
            }
        }

        // Skip completely empty invisible container groups that have no children and no name/value
        let isContainer = role == "group" || role == "generic" || role == "unknown" || role == "splitter"
        if isContainer && name.isEmpty && val.isEmpty && kidsOut.isEmpty && !focused {
            return nil
        }

        var node: [String: Any] = [
            "i": index,
            "role": role,
            "name": name,
            "x": x,
            "y": y,
            "w": w,
            "h": h,
            "path": path,
            "kids": kidsOut
        ]
        if !subrole.isEmpty { node["subrole"] = subrole }
        if !val.isEmpty { node["value"] = val }
        if !enabled { node["enabled"] = false }
        if focused { node["focused"] = true }
        if !actions.isEmpty { node["actions"] = actions }
        return node
    }

    var roots: [[String: Any]] = []
    let wins = axWindows(appEl)
    if !wins.isEmpty {
        for (idx, w) in wins.prefix(8).enumerated() {
            if let node = walk(w, path: "pid:\(pid)/w:\(idx)", index: idx + 1, depth: 0) {
                roots.append(node)
            }
        }
    } else {
        let children = axChildren(appEl)
        for (idx, c) in children.prefix(20).enumerated() {
            if let node = walk(c, path: "pid:\(pid)/c:\(idx)", index: idx + 1, depth: 0) {
                roots.append(node)
            }
        }
    }

    printJSON([
        "app": app.localizedName ?? "",
        "bundleId": app.bundleIdentifier ?? "",
        "pid": pid,
        "roots": roots
    ])
}

// MARK: - CGEvent Input Helpers

func parseModifiers(_ raw: String?) -> CGEventFlags {
    guard let raw = raw, !raw.isEmpty else { return [] }
    var flags: CGEventFlags = []
    for part in raw.lowercased().split(whereSeparator: { $0 == "," || $0 == "+" || $0 == " " }) {
        switch part {
        case "cmd", "command", "super", "meta": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "opt", "option", "alt": flags.insert(.maskAlternate)
        case "ctrl", "control": flags.insert(.maskControl)
        case "fn": flags.insert(.maskSecondaryFn)
        default: break
        }
    }
    return flags
}

func postMouseClick(x: Double, y: Double, button: String, clicks: Int, modifiers: CGEventFlags, hoverOnly: Bool) {
    let pt = CGPoint(x: x, y: y)
    let moveType: CGEventType = .mouseMoved
    if let moveEv = CGEvent(mouseEventSource: nil, mouseType: moveType, mouseCursorPosition: pt, mouseButton: .left) {
        moveEv.flags = modifiers
        moveEv.post(tap: .cghidEventTap)
    }
    if hoverOnly { return }
    usleep(15_000)

    let downType: CGEventType
    let upType: CGEventType
    let cgBtn: CGMouseButton
    switch button.lowercased() {
    case "right":
        downType = .rightMouseDown
        upType = .rightMouseUp
        cgBtn = .right
    case "middle":
        downType = .otherMouseDown
        upType = .otherMouseUp
        cgBtn = .center
    default:
        downType = .leftMouseDown
        upType = .leftMouseUp
        cgBtn = .left
    }

    for c in 1...max(1, clicks) {
        if let down = CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: pt, mouseButton: cgBtn) {
            down.setIntegerValueField(.mouseEventClickState, value: Int64(c))
            down.flags = modifiers
            down.post(tap: .cghidEventTap)
        }
        usleep(20_000)
        if let up = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: pt, mouseButton: cgBtn) {
            up.setIntegerValueField(.mouseEventClickState, value: Int64(c))
            up.flags = modifiers
            up.post(tap: .cghidEventTap)
        }
        if c < clicks { usleep(35_000) }
    }
}

func requireAccessibility() {
    guard AXIsProcessTrusted() else {
        fail("Accessibility permission not granted. Enable your terminal in System Settings -> Privacy & Security -> Accessibility.", extra: ["needsAccessibility": true])
    }
}

func cmdClick(_ args: Args) {
    requireAccessibility()
    let button = args.str("button") ?? "left"
    let clicks = args.int("clicks", default: 1)
    let modifiers = parseModifiers(args.str("modifiers"))
    let hover = args.has("hover")

    if let path = args.str("path") {
        guard let (el, pid) = resolveAXPath(path) else {
            fail("Element path is stale or not found: \(path). Take a fresh ui_snapshot.")
        }
        // Try AXPress directly for plain left single click without modifiers
        if !hover && button == "left" && clicks == 1 && modifiers.isEmpty {
            let err = AXUIElementPerformAction(el, kAXPressAction as CFString)
            if err == .success {
                printJSON(["ok": true, "method": "AXPress", "message": "Pressed element via Accessibility"])
                return
            }
        }
        // Fallback to CGEvent click at element center
        guard let pos = axPoint(el, kAXPositionAttribute),
              let sz = axSize(el, kAXSizeAttribute),
              sz.width > 0, sz.height > 0 else {
            fail("AXPress failed and element has no screen bounds to click.")
        }
        if let app = NSRunningApplication(processIdentifier: pid) {
            app.activate()
            usleep(60_000)
        }
        let cx = Double(pos.x + sz.width / 2.0)
        let cy = Double(pos.y + sz.height / 2.0)
        postMouseClick(x: cx, y: cy, button: button, clicks: clicks, modifiers: modifiers, hoverOnly: hover)
        printJSON(["ok": true, "method": "CGEvent", "x": Int(cx), "y": Int(cy), "message": "\(hover ? "Hovered" : "Clicked") element at \(Int(cx)),\(Int(cy))"])
        return
    }

    guard let x = args.dbl("x"), let y = args.dbl("y") else {
        fail("click requires --path or --x and --y")
    }
    postMouseClick(x: x, y: y, button: button, clicks: clicks, modifiers: modifiers, hoverOnly: hover)
    printJSON(["ok": true, "method": "CGEvent", "x": Int(x), "y": Int(y), "message": "\(hover ? "Hovered" : "Clicked") at \(Int(x)),\(Int(y))"])
}

func cmdDrag(_ args: Args) {
    requireAccessibility()
    guard let x1 = args.dbl("x1"), let y1 = args.dbl("y1"),
          let x2 = args.dbl("x2"), let y2 = args.dbl("y2") else {
        fail("drag requires --x1, --y1, --x2, --y2")
    }
    let steps = max(2, args.int("steps", default: 16))
    let durationMs = max(50, args.int("duration-ms", default: 300))
    let sleepUs = UInt32((durationMs * 1000) / steps)

    let start = CGPoint(x: x1, y: y1)
    let end = CGPoint(x: x2, y: y2)

    CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: start, mouseButton: .left)?.post(tap: .cghidEventTap)
    usleep(20_000)
    CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left)?.post(tap: .cghidEventTap)
    usleep(30_000)

    for i in 1...steps {
        let t = Double(i) / Double(steps)
        let pt = CGPoint(x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t)
        CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: pt, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(sleepUs)
    }

    CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: end, mouseButton: .left)?.post(tap: .cghidEventTap)
    printJSON(["ok": true, "message": "Dragged from \(Int(x1)),\(Int(y1)) to \(Int(x2)),\(Int(y2))"])
}

func cmdScroll(_ args: Args) {
    requireAccessibility()
    let dx = Int32(args.int("dx", default: 0))
    let dy = Int32(args.int("dy", default: 0))
    if let x = args.dbl("x"), let y = args.dbl("y") {
        let pt = CGPoint(x: x, y: y)
        CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(15_000)
    }
    if let ev = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) {
        ev.post(tap: .cghidEventTap)
    } else {
        fail("Failed to create scroll event.")
    }
    printJSON(["ok": true, "message": "Scrolled dx=\(dx) dy=\(dy)"])
}

let KEY_MAP: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26,
    "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35,
    "return": 36, "enter": 36, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42,
    ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50,
    "delete": 51, "backspace": 51, "escape": 53, "esc": 53,
    "f17": 64, "f18": 79, "f19": 80, "f20": 90,
    "f5": 96, "f6": 97, "f7": 98, "f3": 99, "f8": 100, "f9": 101,
    "f11": 103, "f13": 105, "f16": 106, "f14": 107, "f10": 109,
    "f12": 111, "f15": 113, "help": 114, "home": 115, "pageup": 116,
    "forwarddelete": 117, "f4": 118, "end": 119, "f2": 120, "pagedown": 121, "f1": 122,
    "left": 123, "right": 124, "down": 125, "up": 126
]

func postKey(code: CGKeyCode, flags: CGEventFlags = []) {
    if let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true) {
        down.flags = flags
        down.post(tap: .cghidEventTap)
    }
    usleep(12_000)
    if let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) {
        up.flags = flags
        up.post(tap: .cghidEventTap)
    }
}

func typeUnicode(_ text: String) {
    let utf16 = Array(text.utf16)
    let chunkSize = 16
    var offset = 0
    while offset < utf16.count {
        var end = min(offset + chunkSize, utf16.count)
        // Never split a UTF-16 surrogate pair (e.g. emoji) across chunk boundaries.
        if end < utf16.count && end > offset + 1 && UTF16.isLeadSurrogate(utf16[end - 1]) {
            end -= 1
        }
        let slice = Array(utf16[offset..<end])
        if let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) {
            slice.withUnsafeBufferPointer { buf in
                down.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress)
            }
            down.post(tap: .cghidEventTap)
        }
        if let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
            slice.withUnsafeBufferPointer { buf in
                up.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress)
            }
            up.post(tap: .cghidEventTap)
        }
        usleep(10_000)
        offset = end
    }
}

func snapshotPasteboard(_ pb: NSPasteboard) -> [[(NSPasteboard.PasteboardType, Data)]] {
    guard let items = pb.pasteboardItems else { return [] }
    return items.map { item in
        item.types.compactMap { type in
            guard let data = item.data(forType: type) else { return nil }
            return (type, data)
        }
    }
}

func restorePasteboard(_ pb: NSPasteboard, snapshot: [[(NSPasteboard.PasteboardType, Data)]]) {
    pb.clearContents()
    guard !snapshot.isEmpty else { return }
    let restored: [NSPasteboardItem] = snapshot.compactMap { entries in
        guard !entries.isEmpty else { return nil }
        let item = NSPasteboardItem()
        for (type, data) in entries {
            item.setData(data, forType: type)
        }
        return item
    }
    if !restored.isEmpty {
        pb.writeObjects(restored)
    }
}

func cmdType(_ args: Args) {
    requireAccessibility()
    let text = args.reqStr("text")
    let clear = args.has("clear")
    let submit = args.has("submit")
    let usePaste = args.has("paste") || text.contains("\n") || text.count > 100

    if let path = args.str("path") {
        guard let (el, pid) = resolveAXPath(path) else {
            fail("Element path not found: \(path). Take a fresh ui_snapshot.")
        }
        if let app = NSRunningApplication(processIdentifier: pid) {
            app.activate()
            usleep(60_000)
        }
        AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        if let pos = axPoint(el, kAXPositionAttribute), let sz = axSize(el, kAXSizeAttribute), sz.width > 0, sz.height > 0 {
            postMouseClick(x: Double(pos.x + sz.width / 2), y: Double(pos.y + sz.height / 2), button: "left", clicks: 1, modifiers: [], hoverOnly: false)
            usleep(40_000)
        }
    }

    if clear {
        postKey(code: 0, flags: .maskCommand) // Cmd+A
        usleep(30_000)
        postKey(code: 51) // Delete
        usleep(30_000)
    }

    if usePaste {
        let pb = NSPasteboard.general
        let saved = snapshotPasteboard(pb)
        pb.clearContents()
        pb.setString(text, forType: .string)
        usleep(25_000)
        postKey(code: 9, flags: .maskCommand) // Cmd+V
        usleep(80_000)
        restorePasteboard(pb, snapshot: saved)
    } else {
        typeUnicode(text)
    }

    if submit {
        usleep(25_000)
        postKey(code: 36) // Return
    }

    printJSON(["ok": true, "chars": text.count, "method": usePaste ? "paste" : "unicode", "message": "Typed \(text.count) characters\(submit ? " and pressed Return" : "")"])
}

func cmdHotkey(_ args: Args) {
    requireAccessibility()
    let combo = args.reqStr("keys").lowercased()
    let parts = combo.split(whereSeparator: { $0 == "+" || $0 == " " }).map(String.init)
    if parts.isEmpty { fail("Empty hotkey.") }

    var flags: CGEventFlags = []
    var mainKey: String?
    for p in parts {
        switch p {
        case "cmd", "command", "super", "meta": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "opt", "option", "alt": flags.insert(.maskAlternate)
        case "ctrl", "control": flags.insert(.maskControl)
        case "fn": flags.insert(.maskSecondaryFn)
        default: mainKey = p
        }
    }
    guard let keyName = mainKey, let code = KEY_MAP[keyName] else {
        fail("Unknown key in hotkey \"\(combo)\". Supported special keys: return, tab, space, escape, delete, forwarddelete, up, down, left, right, home, end, pageup, pagedown, f1-f12, a-z, 0-9.")
    }
    postKey(code: code, flags: flags)
    printJSON(["ok": true, "message": "Pressed \(combo)"])
}

// MARK: - Screenshot + Resize + Set-of-Mark Annotation

struct BoxSpec: Decodable {
    let id: String
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

func cmdScreenshot(_ args: Args) {
    let outPath = args.reqStr("out")
    let format = (args.str("format") ?? "png").lowercased()
    let maxWidth = args.int("max-width", default: 1440)
    let quality = args.dbl("quality") ?? 0.85

    let tmpPath = NSTemporaryDirectory() + "pokeclaw-raw-\(UUID().uuidString).png"
    defer { try? FileManager.default.removeItem(atPath: tmpPath) }

    var scArgs = ["-x", "-t", "png"]
    var originX = 0.0
    var originY = 0.0
    var logicalW = Double(NSScreen.main?.frame.width ?? 1440)
    var logicalH = Double(NSScreen.main?.frame.height ?? 900)

    if let winIdStr = args.str("window-id"), let winId = Int(winIdStr) {
        scArgs += ["-l", String(winId)]
        if let match = listWindowsRaw(appFilter: nil).first(where: { ($0["id"] as? Int) == winId }) {
            originX = Double((match["x"] as? Int) ?? 0)
            originY = Double((match["y"] as? Int) ?? 0)
            logicalW = Double((match["w"] as? Int) ?? Int(logicalW))
            logicalH = Double((match["h"] as? Int) ?? Int(logicalH))
        }
    } else if let appName = args.str("app") {
        let wins = listWindowsRaw(appFilter: appName)
        guard let first = wins.first, let winId = first["id"] as? Int else {
            fail("No visible window found for app \"\(appName)\".")
        }
        scArgs += ["-l", String(winId)]
        originX = Double((first["x"] as? Int) ?? 0)
        originY = Double((first["y"] as? Int) ?? 0)
        logicalW = Double((first["w"] as? Int) ?? Int(logicalW))
        logicalH = Double((first["h"] as? Int) ?? Int(logicalH))
    } else if let region = args.str("region") {
        let nums = region.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
        guard nums.count == 4, nums[2] > 0, nums[3] > 0 else {
            fail("Invalid --region \"\(region)\". Expected x,y,w,h.")
        }
        originX = nums[0]
        originY = nums[1]
        logicalW = nums[2]
        logicalH = nums[3]
        scArgs += ["-R", "\(Int(nums[0])),\(Int(nums[1])),\(Int(nums[2])),\(Int(nums[3]))"]
    } else if let dispStr = args.str("display"), let disp = Int(dispStr), disp >= 1 {
        scArgs += ["-D", String(disp)]
        if disp <= NSScreen.screens.count {
            let f = NSScreen.screens[disp - 1].frame
            originX = Double(f.origin.x)
            originY = Double(f.origin.y)
            logicalW = Double(f.size.width)
            logicalH = Double(f.size.height)
        }
    } else if let primary = NSScreen.screens.first {
        originX = Double(primary.frame.origin.x)
        originY = Double(primary.frame.origin.y)
        logicalW = Double(primary.frame.size.width)
        logicalH = Double(primary.frame.size.height)
    }

    scArgs.append(tmpPath)

    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    proc.arguments = scArgs
    let errPipe = Pipe()
    proc.standardError = errPipe
    do {
        try proc.run()
        proc.waitUntilExit()
    } catch {
        fail("Failed to run screencapture: \(error.localizedDescription)")
    }
    if proc.terminationStatus != 0 {
        let errStr = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        fail("screencapture failed (exit \(proc.terminationStatus)): \(errStr.trimmingCharacters(in: .whitespacesAndNewlines))")
    }

    guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: tmpPath) as CFURL, nil),
          let cgImg = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        fail("Could not load captured screenshot.")
    }

    let rawW = cgImg.width
    let rawH = cgImg.height
    let targetW = (maxWidth > 0 && rawW > maxWidth) ? maxWidth : rawW
    let targetH = max(1, Int((Double(rawH) * Double(targetW) / Double(rawW)).rounded()))

    let colorSpace = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: nil,
        width: targetW,
        height: targetH,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else {
        fail("Failed to create graphics context.")
    }
    ctx.interpolationQuality = .high
    ctx.draw(cgImg, in: CGRect(x: 0, y: 0, width: targetW, height: targetH))

    var annotatedIds: [String] = []
    if let annPath = args.str("annotate"),
       let data = try? Data(contentsOf: URL(fileURLWithPath: annPath)),
       let boxes = try? JSONDecoder().decode([BoxSpec].self, from: data) {
        let scaleX = Double(targetW) / max(1.0, logicalW)
        let scaleY = Double(targetH) / max(1.0, logicalH)

        let nsCtx = NSGraphicsContext(cgContext: ctx, flipped: false)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = nsCtx

        let font = NSFont.boldSystemFont(ofSize: 11)
        let textAttrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: NSColor.white
        ]
        let strokeColor = NSColor(red: 0.95, green: 0.25, blue: 0.2, alpha: 0.9)
        let badgeBg = NSColor(red: 0.85, green: 0.12, blue: 0.12, alpha: 0.92)

        for b in boxes {
            if b.w <= 2 || b.h <= 2 { continue }
            let rx = (b.x - originX) * scaleX
            let ryTop = (b.y - originY) * scaleY
            let rw = b.w * scaleX
            let rh = b.h * scaleY
            if rx + rw <= 0 || ryTop + rh <= 0 || rx >= Double(targetW) || ryTop >= Double(targetH) {
                continue
            }
            // CGContext origin is bottom-left
            let ry = Double(targetH) - ryTop - rh
            let rect = NSRect(x: rx, y: ry, width: rw, height: rh)
            strokeColor.setStroke()
            let path = NSBezierPath(rect: rect)
            path.lineWidth = 1.5
            path.stroke()

            let label = b.id as NSString
            let labelSize = label.size(withAttributes: textAttrs)
            let padX = 3.0
            let padY = 1.0
            let bx = max(0.0, min(Double(targetW) - labelSize.width - padX * 2, rx))
            let by = min(Double(targetH) - labelSize.height - padY * 2, max(0.0, ry + rh - labelSize.height - padY * 2))
            let badgeRect = NSRect(x: bx, y: by, width: labelSize.width + padX * 2, height: labelSize.height + padY * 2)
            badgeBg.setFill()
            NSBezierPath(roundedRect: badgeRect, xRadius: 3, yRadius: 3).fill()
            label.draw(at: NSPoint(x: bx + padX, y: by + padY), withAttributes: textAttrs)
            annotatedIds.append(b.id)
        }
        NSGraphicsContext.restoreGraphicsState()
    }

    guard let outImg = ctx.makeImage() else {
        fail("Failed to finalize screenshot image.")
    }

    let utType: CFString = (format == "jpeg" || format == "jpg")
        ? (UTType.jpeg.identifier as CFString)
        : (UTType.png.identifier as CFString)
    let outUrl = URL(fileURLWithPath: outPath) as CFURL
    guard let dest = CGImageDestinationCreateWithURL(outUrl, utType, 1, nil) else {
        fail("Failed to create image destination at \(outPath).")
    }
    let props: CFDictionary = (format == "jpeg" || format == "jpg")
        ? ([kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        : ([:] as CFDictionary)
    CGImageDestinationAddImage(dest, outImg, props)
    if !CGImageDestinationFinalize(dest) {
        fail("Failed to write output image.")
    }

    let fileBytes = (try? FileManager.default.attributesOfItem(atPath: outPath)[.size] as? Int) ?? 0
    printJSON([
        "ok": true,
        "path": outPath,
        "bytes": fileBytes,
        "width": targetW,
        "height": targetH,
        "logicalWidth": Int(logicalW),
        "logicalHeight": Int(logicalH),
        "originX": Int(originX),
        "originY": Int(originY),
        "format": (format == "jpeg" || format == "jpg") ? "jpeg" : "png",
        "annotatedCount": annotatedIds.count,
        "annotatedIds": annotatedIds
    ])
}

// MARK: - Dispatch

let args = Args(CommandLine.arguments)
switch args.command {
case "permissions":
    cmdPermissions()
case "apps":
    cmdApps(args)
case "app-action":
    cmdAppAction(args)
case "windows":
    cmdWindows(args)
case "window-action":
    cmdWindowAction(args)
case "snapshot":
    cmdSnapshot(args)
case "click":
    cmdClick(args)
case "drag":
    cmdDrag(args)
case "scroll":
    cmdScroll(args)
case "type":
    cmdType(args)
case "hotkey":
    cmdHotkey(args)
case "screenshot":
    cmdScreenshot(args)
default:
    fail("Unknown command: \(args.command)")
}
