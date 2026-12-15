import CoreBluetooth
import Foundation
import HomeKit

@MainActor
private final class HomeKitBridge: NSObject, HMHomeManagerDelegate {
    private let manager = HMHomeManager()
    private var ready = false
    private var waiters: [CheckedContinuation<[HMHome], Never>] = []

    override init() {
        super.init()
        manager.delegate = self
    }

    func fetchHomes() async -> [HMHome] {
        if ready || !manager.homes.isEmpty {
            return manager.homes
        }
        return await withCheckedContinuation { cont in
            waiters.append(cont)
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 2_500_000_000)
                if !self.waiters.isEmpty {
                    let pending = self.waiters
                    self.waiters.removeAll()
                    for w in pending { w.resume(returning: self.manager.homes) }
                }
            }
        }
    }

    nonisolated func homeManagerDidUpdateHomes(_ manager: HMHomeManager) {
        Task { @MainActor in
            ready = true
            let pending = waiters
            waiters.removeAll()
            for w in pending { w.resume(returning: manager.homes) }
        }
    }
}

private final class BLEScanner: NSObject, CBCentralManagerDelegate, @unchecked Sendable {
    private var manager: CBCentralManager?
    private var discovered: [UUID: (name: String, rssi: Int)] = [:]
    private var continuation: CheckedContinuation<[(name: String, rssi: Int)], Never>?
    private let queue = DispatchQueue(label: "com.pokeclaw.mobile.ble")

    func scan(seconds: Double) async -> [(name: String, rssi: Int)] {
        await withCheckedContinuation { cont in
            queue.async {
                self.continuation = cont
                self.discovered.removeAll()
                self.manager = CBCentralManager(delegate: self, queue: self.queue)
                self.queue.asyncAfter(deadline: .now() + min(6.0, max(1.0, seconds))) {
                    self.finish()
                }
            }
        }
    }

    private func finish() {
        manager?.stopScan()
        let items = discovered.values.sorted { $0.rssi > $1.rssi }
        continuation?.resume(returning: items)
        continuation = nil
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state == .poweredOn {
            central.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
        } else if central.state == .unauthorized || central.state == .unsupported || central.state == .poweredOff {
            finish()
        }
    }

    func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        let name = peripheral.name
            ?? (advertisementData[CBAdvertisementDataLocalNameKey] as? String)
            ?? "Unknown BLE (\(peripheral.identifier.uuidString.prefix(6)))"
        discovered[peripheral.identifier] = (name: name, rssi: RSSI.intValue)
    }
}

enum HomeBluetoothTools {
    @MainActor private static let homeBridge = HomeKitBridge()

