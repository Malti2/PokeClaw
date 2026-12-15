import Foundation
import UIKit

enum ShortcutsAppsTools {
    static func makeTools() -> [ToolDefinition] {
        [
            ToolDefinition(
                name: "ios_open_url",
                category: .shortcutsApps,
                description: "Open a URL or iPhone app deep-link (https://, tel:, sms:, mailto:, facetime:, maps://, whatsapp://, spotify://, calshow://, etc.).",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["url"],
                    "properties": [
                        "url": ["type": "string", "description": "URL or app scheme to open."],
                    ],
                ],
                handler: { args in
                    guard let raw = args["url"] as? String,
                          let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)) else {
                        return .error("Valid url is required.")
                    }
                    let opened = await Task { @MainActor in
                        await UIApplication.shared.open(url)
                    }.value
                    return opened
                        ? .ok("Opened \(url.absoluteString).")
                        : .error("iOS could not open \(url.absoluteString) (app not installed or scheme blocked).")
                }
            ),
            ToolDefinition(
                name: "ios_run_shortcut",
                category: .shortcutsApps,
                description: "Run any Apple Shortcut on the iPhone by name (with optional text input) to control system-wide iOS features like Focus Mode, Wi-Fi, Low Power Mode, Alarms, Messages, or custom automations.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["name"],
                    "properties": [
                        "name": ["type": "string", "description": "Exact name of the Apple Shortcut."],
                        "input": ["type": "string", "description": "Optional text input passed into the Shortcut."],
                    ],
                ],
                handler: { args in
                    guard let name = args["name"] as? String, !name.isEmpty else {
                        return .error("Shortcut name is required.")
                    }
                    var comps = URLComponents(string: "shortcuts://run-shortcut")!
                    var items = [URLQueryItem(name: "name", value: name)]
                    if let input = args["input"] as? String, !input.isEmpty {
                        items.append(URLQueryItem(name: "input", value: "text"))
                        items.append(URLQueryItem(name: "text", value: input))
                    }
                    comps.queryItems = items
                    guard let url = comps.url else {
                        return .error("Could not build shortcuts:// URL.")
                    }
                    let opened = await Task { @MainActor in
                        await UIApplication.shared.open(url)
                    }.value
                    return opened
                        ? .ok("Triggered Apple Shortcut \"\(name)\".")
                        : .error("Could not launch Apple Shortcuts app.")
                }
            ),
        ]
    }
}
