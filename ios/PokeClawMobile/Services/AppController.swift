import Foundation
import SwiftUI
import UIKit

/// Central coordinator for PokeClaw Mobile:
/// - Owns the native Poke reverse tunnel (`PokeTunnelService`), `PokeClient`, `ToolRegistry`,
///   `MobileWorkspace`, and `BrowserController`.
/// - Streams live tool execution cards into the chat timeline and handles granular permission prompts.
@MainActor
final class AppController: ObservableObject {
    static let shared = AppController()

    @Published var messages: [ChatMessage] = []
    @Published var draftPrompt: String = ""
    @Published var tunnelStatus: TunnelStatus = .disconnected
    @Published var isWaitingForPoke: Bool = false
    @Published var permissionMode: PermissionMode = .ask {
        didSet {
            UserDefaults.standard.set(permissionMode.rawValue, forKey: "pokeclaw.permissionMode")
        }
    }
    @Published var pendingPermission: PendingPermissionRequest?
    @Published var showOnboarding: Bool = false
    @Published var pokeV2ApiKey: String = ""
    @Published var hasOAuthToken: Bool = false
    @Published var activeDeviceCode: PokeDeviceCode?
    @Published var safariLoginCode: PokeDeviceCode?
    @Published var isStartingLogin: Bool = false
    @Published var lastError: String?

    let workspace = MobileWorkspace()
    let browser = BrowserController()
    let registry = ToolRegistry()

    private let authClient = PokeAuthClient()
    private let pokeClient = PokeClient()
    private var tunnelService: PokeTunnelService!
    private var sessionAllowedTools: Set<String> = []
    private var pendingReplyContinuation: CheckedContinuation<String?, Never>?
    private var replyTimeoutTask: Task<Void, Never>?
    private var activeAssistantMessageID: UUID?
    private var authTask: Task<Void, Never>?

    private init() {
        if let savedMode = UserDefaults.standard.string(forKey: "pokeclaw.permissionMode"),
           let mode = PermissionMode(rawValue: savedMode) {
            permissionMode = mode
        }
        pokeV2ApiKey = KeychainStore.load(.pokeV2ApiKey) ?? ""
        hasOAuthToken = (KeychainStore.load(.pokeOAuthToken)?.isEmpty == false)

        registerAllTools()
        wireTunnel()

        if !hasOAuthToken || pokeV2ApiKey.isEmpty {
            showOnboarding = true
        } else {
            Task { await connectTunnel() }
        }
    }

    private func registerAllTools() {
        // Core reply tool: how Poke delivers its answer back into PokeClaw Mobile's chat UI.
        registry.register(ToolDefinition(
            name: "reply_to_mobile",
            category: .core,
            description: "Send your final reply back to the user inside PokeClaw Mobile's chat interface.",
            permission: .read,
            inputSchema: [
                "type": "object",
                "required": ["message"],
                "properties": [
                    "message": ["type": "string", "description": "Your response to display to the user."],
                ],
            ],
            handler: { [weak self] args in
                let text = (args["message"] as? String) ?? ""
                await MainActor.run {
                    self?.deliverPokeReply(text)
                }
                return .ok("Delivered reply to PokeClaw Mobile.")
            }
        ))

        registry.register(EventKitTools.makeTools())
        registry.register(ContactsTools.makeTools())
        registry.register(HealthTools.makeTools())
        registry.register(LocationMapsTools.makeTools())
        registry.register(DeviceSystemTools.makeTools())
        registry.register(PhotosVisionTools.makeTools())
        registry.register(HomeBluetoothTools.makeTools())
        registry.register(ShortcutsAppsTools.makeTools())
        registry.register(browser.makeTools())
        registry.register(workspace.makeTools())
    }

    private func wireTunnel() {
        tunnelService = PokeTunnelService(registry: registry)

        tunnelService.onStatusChange = { [weak self] status in
            Task { @MainActor in
                self?.tunnelStatus = status
            }
        }

        tunnelService.onToolStart = { [weak self] id, name, argsSummary in
            guard name != "reply_to_mobile" else { return }
            Task { @MainActor in
                self?.recordToolStart(id: id, name: name, argsSummary: argsSummary)
            }
        }

        tunnelService.onToolEnd = { [weak self] id, name, result, ms in
            guard name != "reply_to_mobile" else { return }
            Task { @MainActor in
                self?.recordToolEnd(id: id, result: result, durationMs: ms)
            }
        }

        tunnelService.onPermissionCheck = { [weak self] tool, args in
            guard let self else { return .deny }
            return await self.evaluatePermission(tool: tool, args: args)
        }
    }

