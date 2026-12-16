import AppKit
import Foundation

struct DaemonStatus: Decodable {
    let pid: Int?
    let connected: Bool?
    let reconnecting: Bool?
    let toolCount: Int?
    let activeTool: String?
    let healthSummary: String?
    let warnings: [String]?
    let updatedAt: String?
}

final class MenubarController: NSObject {
    private let statusItem: NSStatusItem
    private let menu = NSMenu()
    private let tunnelItem = NSMenuItem(title: "Tunnel: checking…", action: nil, keyEquivalent: "")
    private let agentItem = NSMenuItem(title: "Agent: idle", action: nil, keyEquivalent: "")
    private let loadItem = NSMenuItem(title: "M1 Load: …", action: nil, keyEquivalent: "")
    private let diskItem = NSMenuItem(title: "Disk / RAM: …", action: nil, keyEquivalent: "")
    private var timer: Timer?

    private let statusPath: String = {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        return "\(home)/.config/pokeclaw/daemon-status.json"
    }()

    override init() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        super.init()
        setupMenu()
        refresh()
        timer = Timer.scheduledTimer(withTimeInterval: 3.0, repeats: true) { [weak self] _ in
            self?.refresh()
        }
    }

    private func setupMenu() {
        tunnelItem.isEnabled = false
        agentItem.isEnabled = false
        loadItem.isEnabled = false
        diskItem.isEnabled = false

        menu.addItem(tunnelItem)
        menu.addItem(agentItem)
        menu.addItem(NSMenuItem.separator())
        menu.addItem(loadItem)
        menu.addItem(diskItem)
        menu.addItem(NSMenuItem.separator())

        let openTerm = NSMenuItem(title: "Open PokeClaw in Terminal", action: #selector(openTerminal), keyEquivalent: "o")
        openTerm.target = self
        menu.addItem(openTerm)

        let syncItem = NSMenuItem(title: "Sync MACHINE.md Context", action: #selector(syncMachine), keyEquivalent: "s")
        syncItem.target = self
        menu.addItem(syncItem)

        let startDaemon = NSMenuItem(title: "Start / Restart Background Daemon", action: #selector(restartDaemon), keyEquivalent: "r")
        startDaemon.target = self
        menu.addItem(startDaemon)

        menu.addItem(NSMenuItem.separator())
        let quit = NSMenuItem(title: "Quit PokeClaw Menubar", action: #selector(quitApp), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)

        statusItem.menu = menu
    }

    private func readDaemonStatus() -> DaemonStatus? {
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: statusPath)) else { return nil }
        return try? JSONDecoder().decode(DaemonStatus.self, from: data)
    }

    private func currentLoad1m() -> Double {
        var loads = [Double](repeating: 0, count: 3)
        getloadavg(&loads, 3)
        return loads[0]
    }

    private func freeDiskGb() -> Double {
        let attrs = try? FileManager.default.attributesOfFileSystem(forPath: "/")
        let free = (attrs?[.systemFreeSize] as? NSNumber)?.doubleValue ?? 0
        return free / 1_073_741_824.0
    }

    private func refresh() {
        let load = currentLoad1m()
        let freeGb = freeDiskGb()
        let status = readDaemonStatus()

        var isFresh = false
        if let updated = status?.updatedAt {
            let fmt = ISO8601DateFormatter()
            fmt.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            let parsed = fmt.date(from: updated) ?? ISO8601DateFormatter().date(from: updated)
            if let d = parsed, Date().timeIntervalSince(d) < 30 {
                isFresh = true
            }
        }

        let connected = isFresh && (status?.connected == true)
        let reconnecting = isFresh && (status?.reconnecting == true)
        let hasWarning = freeGb < 10.0 || ((status?.warnings?.isEmpty == false) && isFresh)

        let dot = connected ? "●" : (reconnecting ? "◌" : "○")
        let warnPrefix = hasWarning ? "⚠ " : ""
        statusItem.button?.title = "🌴 \(warnPrefix)\(dot) \(String(format: "%.1f", load))"

        if connected {
            tunnelItem.title = "Tunnel: Connected (\(status?.toolCount ?? 0) tools · PID \(status?.pid ?? 0))"
        } else if reconnecting {
            tunnelItem.title = "Tunnel: Reconnecting…"
        } else {
            tunnelItem.title = "Tunnel: Offline (run 'pokeclaw daemon install')"
        }

        if let active = status?.activeTool, !active.isEmpty, isFresh {
            agentItem.title = "Agent: running \(active)…"
        } else {
            agentItem.title = "Agent: idle"
        }

        loadItem.title = String(format: "M1 Load (1m): %.2f · %d cores", load, ProcessInfo.processInfo.processorCount)
        if let hs = status?.healthSummary, isFresh {
            diskItem.title = hs
        } else {
            let totalRamGb = Double(ProcessInfo.processInfo.physicalMemory) / 1_073_741_824.0
            diskItem.title = String(format: "Disk: %.1f GB free · RAM: %.0f GB%@", freeGb, totalRamGb, freeGb < 10 ? " ⚠ LOW DISK" : "")
        }
    }

    private func runShell(_ cmd: String) {
        let task = Process()
        task.launchPath = "/bin/zsh"
        task.arguments = ["-lc", "export PATH=\"$HOME/.bun/bin:/opt/homebrew/bin:$PATH\"; \(cmd)"]
        try? task.run()
    }

    @objc private func openTerminal() {
        let script = """
        tell application "Terminal"
            activate
            do script "pokeclaw"
        end tell
        """
        let task = Process()
        task.launchPath = "/usr/bin/osascript"
        task.arguments = ["-e", script]
        try? task.run()
    }

    @objc private func syncMachine() {
        runShell("pokeclaw sync-machine")
    }

    @objc private func restartDaemon() {
        runShell("pokeclaw daemon install")
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [weak self] in
            self?.refresh()
        }
    }

    @objc private func quitApp() {
        NSApplication.shared.terminate(nil)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let controller = MenubarController()
app.run()
