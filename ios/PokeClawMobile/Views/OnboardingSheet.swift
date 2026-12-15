import SwiftUI

struct OnboardingSheet: View {
    @EnvironmentObject var controller: AppController
    @Environment(\.dismiss) private var dismiss
    @State private var apiKey = ""

    var body: some View {
        NavigationStack {
            ZStack {
                PokeAmbientBackground()

                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        VStack(alignment: .leading, spacing: 10) {
                            Image(systemName: "sparkles")
                                .font(.title)
                                .foregroundStyle(Color.accentColor)
                                .frame(width: 52, height: 52)
                                .glassCircle(interactive: false, tint: Color.accentColor.opacity(0.18))

                            Text("Welcome to PokeClaw Mobile")
                                .font(.title.bold())
                            Text("Connect your iPhone directly to Poke — no Mac required. Poke becomes your native iPhone agent with Calendar, Reminders, Health, Maps, HomeKit, Browser, Vision OCR, and Apple Shortcuts.")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }

                        VStack(alignment: .leading, spacing: 12) {
                            Text("1. Sign in to Poke (Tunnel Auth)")
                                .font(.headline)

                            if controller.hasOAuthToken {
                                Label("Signed in to Poke", systemImage: "checkmark.circle.fill")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.green)
                            } else {
                                Button {
                                    controller.startPokeDeviceLogin()
                                } label: {
                                    HStack(spacing: 8) {
                                        if controller.isStartingLogin {
                                            ProgressView().controlSize(.small)
                                        }
                                        Text(controller.isStartingLogin ? "Starting Login…" : "Sign in with Poke")
                                    }
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 4)
                                }
                                .pokeProminentButtonStyle()
                                .disabled(controller.isStartingLogin)

                                if let code = controller.activeDeviceCode {
                                    VStack(alignment: .leading, spacing: 8) {
                                        Text("Waiting for approval on poke.com/device:")
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                        HStack {
                                            Text(code.userCode)
                                                .font(.title2.monospaced().bold())
                                                .textSelection(.enabled)
                                            Spacer()
                                            Button("Open Login") {
                                                controller.safariLoginCode = code
                                            }
                                            .font(.caption.weight(.semibold))
                                            .pokeGlassButtonStyle()
                                        }
                                    }
                                    .padding(12)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .glassCard(cornerRadius: 14)
                                }
                            }
                        }
                        .padding(16)
                        .glassCard(cornerRadius: 22)

                        VStack(alignment: .leading, spacing: 10) {
                            Text("2. Poke V2 API Key")
                                .font(.headline)
                            Text("Create a V2 API key at poke.com/kitchen/api-keys so PokeClaw Mobile can send your prompts to Poke.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            SecureField("Paste your Poke V2 API key…", text: $apiKey)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .padding(.horizontal, 14)
                                .padding(.vertical, 12)
                                .glassCard(cornerRadius: 14)
                        }
                        .padding(16)
                        .glassCard(cornerRadius: 22)

                        if let err = controller.lastError {
                            Label(err, systemImage: "exclamationmark.triangle.fill")
                                .font(.caption)
                                .foregroundStyle(.red)
                                .padding(12)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .glassCard(cornerRadius: 14, tint: Color.red.opacity(0.14))
                        }

                        Button {
                            if !apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                controller.saveApiKey(apiKey)
                            }
                            dismiss()
                        } label: {
                            Text("Done")
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 4)
                        }
                        .pokeProminentButtonStyle()
                        .padding(.top, 4)
                    }
                    .padding()
                }
            }
            .navigationTitle("Setup Poke")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Skip") { dismiss() }
                }
            }
            .sheet(item: $controller.safariLoginCode) { code in
                SafariSheetView(url: code.loginURL)
                    .ignoresSafeArea()
            }
            .onAppear {
                apiKey = controller.pokeV2ApiKey
            }
        }
    }
}
