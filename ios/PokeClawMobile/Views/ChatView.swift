import PhotosUI
import SwiftUI
import UIKit

struct ChatView: View {
    @EnvironmentObject var controller: AppController
    @StateObject private var speech = SpeechInputService()
    @State private var inputText = ""
    @State private var pendingLinkPrompt: String?
    @State private var selectedPhotoItem: PhotosPickerItem?
    @State private var attachedImage: UIImage?

    private let quickActions: [(String, String)] = [
        ("iPhone Status", "Check my iPhone battery, storage, and brightness."),
        ("Today's Plan", "List my calendar events for today and my open reminders."),
        ("Health Today", "How many steps and active calories do I have in Apple Health today?"),
        ("HomeKit", "List my HomeKit accessories and scenes."),
    ]

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                statusBanner

                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 14) {
                            if controller.messages.isEmpty {
                                emptyState
                            }
                            ForEach(controller.messages) { msg in
                                messageRow(msg)
                                    .id(msg.id)
                            }
                        }
                        .padding()
                    }
                    .onChange(of: controller.messages.count) { _, _ in
                        if let last = controller.messages.last {
                            withAnimation { proxy.scrollTo(last.id, anchor: .bottom) }
                        }
                    }
                }

                Divider()
                composerBar
            }
            .navigationTitle("PokeClaw Mobile")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        ForEach(PermissionMode.allCases) { mode in
                            Button {
                                controller.permissionMode = mode
                            } label: {
                                if controller.permissionMode == mode {
                                    Label(mode.label, systemImage: "checkmark")
                                } else {
                                    Text(mode.label)
                                }
                            }
                        }
                    } label: {
                        Text(controller.permissionMode.label)
                            .font(.caption.weight(.medium))
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Color(.secondarySystemBackground))
                            .clipShape(Capsule())
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        controller.clearChat()
                    } label: {
                        Image(systemName: "square.and.pencil")
                    }
                    .disabled(controller.messages.isEmpty)
                }
            }
            .onAppear {
                applyIncomingDraft(controller.draftPrompt)
            }
            .onChange(of: controller.draftPrompt) { _, newDraft in
                applyIncomingDraft(newDraft)
            }
            .alert(
                "Replace Current Draft?",
                isPresented: Binding(
                    get: { pendingLinkPrompt != nil },
                    set: { if !$0 { pendingLinkPrompt = nil } }
                )
            ) {
                Button("Replace", role: .destructive) {
                    if let prompt = pendingLinkPrompt {
                        inputText = prompt
                    }
                    pendingLinkPrompt = nil
                }
                Button("Append") {
                    if let prompt = pendingLinkPrompt {
                        inputText = inputText + "\n" + prompt
                    }
                    pendingLinkPrompt = nil
                }
                Button("Cancel", role: .cancel) {
                    pendingLinkPrompt = nil
                }
            } message: {
                Text("A PokeClaw link provided a new prompt. Keep your current draft or replace it?")
            }
            .onChange(of: selectedPhotoItem) { _, newItem in
                Task {
                    if let data = try? await newItem?.loadTransferable(type: Data.self),
                       let img = UIImage(data: data) {
                        attachedImage = img
                    }
                }
            }
        }
    }

    private var statusBanner: some View {
        HStack(spacing: 8) {
            Circle()
                .fill(statusColor)
                .frame(width: 8, height: 8)
            Text(controller.tunnelStatus.label)
                .font(.caption.weight(.medium))
            Spacer()
            if !controller.tunnelStatus.isConnected {
                Button("Connect") {
                    Task { await controller.connectTunnel() }
                }
                .font(.caption.weight(.semibold))
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(Color(.secondarySystemBackground))
    }

    private var statusColor: Color {
        switch controller.tunnelStatus {
        case .connected: return .green
        case .connecting, .reconnecting, .authenticating: return .orange
        case .error: return .red
        case .disconnected: return .gray
        }
    }

    private var emptyState: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Poke on your iPhone")
                    .font(.title2.bold())
                Text("PokeClaw Mobile exposes your iPhone's Calendar, Reminders, Contacts, Apple Health, Location, Maps, HomeKit, Photos/OCR, Browser, and Apple Shortcuts directly to Poke.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .padding(.top, 12)

            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
                ForEach(quickActions, id: \.0) { title, prompt in
                    Button {
                        Task { await controller.sendPrompt(prompt) }
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(title)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.primary)
                            Text(prompt)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                                .multilineTextAlignment(.leading)
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color(.secondarySystemBackground))
                        .clipShape(RoundedRectangle(cornerRadius: 14))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    @ViewBuilder
    private func messageRow(_ msg: ChatMessage) -> some View {
        switch msg.role {
        case .user:
            HStack {
                Spacer(minLength: 44)
                VStack(alignment: .trailing, spacing: 4) {
                    if let note = msg.attachmentNote {
                        Label(note, systemImage: "photo")
                            .font(.caption2)
                            .foregroundStyle(.white.opacity(0.85))
                    }
                    Text(msg.text)
                        .font(.body)
                        .foregroundStyle(.white)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(Color.accentColor)
                .clipShape(RoundedRectangle(cornerRadius: 18))
            }

        case .assistant:
            VStack(alignment: .leading, spacing: 8) {
                ForEach(msg.toolCalls) { tc in
                    ToolCardView(record: tc)
                }
                if msg.text.isEmpty && controller.isWaitingForPoke {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("Poke is working on your iPhone…")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                } else if !msg.text.isEmpty {
                    Text(msg.text)
                        .font(.body)
                        .textSelection(.enabled)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(Color(.secondarySystemBackground))
                        .clipShape(RoundedRectangle(cornerRadius: 18))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

        case .system:
            Text(msg.text)
                .font(.caption)
                .foregroundStyle(.orange)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.orange.opacity(0.12))
                .clipShape(RoundedRectangle(cornerRadius: 12))
        }
    }

    private var composerBar: some View {
        VStack(spacing: 8) {
            if let img = attachedImage {
                HStack {
                    Image(uiImage: img)
                        .resizable()
                        .scaledToFill()
                        .frame(width: 44, height: 44)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                    Text("Photo attached (Vision OCR)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button {
                        attachedImage = nil
                        selectedPhotoItem = nil
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 12)
            }

            HStack(alignment: .bottom, spacing: 8) {
                PhotosPicker(selection: $selectedPhotoItem, matching: .images) {
                    Image(systemName: "photo.badge.plus")
                        .font(.title3)
                        .foregroundStyle(.secondary)
                }
                .padding(.bottom, 6)

                TextField("Ask Poke to control your iPhone…", text: $inputText, axis: .vertical)
                    .lineLimit(1...5)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Color(.secondarySystemBackground))
                    .clipShape(RoundedRectangle(cornerRadius: 18))

                Button {
                    speech.toggle { text in
                        inputText = text
                    }
                } label: {
                    Image(systemName: speech.isRecording ? "mic.fill" : "mic")
                        .font(.title3)
                        .foregroundStyle(speech.isRecording ? .red : .secondary)
                }
                .padding(.bottom, 6)

                Button {
                    let prompt = inputText
                    let img = attachedImage
                    inputText = ""
                    attachedImage = nil
                    selectedPhotoItem = nil
                    if speech.isRecording { speech.stop() }
                    Task { await controller.sendPrompt(prompt, attachedImage: img) }
                } label: {
                    Image(systemName: "arrow.up.circle.fill")
                        .font(.title2)
                }
                .disabled(inputText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || controller.isWaitingForPoke)
                .padding(.bottom, 4)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
        }
        .background(Color(.systemBackground))
    }

    private func applyIncomingDraft(_ draft: String) {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        controller.draftPrompt = ""
        if inputText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            inputText = draft
        } else {
            pendingLinkPrompt = draft
        }
    }
}
