import Foundation

struct ToolImage: Sendable {
    let base64Data: String
    let mimeType: String
}

struct ToolResult: Sendable {
    let output: String
    let isError: Bool
    let images: [ToolImage]

    init(output: String, isError: Bool = false, images: [ToolImage] = []) {
        self.output = output
        self.isError = isError
        self.images = images
    }

    static func ok(_ output: String, images: [ToolImage] = []) -> ToolResult {
        ToolResult(output: output, isError: false, images: images)
    }

    static func error(_ message: String) -> ToolResult {
        ToolResult(output: "Error: \(message)", isError: true)
    }
}

enum ToolCategory: String, CaseIterable, Codable, Identifiable {
    case core = "Core"
    case calendarReminders = "Calendar & Reminders"
    case contacts = "Contacts"
    case health = "Apple Health"
    case locationMaps = "Location & Maps"
    case device = "Device & System"
    case photosVision = "Photos & Vision OCR"
    case homeBluetooth = "HomeKit & Bluetooth"
    case browser = "Browser Automation"
    case shortcutsApps = "Shortcuts & Apps"
    case workspace = "Workspace & Memory"

    var id: String { rawValue }

    var icon: String {
        switch self {
        case .core: return "bubble.left.and.bubble.right"
        case .calendarReminders: return "calendar"
        case .contacts: return "person.crop.circle"
        case .health: return "heart.fill"
        case .locationMaps: return "location.fill"
        case .device: return "iphone"
        case .photosVision: return "photo.on.rectangle.angled"
        case .homeBluetooth: return "homekit"
        case .browser: return "safari"
        case .shortcutsApps: return "square.stack.3d.up.fill"
        case .workspace: return "doc.text.fill"
        }
    }
}

struct ToolDefinition: @unchecked Sendable {
    let name: String
    let category: ToolCategory
    let description: String
    let permission: ToolPermissionLevel
    let inputSchema: [String: Any]
    let handler: @Sendable ([String: Any]) async -> ToolResult
}

final class ToolRegistry: @unchecked Sendable {
    private static let disabledCategoriesKey = "pokeclaw.disabledCategories"

    private let lock = NSLock()
    private let defaults: UserDefaults?
    private var tools: [String: ToolDefinition] = [:]
    private var order: [String] = []
    private var disabledCategories: Set<ToolCategory> = []

    init(defaults: UserDefaults? = .standard) {
        self.defaults = defaults
        if let saved = defaults?.stringArray(forKey: Self.disabledCategoriesKey) {
            let restored = saved.compactMap { ToolCategory(rawValue: $0) }.filter { $0 != .core }
            self.disabledCategories = Set(restored)
        }
    }

    func register(_ tool: ToolDefinition) {
        lock.lock()
        defer { lock.unlock() }
        if tools[tool.name] == nil {
            order.append(tool.name)
        }
        tools[tool.name] = tool
    }

    func register(_ list: [ToolDefinition]) {
        for t in list { register(t) }
    }

    func setCategoryEnabled(_ category: ToolCategory, enabled: Bool) {
        lock.lock()
        defer { lock.unlock() }
        if category == .core { return } // reply_to_mobile is always required
        if enabled {
            disabledCategories.remove(category)
        } else {
            disabledCategories.insert(category)
        }
        defaults?.set(disabledCategories.map(\.rawValue).sorted(), forKey: Self.disabledCategoriesKey)
    }

    func isCategoryEnabled(_ category: ToolCategory) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return !disabledCategories.contains(category)
    }

    func enabledTools() -> [ToolDefinition] {
        lock.lock()
        defer { lock.unlock() }
        return order.compactMap { name in
            guard let t = tools[name], !disabledCategories.contains(t.category) else { return nil }
            return t
        }
    }

    func allTools() -> [ToolDefinition] {
        lock.lock()
        defer { lock.unlock() }
        return order.compactMap { tools[$0] }
    }

    func tool(named name: String) -> ToolDefinition? {
        lock.lock()
        defer { lock.unlock() }
        guard let t = tools[name], !disabledCategories.contains(t.category) else { return nil }
        return t
    }
}
