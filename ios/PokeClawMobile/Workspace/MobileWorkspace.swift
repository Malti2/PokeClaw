import Foundation
import UIKit

/// Local PokeClaw Mobile Markdown workspace (`MACHINE.md`, `POKECLAW.md`, `MEMORY.md`, `memory/*.md`).
/// Specialized strictly for this iPhone and PokeClaw Mobile — never duplicates Poke's cloud persona.
final class MobileWorkspace: @unchecked Sendable {
    let rootURL: URL
    private let fm = FileManager.default

    init(rootURL: URL? = nil) {
        if let rootURL {
            self.rootURL = rootURL
        } else {
            let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
            self.rootURL = docs.appendingPathComponent("PokeClawWorkspace", isDirectory: true)
        }
        ensureWorkspace()
    }

    func ensureWorkspace() {
        try? fm.createDirectory(at: rootURL, withIntermediateDirectories: true)
        try? fm.createDirectory(at: rootURL.appendingPathComponent("memory", isDirectory: true), withIntermediateDirectories: true)

        let deviceName = UIDevice.current.name
        let systemVersion = UIDevice.current.systemVersion
        let model = UIDevice.current.model

        seedIfMissing("MACHINE.md", content: """
        # This iPhone (PokeClaw Mobile)

        - Device: \(deviceName) (\(model))
        - OS: iOS \(systemVersion)
        - Installed Apple Shortcuts: (add your favorite shortcut names here so Poke can run them via `ios_run_shortcut`)
        - Preferred navigation app: Apple Maps
        - HomeKit notes: (add room/scene names here)
        """)

        seedIfMissing("POKECLAW.md", content: """
        # PokeClaw Mobile — Local iPhone Playbook

        Poke is already the cloud brain and handles personality and general memory.
        This workspace only stores iPhone-local context and operating rules:

        1. Send the final chat answer with `reply_to_mobile` and skip sending a duplicate reply over iMessage or SMS.
        2. Use native iPhone tools directly (`ios_calendar_*`, `ios_reminders_*`, `ios_contacts_*`, `ios_health_*`, `ios_location_get`, `ios_maps_*`, `ios_home_*`, `ios_photos_recent`, `ios_vision_ocr`, `ios_clipboard_*`, `ios_notification_*`, `ios_device_*`, `ios_browser_*`).
        3. For system-wide iPhone actions that iOS doesn't expose directly (Focus Modes, Low Power Mode, Wi-Fi, Alarms, sending messages, custom automations), use `ios_run_shortcut` with the user's Apple Shortcuts or `ios_open_url` with app deep-links.
        4. For web tasks, use `ios_browser_open` → `ios_browser_snapshot` → `ios_browser_eval`.
        5. Persist recurring iPhone workflows, shortcut names, and HomeKit setups in `MEMORY.md` or `memory/<topic>.md` using `memory_write`.
        """)

        seedIfMissing("MEMORY.md", content: """
        # PokeClaw Mobile Memory

        <!-- Local iPhone notes: Apple Shortcut names, HomeKit scenes, recurring mobile workflows. -->
        """)
    }

    private func seedIfMissing(_ name: String, content: String) {
        let url = rootURL.appendingPathComponent(name)
        if !fm.fileExists(atPath: url.path) {
            try? content.data(using: .utf8)?.write(to: url, options: .atomic)
        }
    }

    /// Safely resolve a relative path inside the workspace, blocking `..` and symlink escapes.
    func resolveSafePath(_ relativePath: String) -> URL? {
        let trimmed = relativePath.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/\\"))
        guard !trimmed.isEmpty else { return nil }

        let canonicalRoot = rootURL.standardizedFileURL.resolvingSymlinksInPath()
        let candidate = canonicalRoot.appendingPathComponent(trimmed).standardizedFileURL

        let rootPath = canonicalRoot.path.hasSuffix("/") ? canonicalRoot.path : canonicalRoot.path + "/"
        guard candidate.path == canonicalRoot.path || candidate.path.hasPrefix(rootPath) else {
            return nil
        }

        // Verify symlink resolution of target or deepest existing ancestor
        let resolvedCheck: URL
        if fm.fileExists(atPath: candidate.path) {
            resolvedCheck = candidate.resolvingSymlinksInPath()
        } else {
            var cur = candidate.deletingLastPathComponent()
            while !fm.fileExists(atPath: cur.path) && cur.path != "/" {
                cur = cur.deletingLastPathComponent()
            }
            resolvedCheck = cur.resolvingSymlinksInPath()
        }
        guard resolvedCheck.path == canonicalRoot.path || resolvedCheck.path.hasPrefix(rootPath) else {
            return nil
        }
        return candidate
    }