    static func makeTools() -> [ToolDefinition] {
        [
            ToolDefinition(
                name: "ios_home_list",
                category: .homeBluetooth,
                description: "List Apple HomeKit homes, rooms, accessories (lights, switches, thermostats), and scenes.",
                permission: .read,
                inputSchema: ["type": "object", "properties": [String: Any]()],
                handler: { _ in
                    let homes = await MainActor.run { homeBridge }.fetchHomes()
                    if homes.isEmpty {
                        return .ok("No HomeKit homes configured (or HomeKit access not granted).")
                    }
                    var lines: [String] = []
                    for home in homes {
                        lines.append("Home: \(home.name)")
                        for acc in home.accessories.prefix(40) {
                            let room = acc.room?.name ?? "Default"
                            let reachable = acc.isReachable ? "online" : "offline"
                            lines.append("  - Accessory: \(acc.name) [\(room)] (\(reachable))")
                        }
                        for scene in home.actionSets.prefix(20) {
                            lines.append("  - Scene: \(scene.name)")
                        }
                    }
                    return .ok(lines.joined(separator: "\n"))
                }
            ),
            ToolDefinition(
                name: "ios_home_control",
                category: .homeBluetooth,
                description: "Control a HomeKit accessory (power on/off or brightness 0–100) or execute a HomeKit scene by name.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["name"],
                    "properties": [
                        "name": ["type": "string", "description": "Accessory or scene name (case-insensitive substring)."],
                        "kind": ["type": "string", "enum": ["accessory", "scene"], "description": "Default accessory."],
                        "power": ["type": "boolean", "description": "Turn accessory on or off."],
                        "brightness": ["type": "integer", "description": "Optional brightness 0–100 for dimmable lights."],
                    ],
                ],
                handler: { args in
                    guard let targetName = (args["name"] as? String)?.lowercased(), !targetName.isEmpty else {
                        return .error("name is required.")
                    }
                    let kind = (args["kind"] as? String) ?? "accessory"
                    let homes = await MainActor.run { homeBridge }.fetchHomes()
                    guard !homes.isEmpty else { return .error("No HomeKit homes available.") }

                    if kind == "scene" {
                        for home in homes {
                            if let scene = home.actionSets.first(where: { $0.name.lowercased().contains(targetName) }) {
                                do {
                                    try await home.executeActionSet(scene)
                                    return .ok("Executed HomeKit scene \"\(scene.name)\".")
                                } catch {
                                    return .error("Failed to execute scene: \(error.localizedDescription)")
                                }
                            }
                        }
                        return .error("No HomeKit scene matching \"\(targetName)\".")
                    }

                    for home in homes {
                        if let acc = home.accessories.first(where: { $0.name.lowercased().contains(targetName) }) {
                            var updated: [String] = []
                            var errors: [String] = []
                            for service in acc.services {
                                for char in service.characteristics {
                                    if let pwr = args["power"] as? Bool, char.characteristicType == HMCharacteristicTypePowerState {
                                        do {
                                            try await char.writeValue(pwr)
                                            updated.append("power=\(pwr)")
                                        } catch {
                                            errors.append("power: \(error.localizedDescription)")
                                        }
                                    }
                                    if let br = args["brightness"] as? Int, char.characteristicType == HMCharacteristicTypeBrightness {
                                        do {
                                            try await char.writeValue(max(0, min(100, br)))
                                            updated.append("brightness=\(br)%")
                                        } catch {
                                            errors.append("brightness: \(error.localizedDescription)")
                                        }
                                    }
                                }
                            }
                            if !errors.isEmpty && updated.isEmpty {
                                return .error("Failed to update \"\(acc.name)\": \(errors.joined(separator: "; "))")
                            }
                            if updated.isEmpty {
                                return .error("Found \"\(acc.name)\" but no matching power/brightness characteristic was found.")
                            }
                            if !errors.isEmpty {
                                return .error("Partially updated \"\(acc.name)\" (\(updated.joined(separator: ", "))) with errors: \(errors.joined(separator: "; "))")
                            }
                            return .ok("Updated \"\(acc.name)\": \(updated.joined(separator: ", ")).")
                        }
                    }
                    return .error("No HomeKit accessory matching \"\(targetName)\".")
                }
            ),
            ToolDefinition(
                name: "ios_bluetooth_scan",
                category: .homeBluetooth,
                description: "Scan nearby Bluetooth Low Energy (BLE) devices around the iPhone.",
                permission: .read,
                inputSchema: [
                    "type": "object",
                    "properties": [
                        "seconds": ["type": "number", "description": "Scan duration in seconds (1–6, default 3)."],
                    ],
                ],
                handler: { args in
                    let secs = (args["seconds"] as? Double) ?? 3.0
                    let devices = await BLEScanner().scan(seconds: secs)
                    if devices.isEmpty {
                        return .ok("No BLE devices discovered (Bluetooth may be off, unauthorized, or running on Simulator).")
                    }
                    let lines = devices.prefix(25).map { "- \($0.name) (RSSI \($0.rssi) dBm)" }
                    return .ok(lines.joined(separator: "\n"))
                }
            ),
        ]
    }
}
