import Foundation

/// Manages the native iOS reverse tunnel to Poke (`PokeTunnel` protocol)
/// and routes incoming MCP tool calls from Poke's assistant to the local iPhone ToolRegistry.
final class PokeTunnelService: @unchecked Sendable {
    private let apiBase: String
    private let session: URLSession
    private let registry: ToolRegistry
    private var mcpServer: MobileMCPServer!

    private var yamux: YamuxSession?
    private var connectionID: String?
    private var activeToken: String?
    private var syncTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    private var stopRequested = false
    private var reconnectAttempts = 0
    private let maxReconnectAttempts = 15

    var onStatusChange: (@Sendable (TunnelStatus) -> Void)?
    var onToolStart: (@Sendable (UUID, String, String) -> Void)?
    var onToolEnd: (@Sendable (UUID, String, ToolResult, Int) -> Void)?
    var onPermissionCheck: (@Sendable (ToolDefinition, [String: Any]) async -> PermissionDecision)?

    init(
        registry: ToolRegistry,
        apiBase: String = PokeAuthClient.defaultAPIBase,
        session: URLSession = .shared
    ) {
        self.registry = registry
        self.apiBase = apiBase.hasSuffix("/") ? String(apiBase.dropLast()) : apiBase
        self.session = session

        self.mcpServer = MobileMCPServer(
            listTools: { [weak self] in
                self?.registry.enabledTools() ?? []
            },
            onCallTool: { [weak self] name, args in
                guard let self else { return ToolResult.error("Tunnel stopped") }
                return await self.executeToolCall(name: name, args: args)
            }
        )
    }

    func connect(token: String) async throws {
        stopRequested = false
        reconnectAttempts = 0
        activeToken = token
        try await startTunnelOnce(token: token)
    }

    func disconnect() async {
        stopRequested = true
        syncTask?.cancel()
        syncTask = nil
        reconnectTask?.cancel()
        reconnectTask = nil

        if let yamux {
            await yamux.close()
            self.yamux = nil
        }

        if let id = connectionID, let token = activeToken {
            await deleteConnection(id: id, token: token)
        }
        connectionID = nil
        KeychainStore.delete(.lastConnectionId)
        onStatusChange?(.disconnected)
    }

    // MARK: - Tunnel Setup

    private func startTunnelOnce(token: String) async throws {
        onStatusChange?(.connecting)

        if let staleID = KeychainStore.load(.lastConnectionId), !staleID.isEmpty {
            await deleteConnection(id: staleID, token: token)
            KeychainStore.delete(.lastConnectionId)
        }

        guard let createURL = URL(string: "\(apiBase)/mcp/connections/cli") else {
            throw NSError(domain: "PokeTunnel", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid API base URL"])
        }

        var req = URLRequest(url: createURL)
        req.httpMethod = "POST"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "name": "pokeclaw-mobile",
            "serverUrl": "http://127.0.0.1:0/mcp",
            "tunnel": true,
        ])

        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse else {
            throw NSError(domain: "PokeTunnel", code: 2, userInfo: [NSLocalizedDescriptionKey: "Non-HTTP response"])
        }
        if http.statusCode == 401 || http.statusCode == 403 {
            throw NSError(domain: "PokeTunnel", code: http.statusCode, userInfo: [NSLocalizedDescriptionKey: "AUTH_INVALID"])
        }
        guard (200..<300).contains(http.statusCode) else {
            let body = String(data: data, encoding: .utf8) ?? ""
            throw NSError(domain: "PokeTunnel", code: http.statusCode, userInfo: [NSLocalizedDescriptionKey: "Failed to create tunnel (HTTP \(http.statusCode)): \(body.prefix(160))"])
        }

        guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let connID = json["id"] as? String,
              let tunnelObj = json["tunnel"] as? [String: Any],
              let upstreamRaw = tunnelObj["upstreamUrl"] as? String,
              let tunnelToken = tunnelObj["token"] as? String else {
            throw NSError(domain: "PokeTunnel", code: 3, userInfo: [NSLocalizedDescriptionKey: "Server returned incomplete tunnel config"])
        }

        connectionID = connID
        KeychainStore.save(connID, for: .lastConnectionId)

        let wsBase = upstreamRaw
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            .replacingOccurrences(of: "https://", with: "wss://")
            .replacingOccurrences(of: "http://", with: "ws://")

        guard let wsURL = URL(string: "\(wsBase)/piko/v1/upstream/\(connID)") else {
            throw NSError(domain: "PokeTunnel", code: 4, userInfo: [NSLocalizedDescriptionKey: "Invalid upstream WebSocket URL"])
        }

        var wsReq = URLRequest(url: wsURL)
        wsReq.setValue("Bearer \(tunnelToken)", forHTTPHeaderField: "Authorization")
        let wsTask = session.webSocketTask(with: wsReq)
        wsTask.maximumMessageSize = 16 * 1024 * 1024
        wsTask.resume()

