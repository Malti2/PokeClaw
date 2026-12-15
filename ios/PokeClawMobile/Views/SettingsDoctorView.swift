import Contacts
import EventKit
import HealthKit
import Photos
import SwiftUI

struct SettingsDoctorView: View {
    @EnvironmentObject var controller: AppController
    @State private var apiKeyDraft = ""
    @State private var showKeySaved = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Poke Connection") {
                    HStack {
                        Text("Tunnel Status")
                        Spacer()
                        Text(controller.tunnelStatus.label)
                            .foregroundStyle(.secondary)
                    }

                    if let code = controller.activeDeviceCode {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Enter code on poke.com/device:")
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
                    }

                    if controller.hasOAuthToken {
                        if controller.tunnelStatus.isConnected {
                            Button("Disconnect Tunnel") {
                                Task { await controller.disconnectTunnel() }
                            }
                        } else {
                            Button("Connect Poke Tunnel") {
                                Task { await controller.connectTunnel() }
                            }
                        }
                        Button("Sign Out of Poke", role: .destructive) {
                            Task { await controller.signOutPoke() }
                        }
                    } else {
                        Button("Sign in with Poke (Device Login)") {
                            controller.startPokeDeviceLogin()
                        }
                    }
                }

                Section("Poke V2 API Key") {
                    SecureField("Paste V2 API key (poke.com/kitchen/api-keys)", text: $apiKeyDraft)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button(showKeySaved ? "Saved" : "Save API Key") {
                        controller.saveApiKey(apiKeyDraft)
                        showKeySaved = true
                        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                            showKeySaved = false
                        }
                    }
                }

                Section("Permission Mode") {
                    Picker("Mode", selection: $controller.permissionMode) {
                        ForEach(PermissionMode.allCases) { mode in
                            Text(mode.label).tag(mode)
                        }
                    }
                    .pickerStyle(.segmented)
                    Text(controller.permissionMode.description)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Section("iPhone Control Capabilities (\(controller.registry.enabledTools().count) active tools)") {
                    ForEach(ToolCategory.allCases.filter { $0 != .core }) { cat in
                        Toggle(isOn: Binding(
                            get: { controller.registry.isCategoryEnabled(cat) },
                            set: { controller.setCategoryEnabled(cat, enabled: $0) }
                        )) {
                            Label(cat.rawValue, systemImage: cat.icon)
                        }
                    }
                }

                Section("iOS Permissions Doctor") {
                    permissionRow("Calendar", status: calendarStatus)
                    permissionRow("Reminders", status: remindersStatus)
                    permissionRow("Contacts", status: contactsStatus)
                    permissionRow("Photos", status: photosStatus)
                    permissionRow("Apple Health", status: HKHealthStore.isHealthDataAvailable() ? "Available" : "Unavailable")
                    Button("Open iOS Settings") {
                        if let url = URL(string: UIApplication.openSettingsURLString) {
                            UIApplication.shared.open(url)
                        }
                    }
                }
            }
            .navigationTitle("iPhone Control")
            .sheet(item: $controller.safariLoginCode) { code in
                SafariSheetView(url: code.loginURL)
                    .ignoresSafeArea()
            }
            .onAppear {
                apiKeyDraft = controller.pokeV2ApiKey
            }
        }
    }

    private func permissionRow(_ title: String, status: String) -> some View {
        HStack {
            Text(title)
            Spacer()
            Text(status)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    private var calendarStatus: String {
        switch EKEventStore.authorizationStatus(for: .event) {
        case .fullAccess: return "Granted"
        case .writeOnly: return "Write Only"
        case .denied, .restricted: return "Denied"
        default: return "Not Asked"
        }
    }

    private var remindersStatus: String {
        switch EKEventStore.authorizationStatus(for: .reminder) {
        case .fullAccess: return "Granted"
        case .writeOnly: return "Write Only"
        case .denied, .restricted: return "Denied"
        default: return "Not Asked"
        }
    }

    private var contactsStatus: String {
        switch CNContactStore.authorizationStatus(for: .contacts) {
        case .authorized: return "Granted"
        case .denied, .restricted: return "Denied"
        default: return "Not Asked"
        }
    }

    private var photosStatus: String {
        switch PHPhotoLibrary.authorizationStatus(for: .readWrite) {
        case .authorized: return "Full"
        case .limited: return "Limited"
        case .denied, .restricted: return "Denied"
        default: return "Not Asked"
        }
    }
}
