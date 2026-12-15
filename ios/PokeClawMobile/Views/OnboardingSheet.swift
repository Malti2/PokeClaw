import SwiftUI

struct OnboardingSheet: View {
    @EnvironmentObject var controller: AppController
    @Environment(\.dismiss) private var dismiss
    @State private var apiKey = ""

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    VStack(alignment: .leading, spacing: 8) {
                        Image(systemName: "sparkles")
                            .font(.largeTitle)
                            .foregroundStyle(Color.accentColor)
                        Text("Welcome to PokeClaw Mobile")
                            .font(.title.bold())
                        Text("Connect your iPhone directly to Poke — no Mac required. Poke becomes your native iPhone agent with Calendar, Reminders, Health, Maps, HomeKit, Browser, Vision OCR, and Apple Shortcuts.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }

                    VStack(alignment: .leading, spacing: 10) {
                        Text("1. Sign in to Poke (Tunnel Auth)")
                            .font(.headline)
                        if controller.hasOAuthToken {
                            Label("Signed in to Poke", systemImage: "checkmark.circle.fill")
                                .foregroundStyle(.green)
                        } else {
                            Button {
                                controller.startPokeDeviceLogin()
                            } label: {
                                Text("Sign in with Poke")
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.borderedProminent)

                            if let code = controller.activeDeviceCode {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("Approve this code in Safari:")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                    Text(code.userCode)
                                        .font(.title2.monospaced().bold())
                                        .textSelection(.enabled)
                                }
                                .padding(12)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Color(.secondarySystemBackground))
                                .clipShape(RoundedRectangle(cornerRadius: 12))
                            }
                        }
                    }

                    VStack(alignment: .leading, spacing: 10) {
                        Text("2. Poke V2 API Key")
                            .font(.headline)
                        Text("Create a V2 API key at poke.com/kitchen/api-keys so PokeClaw Mobile can send your prompts to Poke.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        SecureField("Paste your Poke V2 API key…", text: $apiKey)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .padding(12)
                            .background(Color(.secondarySystemBackground))
                            .clipShape(RoundedRectangle(cornerRadius: 12))
                    }

                    if let err = controller.lastError {
                        Text(err)
                            .font(.caption)
                            .foregroundStyle(.red)
                    }

                    Button {
                        if !apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            controller.saveApiKey(apiKey)
                        }
                        dismiss()
                    } label: {
                        Text("Done")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .padding(.top, 8)
                }
                .padding()
            }
            .navigationTitle("Setup Poke")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Skip") { dismiss() }
                }
            }
            .onAppear {
                apiKey = controller.pokeV2ApiKey
            }
        }
    }
}
