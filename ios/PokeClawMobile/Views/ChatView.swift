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

    private let quickActions: [(icon: String, title: String, prompt: String)] = [
        ("iphone", "iPhone Status", "Check my iPhone battery, storage, and brightness."),
        ("calendar", "Today's Plan", "List my calendar events for today and my open reminders."),
        ("heart.fill", "Health Today", "How many steps and active calories do I have in Apple Health today?"),
        ("house.fill", "HomeKit", "List my HomeKit accessories and scenes."),
    ]

    var body: some View {
        NavigationStack {
            ZStack {
                PokeAmbientBackground()

                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 14) {
                            statusPill
                                .frame(maxWidth: .infinity, alignment: .center)
                                .padding(.top, 4)

                            if controller.messages.isEmpty {
                                emptyState
                            }

                            ForEach(controller.messages) { msg in
                                messageRow(msg)
                                    .id(msg.id)
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.bottom, 16)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .onChange(of: controller.messages.count) { _, _ in
                        if let last = controller.messages.last {
                            withAnimation(.easeOut(duration: 0.2)) {
                                proxy.scrollTo(last.id, anchor: .bottom)
                            }
                        }
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                composerBar
                    .padding(.horizontal, 12)
                    .padding(.bottom, 8)
            }
            .navigationTitle("PokeClaw")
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
                        Label(controller.permissionMode.label, systemImage: "shield.lefthalf.filled")
                            .font(.caption.weight(.medium))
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

    private var statusPill: some View {
        HStack(spacing: 8) {
            Circle()
                .fill(statusColor)
                .frame(width: 8, height: 8)
            Text(controller.tunnelStatus.label)
                .font(.caption.weight(.medium))
                .lineLimit(1)
            if !controller.tunnelStatus.isConnected {
                Button("Connect") {
                    Task { await controller.connectTunnel() }
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(Color.accentColor)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
        .glassPill(interactive: !controller.tunnelStatus.isConnected)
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
        VStack(spacing: 24) {
            VStack(spacing: 10) {
                Image(systemName: "sparkles")
                    .font(.system(size: 30, weight: .semibold))
                    .foregroundStyle(Color.accentColor)
                    .frame(width: 64, height: 64)
                    .glassCircle(interactive: false, tint: Color.accentColor.opacity(0.18))

                Text("Ask Poke anything")
                    .font(.title2.bold())
                Text("Direct iPhone control via Calendar, Health, HomeKit, Browser & Shortcuts.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 12)
            }
            .padding(.top, 28)

            LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                ForEach(quickActions, id: \.title) { action in
                    Button {
                        Task { await controller.sendPrompt(action.prompt) }
                    } label: {
                        VStack(alignment: .leading, spacing: 8) {
                            Image(systemName: action.icon)
                                .font(.headline)
                                .foregroundStyle(Color.accentColor)
                            Text(action.title)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.primary)
                        }
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .glassCard(cornerRadius: 18, interactive: true)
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
                Spacer(minLength: 48)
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
                .padding(.horizontal, 15)
                .padding(.vertical, 10)
                .glassCard(cornerRadius: 20, tint: Color.accentColor.opacity(0.85))
            }

        case .assistant:
            VStack(alignment: .leading, spacing: 8) {
                ForEach(msg.toolCalls) { tc in
                    ToolCardView(record: tc)
                }
                if msg.text.isEmpty && controller.isWaitingForPoke {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("Poke is working…")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .glassPill()
                } else if !msg.text.isEmpty {
                    Text(msg.text)
                        .font(.body)
                        .textSelection(.enabled)
                        .padding(.horizontal, 15)
                        .padding(.vertical, 11)
                        .glassCard(cornerRadius: 20)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

        case .system:
            Label(msg.text, systemImage: "info.circle")
                .font(.caption)
                .foregroundStyle(.orange)
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .frame(maxWidth: .infinity, alignment: .leading)
                .glassCard(cornerRadius: 14, tint: Color.orange.opacity(0.14))
        }
    }

    private var composerBar: some View {
        VStack(spacing: 8) {
            if let img = attachedImage {
                HStack(spacing: 10) {
                    Image(uiImage: img)
                        .resizable()
                        .scaledToFill()
                        .frame(width: 40, height: 40)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                    Text("Photo attached (Vision OCR)")
                        .font(.caption.weight(.medium))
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
                .padding(.vertical, 8)
                .glassCard(cornerRadius: 16)
            }

            GlassGroup(spacing: 8) {
                HStack(alignment: .bottom, spacing: 8) {
                    PhotosPicker(selection: $selectedPhotoItem, matching: .images) {
                        Image(systemName: "plus")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(.primary)
                            .frame(width: 38, height: 38)
                            .glassCircle(interactive: true)
                    }

                    HStack(alignment: .bottom, spacing: 6) {
                        TextField("Ask Poke…", text: $inputText, axis: .vertical)
                            .lineLimit(1...5)
                            .padding(.leading, 14)
                            .padding(.vertical, 9)

                        Button {
                            speech.toggle { text in
                                inputText = text
                            }
                        } label: {
                            Image(systemName: speech.isRecording ? "waveform" : "mic")
                                .font(.system(size: 15, weight: .medium))
                                .foregroundStyle(speech.isRecording ? .red : .secondary)
                                .frame(width: 32, height: 32)
                        }
                        .padding(.trailing, 4)
                        .padding(.bottom, 3)
                    }
                    .glassCard(cornerRadius: 22)

                    Button {
                        let prompt = inputText
                        let img = attachedImage
                        inputText = ""
                        attachedImage = nil
                        selectedPhotoItem = nil
                        if speech.isRecording { speech.stop() }
                        Task { await controller.sendPrompt(prompt, attachedImage: img) }
                    } label: {
                        Image(systemName: "arrow.up")
                            .font(.system(size: 16, weight: .bold))
                            .foregroundStyle(.white)
                            .frame(width: 38, height: 38)
                            .glassCircle(
                                interactive: true,
                                tint: canSend ? Color.accentColor : Color.gray.opacity(0.35)
                            )
                    }
                    .disabled(!canSend)
                }
            }
        }
    }

    private var canSend: Bool {
        !inputText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !controller.isWaitingForPoke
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
