import CoreLocation
import Foundation
import MapKit
import UIKit

@MainActor
private final class OneShotLocationDelegate: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var continuation: CheckedContinuation<CLLocation, Error>?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    func fetchLocation() async throws -> CLLocation {
        let status = manager.authorizationStatus
        if status == .notDetermined {
            manager.requestWhenInUseAuthorization()
            try await Task.sleep(nanoseconds: 800_000_000)
        }
        let updated = manager.authorizationStatus
        guard updated == .authorizedWhenInUse || updated == .authorizedAlways else {
            throw NSError(domain: "Location", code: 1, userInfo: [NSLocalizedDescriptionKey: "Location permission not granted."])
        }
        return try await withCheckedThrowingContinuation { cont in
            self.continuation = cont
            manager.requestLocation()
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        Task { @MainActor in
            if let loc = locations.last {
                continuation?.resume(returning: loc)
                continuation = nil
            }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in
            continuation?.resume(throwing: error)
            continuation = nil
        }
    }
}

enum LocationMapsTools {
    static func makeTools() -> [ToolDefinition] {
        [
            ToolDefinition(
                name: "ios_location_get",
                category: .locationMaps,
                description: "Get the iPhone's current GPS coordinates and reverse-geocoded address.",
                permission: .read,
                inputSchema: ["type": "object", "properties": [String: Any]()],
                handler: { _ in
                    do {
                        let loc = try await MainActor.run { OneShotLocationDelegate() }.fetchLocation()
                        var address = ""
                        if let place = try? await CLGeocoder().reverseGeocodeLocation(loc).first {
                            let parts = [place.name, place.locality, place.administrativeArea, place.country].compactMap { $0 }
                            address = parts.joined(separator: ", ")
                        }
                        let lat = String(format: "%.5f", loc.coordinate.latitude)
                        let lon = String(format: "%.5f", loc.coordinate.longitude)
                        return .ok("lat=\(lat), lon=\(lon) (±\(Int(loc.horizontalAccuracy))m)\(address.isEmpty ? "" : " | \(address)")")
                    } catch {
                        return .error("Location unavailable: \(error.localizedDescription)")
                    }
                }
            ),
            ToolDefinition(
                name: "ios_maps_search",
                category: .locationMaps,
                description: "Search nearby places, restaurants, addresses, or POIs using Apple MapKit.",
                permission: .read,
                inputSchema: [
                    "type": "object",
                    "required": ["query"],
                    "properties": [
                        "query": ["type": "string", "description": "Search query (e.g. 'coffee shop', 'Berlin Hbf')."],
                        "lat": ["type": "number", "description": "Optional center latitude."],
                        "lon": ["type": "number", "description": "Optional center longitude."],
                    ],
                ],
                handler: { args in
                    guard let query = args["query"] as? String, !query.isEmpty else {
                        return .error("query is required.")
                    }
                    let req = MKLocalSearch.Request()
                    req.naturalLanguageQuery = query
                    if let lat = args["lat"] as? Double, let lon = args["lon"] as? Double {
                        req.region = MKCoordinateRegion(
                            center: CLLocationCoordinate2D(latitude: lat, longitude: lon),
                            latitudinalMeters: 5000,
                            longitudinalMeters: 5000
                        )
                    }
                    do {
                        let resp = try await MKLocalSearch(request: req).start()
                        if resp.mapItems.isEmpty {
                            return .ok("No places found for \"\(query)\".")
                        }
                        let lines = resp.mapItems.prefix(10).map { item -> String in
                            let name = item.name ?? "(place)"
                            let addr = item.placemark.title ?? ""
                            let coord = item.placemark.coordinate
                            let tel = item.phoneNumber.map { " | tel: \($0)" } ?? ""
                            return "- \(name) | \(addr) (\(String(format: "%.4f,%.4f", coord.latitude, coord.longitude)))\(tel)"
                        }
                        return .ok(lines.joined(separator: "\n"))
                    } catch {
                        return .error("Map search failed: \(error.localizedDescription)")
                    }
                }
            ),
            ToolDefinition(
                name: "ios_maps_directions",
                category: .locationMaps,
                description: "Open Apple Maps on the iPhone with turn-by-turn directions to a destination.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["destination"],
                    "properties": [
                        "destination": ["type": "string", "description": "Address or place name."],
                        "mode": ["type": "string", "enum": ["driving", "walking", "transit"], "description": "Default driving."],
                    ],
                ],
                handler: { args in
                    guard let dest = args["destination"] as? String, !dest.isEmpty else {
                        return .error("destination is required.")
                    }
                    let mode = (args["mode"] as? String) ?? "driving"
                    let flag = mode == "walking" ? "w" : (mode == "transit" ? "r" : "d")
                    let encoded = dest.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? dest
                    guard let url = URL(string: "maps://?daddr=\(encoded)&dirflg=\(flag)") else {
                        return .error("Could not build Apple Maps URL.")
                    }
                    let opened = await Task { @MainActor in
                        await UIApplication.shared.open(url)
                    }.value
                    return opened
                        ? .ok("Opened Apple Maps directions (\(mode)) to \"\(dest)\".")
                        : .error("Could not open Apple Maps.")
                }
            ),
        ]
    }
}