        let yamuxSession = YamuxSession(
            webSocket: wsTask,
            onStream: { [weak self] stream in
                await self?.handleIncomingStream(stream)
            },
            onClosed: { [weak self] _ in
                await self?.handleUnexpectedDisconnect()
            }
        )
        self.yamux = yamuxSession
        await yamuxSession.start()

        await activateAndSyncTools(connectionID: connID, token: token)

        syncTask?.cancel()
        syncTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 30_000_000_000)
                if Task.isCancelled { break }
                guard let self, let id = self.connectionID, let tok = self.activeToken else { break }
                _ = await self.syncTools(connectionID: id, token: tok)
            }
        }
    }

    private func handleIncomingStream(_ stream: YamuxStream) async {
        defer { Task { await stream.close() } }
        do {
            let request = try await HTTPStreamCodec.readRequest(from: stream)
            let responseBytes = await mcpServer.handleHTTPRequest(request)
            try await stream.write(responseBytes)
        } catch {
            let errBody = Data("Bad Gateway".utf8)
            let resp = HTTPStreamCodec.encodeResponse(status: 502, statusText: "Bad Gateway", body: errBody)
            try? await stream.write(resp)
        }
    }

    private func handleUnexpectedDisconnect() async {
        guard !stopRequested, let token = activeToken else { return }
        syncTask?.cancel()
        syncTask = nil
        yamux = nil

        if reconnectAttempts >= maxReconnectAttempts {
            onStatusChange?(.error("Connection lost after \(maxReconnectAttempts) retries. Tap Reconnect."))
            return
        }
        reconnectAttempts += 1
        let attempt = reconnectAttempts
        onStatusChange?(.reconnecting(attempt: attempt))

        let delaySecs = min(pow(2.0, Double(attempt - 1)), 30.0)
        reconnectTask?.cancel()
        reconnectTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delaySecs * 1_000_000_000))
            guard !Task.isCancelled, let self, !self.stopRequested else { return }
            do {
                try await self.startTunnelOnce(token: token)
                self.reconnectAttempts = 0
            } catch {
                await self.handleUnexpectedDisconnect()
            }
        }
    }

    private func activateAndSyncTools(connectionID: String, token: String) async {
        if let url = URL(string: "\(apiBase)/mcp/connections/\(connectionID)/activate-tunnel") {
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            _ = try? await session.data(for: req)
        }
        let syncedCount = await syncTools(connectionID: connectionID, token: token)
        let toolCount = syncedCount ?? registry.enabledTools().count
        onStatusChange?(.connected(connectionId: connectionID, toolCount: toolCount))
    }

    @discardableResult
    func syncTools(connectionID: String, token: String) async -> Int? {
        guard let url = URL(string: "\(apiBase)/mcp/connections/\(connectionID)/sync-tools") else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        guard let (data, resp) = try? await session.data(for: req),
              let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let tools = json["tools"] as? [Any] else {
            return nil
        }
        return tools.count
    }

    private func deleteConnection(id: String, token: String) async {
        guard let url = URL(string: "\(apiBase)/mcp/connections/\(id)") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "DELETE"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        _ = try? await session.data(for: req)
    }

    // MARK: - Tool Execution

    private func executeToolCall(name: String, args: [String: Any]) async -> ToolResult {
        let callID = UUID()
        let summary = Self.summarizeArgs(args)

        guard let tool = registry.tool(named: name) else {
            let err = ToolResult.error("Unknown or disabled tool \"\(name)\".")
            onToolStart?(callID, name, summary)
            onToolEnd?(callID, name, err, 0)
            return err
        }

        if let checker = onPermissionCheck {
            let decision = await checker(tool, args)
            if decision == .deny {
                let denied = ToolResult.error("Permission denied by user for tool \"\(name)\".")
                onToolStart?(callID, name, summary)
                onToolEnd?(callID, name, denied, 0)
                return denied
            }
        }

        onToolStart?(callID, name, summary)
        let start = Date()
        let result = await tool.handler(args)
        let ms = Int(Date().timeIntervalSince(start) * 1000)
        onToolEnd?(callID, name, result, ms)
        return result
    }

    static func summarizeArgs(_ args: [String: Any]) -> String {
        guard !args.isEmpty else { return "" }
        let parts = args.keys.sorted().prefix(4).map { key -> String in
            let raw = "\(args[key] ?? "")"
            let clean = raw.replacingOccurrences(of: "\n", with: " ")
            let clipped = clean.count > 48 ? String(clean.prefix(48)) + "…" : clean
            return "\(key)=\(clipped)"
        }
        return parts.joined(separator: ", ")
    }
}
