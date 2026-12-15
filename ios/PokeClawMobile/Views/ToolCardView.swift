import SwiftUI

struct ToolCardView: View {
    let record: ToolCallRecord
    @State private var expanded = false

    private var label: String {
        switch record.name {
        case "ios_calendar_list": return "Read Calendar"
        case "ios_calendar_create": return "Create Event"
        case "ios_calendar_delete": return "Delete Event"
        case "ios_reminders_list": return "Read Reminders"
        case "ios_reminders_create": return "Create Reminder"
        case "ios_reminders_complete": return "Complete Reminder"
        case "ios_contacts_search": return "Search Contacts"
        case "ios_contacts_create": return "Save Contact"
        case "ios_health_query": return "Read Apple Health"
        case "ios_health_log": return "Log to Apple Health"
        case "ios_location_get": return "Read GPS Location"
        case "ios_maps_search": return "Search Maps"
        case "ios_maps_directions": return "Open Directions"
        case "ios_device_info": return "Inspect iPhone"
        case "ios_device_brightness": return "Set Brightness"
        case "ios_device_flashlight": return "Toggle Flashlight"
        case "ios_device_haptic": return "Haptic Feedback"
        case "ios_speak": return "Speak Aloud"
        case "ios_clipboard_read": return "Read Clipboard"
        case "ios_clipboard_write": return "Copy to Clipboard"
        case "ios_notification_schedule": return "Schedule Notification"
        case "ios_photos_recent": return "List Photos"
        case "ios_vision_ocr": return "Vision OCR"
        case "ios_home_list": return "List HomeKit"
        case "ios_home_control": return "Control HomeKit"
        case "ios_bluetooth_scan": return "Scan Bluetooth"
        case "ios_browser_open": return "Open Webpage"
        case "ios_browser_snapshot": return "Read Webpage DOM"
        case "ios_browser_eval": return "Run Browser JS"
        case "ios_open_url": return "Open App / URL"
        case "ios_run_shortcut": return "Run Apple Shortcut"
        case "memory_read": return "Read Workspace"
        case "memory_write": return "Write Workspace"
        case "memory_search": return "Search Workspace"
        default: return record.name
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(.easeInOut(duration: 0.15)) { expanded.toggle() }
            } label: {
                HStack(spacing: 8) {
                    if record.isRunning {
                        ProgressView()
                            .controlSize(.small)
                    } else {
                        Image(systemName: record.isError ? "xmark.circle.fill" : "checkmark.circle.fill")
                            .foregroundStyle(record.isError ? .red : .green)
                    }
                    Text(label)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.primary)
                    if !record.argsSummary.isEmpty {
                        Text(record.argsSummary)
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    Spacer()
                    if let ms = record.durationMs {
                        Text("\(ms)ms")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.tertiary)
                    }
                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .font(.caption2)
                        .foregroundStyle(.tertiary)
                }
            }
            .buttonStyle(.plain)

            if expanded, let output = record.output {
                Text(output)
                    .font(.caption2.monospaced())
                    .foregroundStyle(record.isError ? .red : .secondary)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(8)
                    .background(Color(.tertiarySystemBackground))
                    .clipShape(RoundedRectangle(cornerRadius: 8))
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(Color(.secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }
}
