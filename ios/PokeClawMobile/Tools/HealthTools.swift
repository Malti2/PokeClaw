import Foundation
import HealthKit

enum HealthTools {
    private static let store = HKHealthStore()

    private static func quantityType(for metric: String) -> (HKQuantityType, HKUnit, Bool)? {
        switch metric.lowercased() {
        case "steps":
            guard let t = HKQuantityType.quantityType(forIdentifier: .stepCount) else { return nil }
            return (t, .count(), true)
        case "active_energy", "calories":
            guard let t = HKQuantityType.quantityType(forIdentifier: .activeEnergyBurned) else { return nil }
            return (t, .kilocalorie(), true)
        case "dietary_energy", "food_calories":
            guard let t = HKQuantityType.quantityType(forIdentifier: .dietaryEnergyConsumed) else { return nil }
            return (t, .kilocalorie(), true)
        case "protein":
            guard let t = HKQuantityType.quantityType(forIdentifier: .dietaryProtein) else { return nil }
            return (t, .gram(), true)
        case "water":
            guard let t = HKQuantityType.quantityType(forIdentifier: .dietaryWater) else { return nil }
            return (t, .literUnit(with: .milli), true)
        case "heart_rate":
            guard let t = HKQuantityType.quantityType(forIdentifier: .heartRate) else { return nil }
            return (t, HKUnit.count().unitDivided(by: .minute()), false)
        case "weight":
            guard let t = HKQuantityType.quantityType(forIdentifier: .bodyMass) else { return nil }
            return (t, .gramUnit(with: .kilo), false)
        default:
            return nil
        }
    }

    static func makeTools() -> [ToolDefinition] {
        [
            ToolDefinition(
                name: "ios_health_query",
                category: .health,
                description: "Read Apple Health metrics from this iPhone: steps, active_energy, dietary_energy, protein, water, heart_rate, weight.",
                permission: .read,
                inputSchema: [
                    "type": "object",
                    "required": ["metric"],
                    "properties": [
                        "metric": [
                            "type": "string",
                            "enum": ["steps", "active_energy", "dietary_energy", "protein", "water", "heart_rate", "weight"],
                        ],
                        "days": ["type": "number", "description": "Lookback days (default 1 = today)."],
                    ],
                ],
                handler: { args in
                    guard HKHealthStore.isHealthDataAvailable() else {
                        return .error("Apple Health is not available on this device.")
                    }
                    guard let metric = args["metric"] as? String,
                          let (qType, unit, isCumulative) = quantityType(for: metric) else {
                        return .error("Unsupported Health metric.")
                    }
                    do {
                        try await store.requestAuthorization(toShare: [], read: [qType])
                    } catch {
                        return .error("HealthKit authorization failed: \(error.localizedDescription)")
                    }

                    let days = max(1, (args["days"] as? Double) ?? 1)
                    let end = Date()
                    let start = Calendar.current.startOfDay(for: end.addingTimeInterval(-(days - 1) * 86400))
                    let pred = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)

                    if isCumulative {
                        let sum: Double? = await withCheckedContinuation { cont in
                            let q = HKStatisticsQuery(quantityType: qType, quantitySamplePredicate: pred, options: .cumulativeSum) { _, stats, _ in
                                cont.resume(returning: stats?.sumQuantity()?.doubleValue(for: unit))
                            }
                            store.execute(q)
                        }
                        let val = sum ?? 0
                        return .ok("\(metric) (last \(Int(days))d): \(String(format: "%.1f", val)) \(unit.unitString)")
                    } else {
                        let samples: [HKQuantitySample] = await withCheckedContinuation { cont in
                            let sort = NSSortDescriptor(key: HKSampleSortIdentifierEndDate, ascending: false)
                            let q = HKSampleQuery(sampleType: qType, predicate: pred, limit: 15, sortDescriptors: [sort]) { _, items, _ in
                                cont.resume(returning: (items as? [HKQuantitySample]) ?? [])
                            }
                            store.execute(q)
                        }
                        if samples.isEmpty {
                            return .ok("No \(metric) samples in the last \(Int(days)) day(s).")
                        }
                        let fmt = ISO8601DateFormatter()
                        let lines = samples.map { s in
                            "- \(String(format: "%.1f", s.quantity.doubleValue(for: unit))) \(unit.unitString) at \(fmt.string(from: s.endDate))"
                        }
                        return .ok(lines.joined(separator: "\n"))
                    }
                }
            ),
            ToolDefinition(
                name: "ios_health_log",
                category: .health,
                description: "Log a nutrition or body measurement to Apple Health (dietary_energy in kcal, protein in g, water in mL, weight in kg).",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["metric", "value"],
                    "properties": [
                        "metric": [
                            "type": "string",
                            "enum": ["dietary_energy", "protein", "water", "weight"],
                        ],
                        "value": ["type": "number", "description": "Numeric value in kcal / g / mL / kg."],
                    ],
                ],
                handler: { args in
                    guard HKHealthStore.isHealthDataAvailable() else {
                        return .error("Apple Health is not available on this device.")
                    }
                    guard let metric = args["metric"] as? String,
                          let value = args["value"] as? Double,
                          let (qType, unit, _) = quantityType(for: metric) else {
                        return .error("metric and numeric value are required.")
                    }
                    do {
                        try await store.requestAuthorization(toShare: [qType], read: [qType])
                        let now = Date()
                        let sample = HKQuantitySample(
                            type: qType,
                            quantity: HKQuantity(unit: unit, doubleValue: value),
                            start: now,
                            end: now
                        )
                        try await store.save(sample)
                        return .ok("Logged \(value) \(unit.unitString) to Apple Health (\(metric)).")
                    } catch {
                        return .error("Failed to save HealthKit sample: \(error.localizedDescription)")
                    }
                }
            ),
        ]
    }
}
