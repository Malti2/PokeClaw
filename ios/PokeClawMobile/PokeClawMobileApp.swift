import SwiftUI

@main
struct PokeClawMobileApp: App {
    @StateObject private var controller = AppController.shared

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(controller)
                .onOpenURL { url in
                    controller.handleIncomingURL(url)
                }
        }
    }
}
