import AppIntents
import Foundation

/// Exposes PokeClaw Mobile to Siri, the iPhone Action Button, Back Tap, and Apple Shortcuts.
struct AskPokeClawIntent: AppIntent {
    static var title: LocalizedStringResource = "Ask PokeClaw Mobile"
    static var description = IntentDescription("Send a prompt to Poke with full access to your iPhone tools via PokeClaw Mobile.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Prompt")
    var prompt: String

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        AppController.shared.queueExternalPrompt(prompt)
        return .result(dialog: "Sent to PokeClaw Mobile.")
    }
}

struct PokeClawAppShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AskPokeClawIntent(),
            phrases: [
                "Ask \(.applicationName)",
                "Run \(.applicationName)",
            ],
            shortTitle: "Ask PokeClaw",
            systemImageName: "sparkles"
        )
    }
}
