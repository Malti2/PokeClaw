import SwiftUI

struct WorkspaceView: View {
    let workspace: MobileWorkspace
    @State private var files: [String] = []
    @State private var selectedFile: String?
    @State private var editorText = ""
    @State private var newFileName = ""
    @State private var showNewFileAlert = false
    @State private var duplicateFileError: String?

    var body: some View {
        NavigationStack {
            List {
                Section("PokeClaw Mobile Context") {
                    ForEach(files, id: \.self) { file in
                        NavigationLink(file) {
                            WorkspaceFileEditor(workspace: workspace, filePath: file)
                        }
                    }
                }
            }
            .navigationTitle("Workspace")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showNewFileAlert = true
                    } label: {
                        Image(systemName: "plus")
                    }
                }
            }
            .onAppear {
                files = workspace.listFiles()
            }
            .alert("New Memory File", isPresented: $showNewFileAlert) {
                TextField("memory/shortcuts.md", text: $newFileName)
                Button("Create") {
                    let clean = newFileName.trimmingCharacters(in: .whitespacesAndNewlines)
                    let path = clean.hasSuffix(".md") ? clean : "\(clean).md"
                    if !clean.isEmpty {
                        if workspace.readFile(path) != nil {
                            duplicateFileError = "\"\(path)\" already exists. Open it from the list to edit."
                        } else {
                            workspace.writeFile(path, content: "# \(clean)\n\n")
                            files = workspace.listFiles()
                        }
                        newFileName = ""
                    }
                }
                Button("Cancel", role: .cancel) { newFileName = "" }
            }
            .alert("File Already Exists", isPresented: Binding(
                get: { duplicateFileError != nil },
                set: { if !$0 { duplicateFileError = nil } }
            )) {
                Button("OK", role: .cancel) { duplicateFileError = nil }
            } message: {
                Text(duplicateFileError ?? "")
            }
        }
    }
}

private struct WorkspaceFileEditor: View {
    let workspace: MobileWorkspace
    let filePath: String
    @State private var content = ""
    @State private var savedBanner = false

    var body: some View {
        TextEditor(text: $content)
            .font(.system(.body, design: .monospaced))
            .padding(8)
            .navigationTitle(filePath)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(savedBanner ? "Saved" : "Save") {
                        workspace.writeFile(filePath, content: content)
                        savedBanner = true
                        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                            savedBanner = false
                        }
                    }
                    .fontWeight(.semibold)
                }
            }
            .onAppear {
                content = workspace.readFile(filePath) ?? ""
            }
    }
}
