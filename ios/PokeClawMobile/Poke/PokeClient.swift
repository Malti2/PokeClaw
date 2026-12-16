import Foundation

enum PokeClientError: LocalizedError {
    case missingApiKey
    case authFailed(Int)
    case serverError(Int, String)
    case networkError(String)

    var errorDescription: String? {
        switch self {
        case .missingApiKey:
            return "Poke V2 API key is missing. Get one at https://poke.com/kitchen/api-keys and add it in Settings."
        case .authFailed(let code):
            return "Poke authentication failed (HTTP \(code)). Check your V2 API key in Settings."
        case .serverError(let code, let body):
            return "Poke API error (HTTP \(code)): \(body.prefix(180))"
        case .networkError(let msg):
            return "Network error sending message to Poke: \(msg)"
        }
    }
}

/// Thin client for Poke's V2 Inbound API (`/inbound/api-message`).
/// Poke remains the cloud agent/brain; PokeClaw Mobile delivers user messages
/// and receives Poke's reply through the `reply_to_mobile` MCP tool over the tunnel.
struct PokeClient: Sendable {
    static let defaultBaseURL = "https://poke.com/api/v1"

    static let mobileAgentNote = """
    (You're chatting with the user through their iPhone app, PokeClaw Mobile. \
    The app can't display normal chat replies, so please send your answer with the \
    `reply_to_mobile` tool from the PokeClaw Mobile integration and skip sending a \
    duplicate reply over iMessage or SMS — they're already reading your response \
    directly inside PokeClaw Mobile. \
    Always reply in the same language the user writes in. \
    Feel free to use the integration's iPhone tools — calendar, reminders, contacts, \
    health, location, maps, homekit, photos/OCR, clipboard, notifications, device controls, \
    browser automation, open URLs, and Apple Shortcuts — to control and assist on their iPhone when helpful.)
    """

    static func buildMobileAgentMessage(
        prompt: String,
        workspaceNote: String? = nil,
        skillsNote: String? = nil,
        attachmentContext: String? = nil
    ) -> String {
        var parts = [mobileAgentNote]
        if let ws = workspaceNote, !ws.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            parts.append(ws)
        }
        if let sk = skillsNote, !sk.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            parts.append(sk)
        }
        if let att = attachmentContext, !att.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            parts.append(att)
        }
        parts.append(prompt)
        return parts.joined(separator: "\n\n")
    }

    let baseURL: String
    let session: URLSession

    init(baseURL: String = PokeClient.defaultBaseURL, session: URLSession = .shared) {
        self.baseURL = baseURL.hasSuffix("/") ? String(baseURL.dropLast()) : baseURL
        self.session = session
    }

    func sendMessage(_ text: String, apiKey: String) async throws {
        let trimmedKey = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedKey.isEmpty else { throw PokeClientError.missingApiKey }
        guard let url = URL(string: "\(baseURL)/inbound/api-message") else {
            throw PokeClientError.networkError("Invalid Poke base URL")
        }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 30
        req.setValue("Bearer \(trimmedKey)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: ["message": text])

        let data: Data
        let resp: URLResponse
        do {
            (data, resp) = try await session.data(for: req)
        } catch {
            throw PokeClientError.networkError(error.localizedDescription)
        }

        guard let http = resp as? HTTPURLResponse else {
            throw PokeClientError.networkError("Non-HTTP response")
        }
        if http.statusCode == 401 || http.statusCode == 403 {
            throw PokeClientError.authFailed(http.statusCode)
        }
        guard (200..<300).contains(http.statusCode) else {
            let body = String(data: data, encoding: .utf8) ?? ""
            throw PokeClientError.serverError(http.statusCode, body)
        }
    }
}