    func listFiles() -> [String] {
        var result: [String] = []
        let canonicalRoot = rootURL.standardizedFileURL.resolvingSymlinksInPath()
        let rootPrefix = canonicalRoot.path.hasSuffix("/") ? canonicalRoot.path : canonicalRoot.path + "/"

        guard let enumerator = fm.enumerator(at: canonicalRoot, includingPropertiesForKeys: [.isRegularFileKey]) else {
            return result
        }
        for case let fileURL as URL in enumerator {
            guard (try? fileURL.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { continue }
            let resolved = fileURL.resolvingSymlinksInPath()
            guard resolved.path.hasPrefix(rootPrefix) else { continue }
            let rel = String(resolved.path.dropFirst(rootPrefix.count))
            if rel.hasSuffix(".md") {
                result.append(rel)
            }
        }
        return result.sorted()
    }

    func readFile(_ relativePath: String) -> String? {
        guard let url = resolveSafePath(relativePath) else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }

    @discardableResult
    func writeFile(_ relativePath: String, content: String, append: Bool = false) -> Bool {
        guard let url = resolveSafePath(relativePath) else { return false }
        try? fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if append, let existing = try? String(contentsOf: url, encoding: .utf8) {
            let sep = existing.isEmpty || existing.hasSuffix("\n") ? "" : "\n"
            let combined = existing + sep + content
            return (try? combined.write(to: url, atomically: true, encoding: .utf8)) != nil
        }
        return (try? content.write(to: url, atomically: true, encoding: .utf8)) != nil
    }

    func search(_ query: String) -> [(file: String, line: Int, text: String)] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return [] }
        var hits: [(String, Int, String)] = []
        for file in listFiles() {
            guard let content = readFile(file) else { continue }
            for (idx, line) in content.components(separatedBy: .newlines).enumerated() {
                if line.lowercased().contains(q) {
                    hits.append((file, idx + 1, line))
                    if hits.count >= 40 { return hits }
                }
            }
        }
        return hits
    }

    /// Compact context note injected into outbound Poke messages (MACHINE.md + non-empty MEMORY.md).
    func contextNote(maxChars: Int = 1800) -> String? {
        var sections: [String] = []
        if let machine = readFile("MACHINE.md")?.trimmingCharacters(in: .whitespacesAndNewlines), !machine.isEmpty {
            sections.append("[MACHINE.md]\n\(machine)")
        }
        if let mem = readFile("MEMORY.md")?.trimmingCharacters(in: .whitespacesAndNewlines),
           !mem.isEmpty,
           mem.contains(where: { _ in true }),
           !mem.replacingOccurrences(of: "# PokeClaw Mobile Memory", with: "")
                .replacingOccurrences(of: "<!-- Local iPhone notes: Apple Shortcut names, HomeKit scenes, recurring mobile workflows. -->", with: "")
                .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            sections.append("[MEMORY.md]\n\(mem)")
        }
        guard !sections.isEmpty else { return nil }
        let combined = "Local PokeClaw Mobile workspace context (use memory_read/memory_write/memory_search for full files):\n\n" + sections.joined(separator: "\n\n")
        return combined.count > maxChars ? String(combined.prefix(maxChars)) + "\n…(truncated)" : combined
    }

    func makeTools() -> [ToolDefinition] {
        [
            ToolDefinition(
                name: "memory_read",
                category: .workspace,
                description: "Read a Markdown file from the local PokeClaw Mobile workspace (e.g. MACHINE.md, POKECLAW.md, MEMORY.md, memory/<topic>.md) or list all files when path is omitted.",
                permission: .read,
                inputSchema: [
                    "type": "object",
                    "properties": [
                        "path": ["type": "string", "description": "Relative path inside the workspace. Omit to list files."],
                    ],
                ],
                handler: { [weak self] args in
                    guard let self else { return .error("Workspace unavailable") }
                    let path = (args["path"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    if path.isEmpty {
                        let files = self.listFiles()
                        return .ok(files.isEmpty ? "(workspace is empty)" : files.joined(separator: "\n"))
                    }
                    guard let content = self.readFile(path) else {
                        return .error("Could not read workspace file \"\(path)\".")
                    }
                    return .ok(content)
                }
            ),
            ToolDefinition(
                name: "memory_write",
                category: .workspace,
                description: "Write or append to a Markdown file in the local PokeClaw Mobile workspace (e.g. MEMORY.md, MACHINE.md, memory/shortcuts.md).",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["path", "content"],
                    "properties": [
                        "path": ["type": "string", "description": "Relative Markdown path (e.g. MEMORY.md or memory/notes.md)."],
                        "content": ["type": "string", "description": "Markdown content to write."],
                        "append": ["type": "boolean", "description": "Append instead of overwriting (default false)."],
                    ],
                ],
                handler: { [weak self] args in
                    guard let self else { return .error("Workspace unavailable") }
                    guard let path = args["path"] as? String,
                          let content = args["content"] as? String else {
                        return .error("path and content are required.")
                    }
                    let append = (args["append"] as? Bool) ?? false
                    guard self.writeFile(path, content: content, append: append) else {
                        return .error("Failed to write workspace file \"\(path)\" (path invalid or blocked).")
                    }
                    return .ok("\(append ? "Appended to" : "Wrote") \(path) (\(content.count) chars).")
                }
            ),
            ToolDefinition(
                name: "memory_search",
                category: .workspace,
                description: "Search across all Markdown files in the local PokeClaw Mobile workspace.",
                permission: .read,
                inputSchema: [
                    "type": "object",
                    "required": ["query"],
                    "properties": [
                        "query": ["type": "string", "description": "Case-insensitive text to search for."],
                    ],
                ],
                handler: { [weak self] args in
                    guard let self else { return .error("Workspace unavailable") }
                    guard let query = args["query"] as? String, !query.isEmpty else {
                        return .error("query is required.")
                    }
                    let hits = self.search(query)
                    if hits.isEmpty { return .ok("No matches for \"\(query)\".") }
                    return .ok(hits.map { "\($0.file):\($0.line): \($0.text)" }.joined(separator: "\n"))
                }
            ),
        ]
    }
}
