import Foundation

struct PokeDeviceCode: Sendable {
    let deviceCode: String
    let userCode: String
    let loginURL: URL
}

enum PokeAuthError: LocalizedError {
    case failedToCreateCode(String)
    case invalidResponse(String)
    case expired
    case denied
    case invalidGrant
    case timedOut

    var errorDescription: String? {
        switch self {
        case .failedToCreateCode(let msg): return "Failed to create Poke login code: \(msg)"
        case .invalidResponse(let msg): return "Unexpected Poke auth response: \(msg)"
        case .expired: return "Poke login code expired. Please try again."
        case .denied: return "Poke login was denied."
        case .invalidGrant: return "Invalid Poke login code."
        case .timedOut: return "Poke login timed out."
        }
    }
}

/// Native Swift implementation of Poke's OAuth2 Device Flow (`poke login`).
struct PokeAuthClient: Sendable {
    static let defaultAPIBase = "https://poke.com/api/v1"
    static let defaultFrontendBase = "https://poke.com"
    private static let clientID = "poke-cli"
    private static let grantType = "urn:ietf:params:oauth:grant-type:device_code"

    let apiBase: String
    let frontendBase: String
    let session: URLSession

    init(
        apiBase: String = PokeAuthClient.defaultAPIBase,
        frontendBase: String = PokeAuthClient.defaultFrontendBase,
        session: URLSession = .shared
    ) {
        self.apiBase = apiBase
        self.frontendBase = frontendBase
        self.session = session
    }

    private var authBase: String {
        if apiBase.hasSuffix("/api/v1") {
            return String(apiBase.dropLast("/api/v1".count)) + "/api/auth"
        }
        if apiBase.hasSuffix("/api/v1/") {
            return String(apiBase.dropLast("/api/v1/".count)) + "/api/auth"
        }
        return "https://poke.com/api/auth"
    }

    func requestDeviceCode() async throws -> PokeDeviceCode {
        guard let url = URL(string: "\(authBase)/device/code") else {
            throw PokeAuthError.invalidResponse("Bad device/code URL")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "client_id": Self.clientID,
            "scope": "cli:rw",
        ])

        let (data, resp) = try await session.data(for: req)
        let http = resp as? HTTPURLResponse
        guard let code = http?.statusCode, (200..<300).contains(code) else {
            let body = String(data: data, encoding: .utf8) ?? ""
            throw PokeAuthError.failedToCreateCode("HTTP \(http?.statusCode ?? 0) \(body.prefix(160))")
        }

        guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let deviceCode = json["device_code"] as? String,
              let userCode = json["user_code"] as? String,
              !deviceCode.isEmpty, !userCode.isEmpty else {
            throw PokeAuthError.invalidResponse("Missing device_code or user_code")
        }

        let encoded = userCode.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? userCode
        guard let loginURL = URL(string: "\(frontendBase)/device?code=\(encoded)") else {
            throw PokeAuthError.invalidResponse("Could not build login URL")
        }
        return PokeDeviceCode(deviceCode: deviceCode, userCode: userCode, loginURL: loginURL)
    }

    func pollForToken(deviceCode: String, timeoutSeconds: TimeInterval = 300) async throws -> String {
        guard let url = URL(string: "\(authBase)/device/token") else {
            throw PokeAuthError.invalidResponse("Bad device/token URL")
        }
        let deadline = Date().addingTimeInterval(timeoutSeconds)
        var intervalNs: UInt64 = 2_000_000_000

        while Date() < deadline {
            try Task.checkCancellation()
            try await Task.sleep(nanoseconds: intervalNs)

            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: [
                "grant_type": Self.grantType,
                "device_code": deviceCode,
                "client_id": Self.clientID,
            ])

            let (data, resp) = try await session.data(for: req)
            let http = resp as? HTTPURLResponse
            let json = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]

            if let status = http?.statusCode, (200..<300).contains(status),
               let token = json["access_token"] as? String, !token.isEmpty {
                return token
            }

            let err = json["error"] as? String ?? ""
            switch err {
            case "authorization_pending", "":
                continue
            case "slow_down":
                intervalNs += 5_000_000_000
            case "expired_token":
                throw PokeAuthError.expired
            case "access_denied":
                throw PokeAuthError.denied
            case "invalid_grant":
                throw PokeAuthError.invalidGrant
            default:
                continue
            }
        }
        throw PokeAuthError.timedOut
    }
}