    // MARK: - Auth & Tunnel

    func saveApiKey(_ key: String) {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        pokeV2ApiKey = trimmed
        if trimmed.isEmpty {
            KeychainStore.delete(.pokeV2ApiKey)
        } else {
            KeychainStore.save(trimmed, for: .pokeV2ApiKey)
        }
    }

    func startPokeDeviceLogin() {
        authTask?.cancel()
        lastError = nil
        isStartingLogin = true
        authTask = Task { [weak self] in
            guard let self else { return }
            do {
                let code = try await authClient.requestDeviceCode()
                self.isStartingLogin = false
                self.activeDeviceCode = code
                self.safariLoginCode = code
                self.tunnelStatus = .authenticating(userCode: code.userCode, loginURL: code.loginURL)

                let token = try await authClient.pollForToken(
                    deviceCode: code.deviceCode,
                    intervalSeconds: code.intervalSeconds
                )
                KeychainStore.save(token, for: .pokeOAuthToken)
                self.hasOAuthToken = true
                self.activeDeviceCode = nil
                self.safariLoginCode = nil
                await self.connectTunnel()
            } catch is CancellationError {
                self.isStartingLogin = false
                self.activeDeviceCode = nil
                self.safariLoginCode = nil
            } catch {
                self.isStartingLogin = false
                self.activeDeviceCode = nil
                self.safariLoginCode = nil
                self.lastError = error.localizedDescription
                self.tunnelStatus = .error(error.localizedDescription)
            }
        }
    }

    func signOutPoke() async {
        authTask?.cancel()
        await tunnelService.disconnect()
        KeychainStore.delete(.pokeOAuthToken)
        hasOAuthToken = false
        activeDeviceCode = nil
        sessionAllowedTools.removeAll()
    }

    func connectTunnel() async {
        guard let token = KeychainStore.load(.pokeOAuthToken), !token.isEmpty else {
            tunnelStatus = .disconnected
            showOnboarding = true
            return
        }
        lastError = nil
        do {
            try await tunnelService.connect(token: token)
        } catch {
            if error.localizedDescription == "AUTH_INVALID" {
                KeychainStore.delete(.pokeOAuthToken)
                hasOAuthToken = false
                tunnelStatus = .error("Poke session expired. Please sign in again.")
                showOnboarding = true
            } else {
                tunnelStatus = .error(error.localizedDescription)
                lastError = error.localizedDescription
            }
        }
    }

    func disconnectTunnel() async {
        await tunnelService.disconnect()
    }

    func setCategoryEnabled(_ category: ToolCategory, enabled: Bool) {
        registry.setCategoryEnabled(category, enabled: enabled)
        objectWillChange.send()
    }

    // MARK: - Chat & External Intents

    func queueExternalPrompt(_ prompt: String) {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        Task { await sendPrompt(trimmed) }
    }

