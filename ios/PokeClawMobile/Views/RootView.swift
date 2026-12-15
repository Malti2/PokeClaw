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
            VStack(alignment: .leading, spacing: 16) {
                HStack(spacing: 12) {
                    Image(systemName: "hand.raised.fill")
                        .font(.title2)
                        .foregroundStyle(.orange)
                    VStack(alignment: .leading) {
                        Text("Poke wants to run a tool")
                            .font(.headline)
                        Text(request.toolName)
                            .font(.subheadline.monospaced())
                            .foregroundStyle(.secondary)
                    }
                }

                Text(request.toolDescription)
                    .font(.callout)

                if !request.argsSummary.isEmpty {
                    ScrollView {
                        Text(request.argsSummary)
                            .font(.caption.monospaced())
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .frame(maxHeight: 200)
                    .padding(10)
                    .background(Color(.secondarySystemBackground))
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                }

                Spacer()

                VStack(spacing: 10) {
                    Button {
                        request.resolve(.allow)
                    } label: {
                        Text("Allow Once")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)

                    Button {
                        request.resolve(.allowSession)
                    } label: {
                        Text("Allow for This Session")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)

                    Button(role: .destructive) {
                        request.resolve(.deny)
                    } label: {
                        Text("Deny")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                }
            }
            .padding()
            .navigationTitle("Approve iPhone Action")
            .navigationBarTitleDisplayMode(.inline)
            .onDisappear {
                request.resolve(.deny)
            }
        }
    }
}
