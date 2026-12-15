import AVFoundation
import Foundation
import UIKit
import UserNotifications

enum DeviceSystemTools {
    private static let synthesizer = AVSpeechSynthesizer()

    static func makeTools() -> [ToolDefinition] {
        [
            ToolDefinition(
                name: "ios_device_info",
                category: .device,
                description: "Read iPhone device status: model, iOS version, battery level & charging state, low-power mode, screen brightness, free storage, thermal state.",
                permission: .read,
                inputSchema: ["type": "object", "properties": [String: Any]()],
                handler: { _ in
                    let info = await MainActor.run { () -> String in
                        let dev = UIDevice.current
                        dev.isBatteryMonitoringEnabled = true
                        let batPct = dev.batteryLevel >= 0 ? "\(Int(dev.batteryLevel * 100))%" : "unknown"
                        let batState: String
                        switch dev.batteryState {
                        case .charging: batState = "charging"
                        case .full: batState = "full"
                        case .unplugged: batState = "unplugged"
                        default: batState = "unknown"
                        }
                        let brightness = Int(UIScreen.main.brightness * 100)
                        let lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
                        let thermal: String
                        switch ProcessInfo.processInfo.thermalState {
                        case .nominal: thermal = "nominal"
                        case .fair: thermal = "fair"
                        case .serious: thermal = "serious"
                        case .critical: thermal = "critical"
                        @unknown default: thermal = "unknown"
                        }
                        let freeBytes = (try? URL(fileURLWithPath: NSHomeDirectory())
                            .resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
                            .volumeAvailableCapacityForImportantUsage) ?? 0
                        let freeGB = String(format: "%.1f GB", Double(freeBytes) / 1_000_000_000.0)
                        return """
                        Device: \(dev.name) (\(dev.model))
                        OS: \(dev.systemName) \(dev.systemVersion)
                        Battery: \(batPct) (\(batState)), Low Power Mode: \(lowPower)
                        Brightness: \(brightness)%
                        Thermal: \(thermal)
                        Available Storage: \(freeGB)
                        """
                    }
                    return .ok(info)
                }
            ),
            ToolDefinition(
                name: "ios_device_brightness",
                category: .device,
                description: "Set the iPhone screen brightness (0.0 to 1.0).",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["level"],
                    "properties": [
                        "level": ["type": "number", "description": "Brightness between 0.0 and 1.0."],
                    ],
                ],
                handler: { args in
                    guard let level = args["level"] as? Double else {
                        return .error("level (0.0–1.0) is required.")
                    }
                    let clamped = max(0.0, min(1.0, level))
                    await MainActor.run {
                        UIScreen.main.brightness = CGFloat(clamped)
                    }
                    return .ok("Set screen brightness to \(Int(clamped * 100))%.")
                }
            ),
            ToolDefinition(
                name: "ios_device_flashlight",
                category: .device,
                description: "Turn the iPhone flashlight (LED torch) on or off.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["on"],
                    "properties": [
                        "on": ["type": "boolean"],
                        "level": ["type": "number", "description": "Optional torch intensity 0.1–1.0."],
                    ],
                ],
                handler: { args in
                    guard let on = args["on"] as? Bool else {
                        return .error("on (boolean) is required.")
                    }
                    guard let device = AVCaptureDevice.default(for: .video), device.hasTorch else {
                        return .error("This device does not have a controllable flashlight (or running in Simulator).")
                    }
                    do {
                        try device.lockForConfiguration()
                        if on {
                            let lvl = Float(max(0.1, min(1.0, (args["level"] as? Double) ?? 1.0)))
                            try device.setTorchModeOn(level: lvl)
                        } else {
                            device.torchMode = .off
                        }
                        device.unlockForConfiguration()
                        return .ok("Flashlight \(on ? "ON" : "OFF").")
                    } catch {
                        return .error("Flashlight error: \(error.localizedDescription)")
                    }
                }
            ),
            ToolDefinition(
                name: "ios_device_haptic",
                category: .device,
                description: "Trigger haptic feedback on the iPhone (success, warning, error, impact).",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "properties": [
                        "style": ["type": "string", "enum": ["success", "warning", "error", "impact"]],
                    ],
                ],
                handler: { args in
                    let style = (args["style"] as? String) ?? "success"
                    await MainActor.run {
                        switch style {
                        case "warning": UINotificationFeedbackGenerator().notificationOccurred(.warning)
                        case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
                        case "impact": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                        default: UINotificationFeedbackGenerator().notificationOccurred(.success)
                        }
                    }
                    return .ok("Triggered \(style) haptic.")
                }
            ),
            ToolDefinition(
                name: "ios_speak",
                category: .device,
                description: "Speak text aloud on the iPhone using native iOS Text-to-Speech.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["text"],
                    "properties": [
                        "text": ["type": "string"],
                        "language": ["type": "string", "description": "BCP-47 voice language (e.g. de-DE, en-US)."],
                    ],
                ],
                handler: { args in
                    guard let text = args["text"] as? String, !text.isEmpty else {
                        return .error("text is required.")
                    }
                    let lang = args["language"] as? String
                    await MainActor.run {
                        let utterance = AVSpeechUtterance(string: text)
                        if let lang { utterance.voice = AVSpeechSynthesisVoice(language: lang) }
                        synthesizer.speak(utterance)
                    }
                    return .ok("Speaking \(text.count) chars aloud.")
                }
            ),
            ToolDefinition(
                name: "ios_clipboard_read",
                category: .device,
                description: "Read the current text from the iPhone clipboard.",
                permission: .read,
                inputSchema: ["type": "object", "properties": [String: Any]()],
                handler: { _ in
                    let text = await MainActor.run { UIPasteboard.general.string }
                    return .ok(text ?? "(clipboard is empty or non-text)")
                }
            ),
            ToolDefinition(
                name: "ios_clipboard_write",
                category: .device,
                description: "Copy text to the iPhone clipboard.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["text"],
                    "properties": [
                        "text": ["type": "string"],
                    ],
                ],
                handler: { args in
                    guard let text = args["text"] as? String else {
                        return .error("text is required.")
                    }
                    await MainActor.run { UIPasteboard.general.string = text }
                    return .ok("Copied \(text.count) chars to clipboard.")
                }
            ),
            ToolDefinition(
                name: "ios_notification_schedule",
                category: .device,
                description: "Schedule a local iPhone notification / timer alert after N seconds or at an ISO-8601 time.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["title", "body"],
                    "properties": [
                        "title": ["type": "string"],
                        "body": ["type": "string"],
                        "inSeconds": ["type": "number", "description": "Delay in seconds (default 5)."],
                        "atIso": ["type": "string", "description": "Optional ISO-8601 fire date/time."],
                    ],
                ],
                handler: { args in
                    guard let title = args["title"] as? String,
                          let body = args["body"] as? String else {
                        return .error("title and body are required.")
                    }
                    let center = UNUserNotificationCenter.current()
                    do {
                        let granted = try await center.requestAuthorization(options: [.alert, .sound, .badge])
                        guard granted else { return .error("Notification permission not granted.") }
                        let content = UNMutableNotificationContent()
                        content.title = title
                        content.body = body
                        content.sound = .default

                        let trigger: UNNotificationTrigger
                        if let atDate = EventKitTools.parseDate(args["atIso"] as? String) {
                            let comps = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: atDate)
                            trigger = UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)
                        } else {
                            let secs = max(1, (args["inSeconds"] as? Double) ?? 5)
                            trigger = UNTimeIntervalNotificationTrigger(timeInterval: secs, repeats: false)
                        }

                        let id = "pokeclaw-\(UUID().uuidString.prefix(8))"
                        let req = UNNotificationRequest(identifier: id, content: content, trigger: trigger)
                        try await center.add(req)
                        return .ok("Scheduled notification \"\(title)\" (id=\(id)).")
                    } catch {
                        return .error("Notification failed: \(error.localizedDescription)")
                    }
                }
            ),
            ToolDefinition(
                name: "ios_notification_list",
                category: .device,
                description: "List pending scheduled PokeClaw Mobile notifications.",
                permission: .read,
                inputSchema: ["type": "object", "properties": [String: Any]()],
                handler: { _ in
                    let reqs = await UNUserNotificationCenter.current().pendingNotificationRequests()
                    if reqs.isEmpty { return .ok("No pending notifications.") }
                    let lines = reqs.map { "- [\($0.identifier)] \($0.content.title): \($0.content.body)" }
                    return .ok(lines.joined(separator: "\n"))
                }
            ),
            ToolDefinition(
                name: "ios_notification_cancel",
                category: .device,
                description: "Cancel a pending notification by ID, or all when id is omitted.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "properties": [
                        "id": ["type": "string", "description": "Notification identifier; omit to cancel all."],
                    ],
                ],
                handler: { args in
                    let center = UNUserNotificationCenter.current()
                    if let id = args["id"] as? String, !id.isEmpty {
                        center.removePendingNotificationRequests(withIdentifiers: [id])
                        return .ok("Cancelled notification \(id).")
                    }
                    center.removeAllPendingNotificationRequests()
                    return .ok("Cancelled all pending notifications.")
                }
            ),
        ]
    }
}
