import EventKit
import Foundation

enum EventKitTools {
    private static let store = EKEventStore()
    private static let isoFormatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let fallbackISO = ISO8601DateFormatter()

    static func parseDate(_ raw: String?) -> Date? {
        guard let raw, !raw.isEmpty else { return nil }
        return isoFormatter.date(from: raw) ?? fallbackISO.date(from: raw)
    }

    static func formatDate(_ date: Date?) -> String {
        guard let date else { return "" }
        return fallbackISO.string(from: date)
    }

    private static func requestCalendarAccess() async -> Bool {
        do {
            return try await store.requestFullAccessToEvents()
        } catch {
            return false
        }
    }

    private static func requestRemindersAccess() async -> Bool {
        do {
            return try await store.requestFullAccessToReminders()
        } catch {
            return false
        }
    }

    static func makeTools() -> [ToolDefinition] {
        [
            ToolDefinition(
                name: "ios_calendar_list",
                category: .calendarReminders,
                description: "List iPhone Calendar events in a date range (defaults to next 7 days).",
                permission: .read,
                inputSchema: [
                    "type": "object",
                    "properties": [
                        "startIso": ["type": "string", "description": "ISO-8601 start date (default: now)."],
                        "endIso": ["type": "string", "description": "ISO-8601 end date (default: +7 days)."],
                        "days": ["type": "number", "description": "Alternative to endIso: number of days from start (default 7)."],
                    ],
                ],
                handler: { args in
                    guard await requestCalendarAccess() else {
                        return .error("Calendar access not granted on this iPhone.")
                    }
                    let start = parseDate(args["startIso"] as? String) ?? Date()
                    let days = (args["days"] as? Double) ?? 7
                    let end = parseDate(args["endIso"] as? String) ?? start.addingTimeInterval(days * 86400)
                    let pred = store.predicateForEvents(withStart: start, end: end, calendars: nil)
                    let events = store.events(matching: pred).sorted { $0.startDate < $1.startDate }
                    if events.isEmpty {
                        return .ok("No calendar events between \(formatDate(start)) and \(formatDate(end)).")
                    }
                    let lines = events.prefix(50).map { ev in
                        let loc = ev.location.map { " @ \($0)" } ?? ""
                        let cal = ev.calendar.title
                        return "- [\(ev.eventIdentifier ?? "")] \(ev.title ?? "(untitled)") | \(formatDate(ev.startDate)) -> \(formatDate(ev.endDate))\(loc) (\(cal))"
                    }
                    return .ok(lines.joined(separator: "\n"))
                }
            ),
            ToolDefinition(
                name: "ios_calendar_create",
                category: .calendarReminders,
                description: "Create a new event in the iPhone Calendar.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["title", "startIso"],
                    "properties": [
                        "title": ["type": "string", "description": "Event title."],
                        "startIso": ["type": "string", "description": "ISO-8601 start date/time."],
                        "endIso": ["type": "string", "description": "ISO-8601 end date/time (defaults to +1 hour)."],
                        "location": ["type": "string", "description": "Optional event location."],
                        "notes": ["type": "string", "description": "Optional notes."],
                        "allDay": ["type": "boolean", "description": "All-day event flag."],
                    ],
                ],
                handler: { args in
                    guard await requestCalendarAccess() else {
                        return .error("Calendar access not granted on this iPhone.")
                    }
                    guard let title = args["title"] as? String,
                          let start = parseDate(args["startIso"] as? String) else {
                        return .error("title and valid ISO-8601 startIso are required.")
                    }
                    let end = parseDate(args["endIso"] as? String) ?? start.addingTimeInterval(3600)
                    let event = EKEvent(eventStore: store)
                    event.title = title
                    event.startDate = start
                    event.endDate = end
                    event.isAllDay = (args["allDay"] as? Bool) ?? false
                    event.location = args["location"] as? String
                    event.notes = args["notes"] as? String
                    event.calendar = store.defaultCalendarForNewEvents
                    do {
                        try store.save(event, span: .thisEvent)
                        return .ok("Created event \"\(title)\" (\(formatDate(start))) id=\(event.eventIdentifier ?? "").")
                    } catch {
                        return .error("Failed to save event: \(error.localizedDescription)")
                    }
                }
            ),
            ToolDefinition(
                name: "ios_calendar_delete",
                category: .calendarReminders,
                description: "Delete a Calendar event by its eventId (from ios_calendar_list). For recurring events, pass startIso to delete the exact occurrence.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["eventId"],
                    "properties": [
                        "eventId": ["type": "string", "description": "EKEvent eventIdentifier."],
                        "startIso": ["type": "string", "description": "ISO-8601 start time of the specific occurrence (required for recurring events)."],
                    ],
                ],
                handler: { args in
                    guard await requestCalendarAccess() else {
                        return .error("Calendar access not granted.")
                    }
                    guard let id = args["eventId"] as? String, !id.isEmpty else {
                        return .error("eventId is required.")
                    }

                    let targetEvent: EKEvent?
                    let rawStart = (args["startIso"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    if !rawStart.isEmpty {
                        guard let occurrenceStart = parseDate(rawStart) else {
                            return .error("Invalid ISO-8601 startIso \"\(rawStart)\".")
                        }
                        let pred = store.predicateForEvents(
                            withStart: occurrenceStart.addingTimeInterval(-60),
                            end: occurrenceStart.addingTimeInterval(60),
                            calendars: nil
                        )
                        targetEvent = store.events(matching: pred).first(where: {
                            $0.eventIdentifier == id && abs($0.startDate.timeIntervalSince(occurrenceStart)) < 60
                        })
                    } else if let direct = store.event(withIdentifier: id) {
                        if direct.hasRecurrenceRules {
                            return .error("This is a recurring event; pass startIso (from ios_calendar_list) to delete the exact occurrence.")
                        }
                        targetEvent = direct
                    } else {
                        targetEvent = nil
                    }

                    guard let event = targetEvent else {
                        return .error("Event occurrence not found for eventId.")
                    }
                    do {
                        try store.remove(event, span: .thisEvent)
                        return .ok("Deleted event \"\(event.title ?? id)\" (\(formatDate(event.startDate))).")
                    } catch {
                        return .error("Failed to delete event: \(error.localizedDescription)")
                    }
                }
            ),
            ToolDefinition(
                name: "ios_reminders_list",
                category: .calendarReminders,
                description: "List Apple Reminders on this iPhone (incomplete by default).",
                permission: .read,
                inputSchema: [
                    "type": "object",
                    "properties": [
                        "includeCompleted": ["type": "boolean", "description": "Include completed reminders (default false)."],
                        "listName": ["type": "string", "description": "Optional reminder list name filter."],
                    ],
                ],
                handler: { args in
                    guard await requestRemindersAccess() else {
                        return .error("Reminders access not granted on this iPhone.")
                    }
                    let includeCompleted = (args["includeCompleted"] as? Bool) ?? false
                    let listFilter = (args["listName"] as? String)?.lowercased()
                    let calendars: [EKCalendar]? = listFilter.map { lf in
                        store.calendars(for: .reminder).filter { $0.title.lowercased().contains(lf) }
                    }
                    let pred = includeCompleted
                        ? store.predicateForReminders(in: calendars)
                        : store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: calendars)

                    let reminders: [EKReminder] = await withCheckedContinuation { cont in
                        store.fetchReminders(matching: pred) { items in
                            cont.resume(returning: items ?? [])
                        }
                    }
                    if reminders.isEmpty {
                        return .ok("No reminders found.")
                    }
                    let lines = reminders.prefix(60).map { r in
                        let mark = r.isCompleted ? "[x]" : "[ ]"
                        let due = r.dueDateComponents?.date.map { " due \(formatDate($0))" } ?? ""
                        return "- \(mark) [\(r.calendarItemIdentifier)] \(r.title ?? "(untitled)")\(due) (\(r.calendar.title))"
                    }
                    return .ok(lines.joined(separator: "\n"))
                }
            ),
            ToolDefinition(
                name: "ios_reminders_create",
                category: .calendarReminders,
                description: "Create a new Apple Reminder on this iPhone.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["title"],
                    "properties": [
                        "title": ["type": "string", "description": "Reminder title."],
                        "notes": ["type": "string", "description": "Optional notes."],
                        "dueIso": ["type": "string", "description": "Optional ISO-8601 due date/time."],
                        "listName": ["type": "string", "description": "Optional reminder list name."],
                        "priority": ["type": "integer", "description": "0 (none), 1 (high), 5 (medium), 9 (low)."],
                    ],
                ],
                handler: { args in
                    guard await requestRemindersAccess() else {
                        return .error("Reminders access not granted.")
                    }
                    guard let title = args["title"] as? String, !title.isEmpty else {
                        return .error("title is required.")
                    }
                    let reminder = EKReminder(eventStore: store)
                    reminder.title = title
                    reminder.notes = args["notes"] as? String
                    if let prio = args["priority"] as? Int {
                        reminder.priority = prio
                    }
                    if let due = parseDate(args["dueIso"] as? String) {
                        reminder.dueDateComponents = Calendar.current.dateComponents(
                            [.year, .month, .day, .hour, .minute],
                            from: due
                        )
                        reminder.addAlarm(EKAlarm(absoluteDate: due))
                    }
                    if let listName = (args["listName"] as? String)?.lowercased(),
                       let match = store.calendars(for: .reminder).first(where: { $0.title.lowercased().contains(listName) }) {
                        reminder.calendar = match
                    } else {
                        reminder.calendar = store.defaultCalendarForNewReminders()
                    }
                    do {
                        try store.save(reminder, commit: true)
                        return .ok("Created reminder \"\(title)\" id=\(reminder.calendarItemIdentifier).")
                    } catch {
                        return .error("Failed to create reminder: \(error.localizedDescription)")
                    }
                }
            ),
            ToolDefinition(
                name: "ios_reminders_complete",
                category: .calendarReminders,
                description: "Mark an Apple Reminder completed (or uncompleted) by ID.",
                permission: .write,
                inputSchema: [
                    "type": "object",
                    "required": ["reminderId"],
                    "properties": [
                        "reminderId": ["type": "string", "description": "Reminder calendarItemIdentifier."],
                        "completed": ["type": "boolean", "description": "Default true."],
                    ],
                ],
                handler: { args in
                    guard await requestRemindersAccess() else {
                        return .error("Reminders access not granted.")
                    }
                    guard let id = args["reminderId"] as? String,
                          let item = store.calendarItem(withIdentifier: id) as? EKReminder else {
                        return .error("Reminder not found.")
                    }
                    item.isCompleted = (args["completed"] as? Bool) ?? true
                    do {
                        try store.save(item, commit: true)
                        return .ok("Updated reminder \"\(item.title ?? id)\" completed=\(item.isCompleted).")
                    } catch {
                        return .error("Failed to update reminder: \(error.localizedDescription)")
                    }
                }
            ),
        ]
    }
}
