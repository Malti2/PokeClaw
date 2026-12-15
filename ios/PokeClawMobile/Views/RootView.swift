import SwiftUI

struct RootView: View {
    @EnvironmentObject var controller: AppController
    @State private var selectedTab = 0

    var body: some View {
        TabView(selection: $selectedTab) {
            ChatView()
                .tabItem {
                    Label("Poke", systemImage: "sparkles")
                }
                .tag(0)

            BrowserView(browser: controller.browser)
                .tabItem {
                    Label("Browser", systemImage: "safari")
                }
                .tag(1)

            WorkspaceView(workspace: controller.workspace)
                .tabItem {
                    Label("Workspace", systemImage: "doc.text")
                }
                .tag(2)

            SettingsDoctorView()
                .tabItem {
                    Label("Control", systemImage: "slider.horizontal.3")
                }
                .tag(3)
        }
        .sheet(isPresented: $controller.showOnboarding) {
            OnboardingSheet()
                .environmentObject(controller)
        }
        .sheet(item: $controller.pendingPermission) { req in
            PermissionApprovalSheet(request: req)
                .interactiveDismissDisabled(true)
                .presentationDetents([.medium, .large])
        }
    }
}

struct PermissionApprovalSheet: View {
    let request: PendingPermissionRequest

    var body: some View {
        NavigationStack {
            ZStack {
                PokeAmbientBackground()

                VStack(alignment: .leading, spacing: 16) {
                    HStack(spacing: 12) {
                        Image(systemName: "hand.raised.fill")
                            .font(.title3)
                            .foregroundStyle(.orange)
                            .frame(width: 44, height: 44)
                            .glassCircle(interactive: false, tint: Color.orange.opacity(0.18))
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Poke wants to run a tool")
                                .font(.headline)
                            Text(request.toolName)
                                .font(.subheadline.monospaced())
                                .foregroundStyle(.secondary)
                        }
                    }

                    Text(request.toolDescription)
                        .font(.callout)
                        .foregroundStyle(.secondary)

                    if !request.argsSummary.isEmpty {
                        ScrollView {
                            Text(request.argsSummary)
                                .font(.caption.monospaced())
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .frame(maxHeight: 200)
                        .padding(12)
                        .glassCard(cornerRadius: 14)
                    }

                    Spacer()

                    GlassGroup(spacing: 10) {
                        VStack(spacing: 10) {
                            Button {
                                request.resolve(.allow)
                            } label: {
                                Text("Allow Once")
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 4)
                            }
                            .pokeProminentButtonStyle()

                            Button {
                                request.resolve(.allowSession)
                            } label: {
                                Text("Allow for This Session")
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 4)
                            }
                            .pokeGlassButtonStyle()

                            Button(role: .destructive) {
                                request.resolve(.deny)
                            } label: {
                                Text("Deny")
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 4)
                            }
                            .pokeGlassButtonStyle()
                        }
                    }
                }
                .padding()
            }
            .navigationTitle("Approve Action")
            .navigationBarTitleDisplayMode(.inline)
            .onDisappear {
                request.resolve(.deny)
            }
        }
    }
}
