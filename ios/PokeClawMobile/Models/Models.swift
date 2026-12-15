import Foundation

enum PermissionMode: String, CaseIterable, Codable, Identifiable {
    case ask
    case auto
    case readonly

    var id: String { rawValue }

    var label: String {
        switch self {
        case .ask: return "Ask"
        case .auto: return "Auto"
        case .readonly: return "Read-only"
        }
    }

    var description: String {
        switch self {
        case .ask: return "Confirm write & control actions before running."
        case .auto: return "Allow Poke to run all enabled iPhone tools automatically."
        case .readonly: return "Allow read-only tools only; block all mutations and controls."
        }
    }
}

enum ToolPermissionLevel: String, Codable {
    case read
    case write
}

enum PermissionDecision {
    case allow
    case allowSession
    case deny
}

struct PendingPermissionRequest: Identifiable {
    let id = UUID()
    let toolName: String
    let toolDescription: String
    let argsSummary: String
    let resolve: (PermissionDecision) -> Void
}

struct ToolCallRecord: Identifiable, Equatable {
    let id: UUID
    let name: String
    let argsSummary: String
    var output: String?
    var isError: Bool
    var isRunning: Bool
    var durationMs: Int?
    let timestamp: Date

    init(
        id: UUID = UUID(),
        name: String,
        argsSummary: String,
        output: String? = nil,
        isError: Bool = false,
        isRunning: Bool = true,
        durationMs: Int? = nil,
        timestamp: Date = Date()
    ) {
        self.id = id
        self.name = name
        self.argsSummary = argsSummary
        self.output = output
        self.isError = isError
        self.isRunning = isRunning
        self.durationMs = durationMs
        self.timestamp = timestamp
    }
}

struct ChatMessage: Identifiable, Equatable {
    enum Role: String, Codable {
        case user
        case assistant
        case system
    }

    let id: UUID
    let role: Role
    var text: String
    var toolCalls: [ToolCallRecord]
    var attachmentNote: String?
    let timestamp: Date

    init(
        id: UUID = UUID(),
        role: Role,
        text: String,
        toolCalls: [ToolCallRecord] = [],
        attachmentNote: String? = nil,
        timestamp: Date = Date()
    ) {
        self.id = id
        self.role = role
        self.text = text
        self.toolCalls = toolCalls
        self.attachmentNote = attachmentNote
        self.timestamp = timestamp
    }
}

enum TunnelStatus: Equatable {
    case disconnected
    case authenticating(userCode: String, loginURL: URL)
    case connecting
    case connected(connectionId: String, toolCount: Int)
    case reconnecting(attempt: Int)
    case error(String)

    var label: String {
        switch self {
        case .disconnected: return "Offline"
        case .authenticating: return "Sign in"
        case .connecting: return "Connecting"
        case .connected(_, let count): return "Poke Live (\(count) tools)"
        case .reconnecting(let n): return "Reconnecting (#\(n))"
        case .error: return "Error"
        }
    }

    var isConnected: Bool {
        if case .connected = self { return true }
        return false
    }
}