    func handleIncomingURL(_ url: URL) {
        guard url.scheme == "pokeclaw" else { return }
        if let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
           let prompt = comps.queryItems?.first(where: { $0.name == "prompt" })?.value,
           !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            // Prefill the chat composer so external apps cannot auto-send prompts without user confirmation.
            draftPrompt = prompt
        }
    }

    func sendPrompt(_ prompt: String, attachedImage: UIImage? = nil) async {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        guard !isWaitingForPoke else { return }

        var attachmentNote: String?
        var attachmentContext: String?

        if let img = attachedImage, let cg = img.cgImage {
            attachmentNote = "Attached photo (OCR extracted)"
            if let ocr = try? await PhotosVisionTools.runOCR(on: cg), !ocr.isEmpty {
                attachmentContext = "[Attached iPhone Photo — On-Device Vision OCR]\n\(ocr)"
            } else {
                attachmentContext = "[User attached a photo from their iPhone; no text detected via OCR.]"
            }
        }

        messages.append(ChatMessage(role: .user, text: trimmed, attachmentNote: attachmentNote))

        if !tunnelStatus.isConnected {
            await connectTunnel()
        }

        guard !pokeV2ApiKey.isEmpty else {
            messages.append(ChatMessage(
                role: .system,
                text: "Poke V2 API key is not configured yet. Open Settings to add your key from https://poke.com/kitchen/api-keys."
            ))
            showOnboarding = true
            return
        }

        let placeholder = ChatMessage(role: .assistant, text: "")
        activeAssistantMessageID = placeholder.id
        messages.append(placeholder)
        isWaitingForPoke = true

        let wsNote = registry.isCategoryEnabled(.workspace) ? workspace.contextNote() : nil
        let fullPayload = PokeClient.buildMobileAgentMessage(
            prompt: trimmed,
            workspaceNote: wsNote,
            attachmentContext: attachmentContext
        )

        do {
            try await pokeClient.sendMessage(fullPayload, apiKey: pokeV2ApiKey)
        } catch {
            isWaitingForPoke = false
            updateActiveAssistantText("Error: \(error.localizedDescription)")
            activeAssistantMessageID = nil
            return
        }

        // Wait for Poke to call `reply_to_mobile` over the tunnel (up to 3 minutes).
        // The timeout task resumes the continuation with nil so the chat never deadlocks.
        let reply: String? = await withCheckedContinuation { cont in
            self.pendingReplyContinuation = cont
            self.replyTimeoutTask?.cancel()
            self.replyTimeoutTask = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: 180_000_000_000)
                guard !Task.isCancelled, let self, let pending = self.pendingReplyContinuation else { return }
                self.pendingReplyContinuation = nil
                pending.resume(returning: nil)
            }
        }
        replyTimeoutTask?.cancel()
        replyTimeoutTask = nil
        pendingReplyContinuation = nil
        isWaitingForPoke = false
        if let reply {
            updateActiveAssistantText(reply)
        } else if let id = activeAssistantMessageID,
                  let idx = messages.firstIndex(where: { $0.id == id }),
                  messages[idx].text.isEmpty {
            messages[idx].text = "Timed out waiting for Poke's reply. Check that the tunnel is connected."
        }
        activeAssistantMessageID = nil
    }

    func clearChat() {
        messages.removeAll()
        sessionAllowedTools.removeAll()
    }

    // MARK: - Internal Helpers

    private func deliverPokeReply(_ text: String) {
        replyTimeoutTask?.cancel()
        replyTimeoutTask = nil
        if let cont = pendingReplyContinuation {
            pendingReplyContinuation = nil
            cont.resume(returning: text)
        } else {
            messages.append(ChatMessage(role: .assistant, text: text))
        }
    }

    private func updateActiveAssistantText(_ text: String) {
        guard let id = activeAssistantMessageID,
              let idx = messages.firstIndex(where: { $0.id == id }) else {
            messages.append(ChatMessage(role: .assistant, text: text))
            return
        }
        messages[idx].text = text
    }

    private func recordToolStart(id: UUID, name: String, argsSummary: String) {
        let card = ToolCallRecord(id: id, name: name, argsSummary: argsSummary, isRunning: true)
        if let msgID = activeAssistantMessageID,
           let idx = messages.firstIndex(where: { $0.id == msgID }) {
            messages[idx].toolCalls.append(card)
        } else {
            let msg = ChatMessage(role: .assistant, text: "", toolCalls: [card])
            activeAssistantMessageID = msg.id
            messages.append(msg)
        }
    }

    private func recordToolEnd(id: UUID, result: ToolResult, durationMs: Int) {
        for i in messages.indices.reversed() {
            if let tIdx = messages[i].toolCalls.firstIndex(where: { $0.id == id }) {
                messages[i].toolCalls[tIdx].output = result.output
                messages[i].toolCalls[tIdx].isError = result.isError
                messages[i].toolCalls[tIdx].isRunning = false
                messages[i].toolCalls[tIdx].durationMs = durationMs
                return
            }
        }
    }

    private func evaluatePermission(tool: ToolDefinition, args: [String: Any]) async -> PermissionDecision {
        if tool.permission == .read { return .allow }
        switch permissionMode {
        case .readonly: return .deny
        case .auto: return .allow
        case .ask:
            if sessionAllowedTools.contains(tool.name) { return .allow }
            let fullArgs = Self.formatFullArgs(args)
            let decision = await withCheckedContinuation { cont in
                var resolved = false
                self.pendingPermission = PendingPermissionRequest(
                    toolName: tool.name,
                    toolDescription: tool.description,
                    argsSummary: fullArgs,
                    resolve: { dec in
                        guard !resolved else { return }
                        resolved = true
                        self.pendingPermission = nil
                        cont.resume(returning: dec)
                    }
                )
            }
            if decision == .allowSession {
                sessionAllowedTools.insert(tool.name)
                return .allow
            }
            return decision
        }
    }

    private static func formatFullArgs(_ args: [String: Any]) -> String {
        guard !args.isEmpty else { return "" }
        if JSONSerialization.isValidJSONObject(args),
           let data = try? JSONSerialization.data(withJSONObject: args, options: [.prettyPrinted, .sortedKeys]),
           let str = String(data: data, encoding: .utf8) {
            return str
        }
        return args.keys.sorted().map { "\($0): \(args[$0] ?? "")" }.joined(separator: "\n")
    }
}
