import { platform } from "node:os";
import { getSystemHealth, listTopProcesses, sendMacNotification } from "../services/system-monitor";
import { runMacHelper } from "../macos/bridge";
import { schemaFor, type ToolDefinition } from "./types";

export const systemHealthTool: ToolDefinition = {
  name: "system_health",
  description:
    "Inspect Mac performance and resources: CPU load, Apple Silicon chip, RAM usage, macOS swap pressure, free disk space (warns under 10 GB), and active resource warnings.",
  permission: "read",
  inputSchema: schemaFor({}, []),
  async handler() {
    const h = getSystemHealth();
    const lines = [
      `Chip: ${h.chipName} (${h.cpuCount} cores)`,
      `CPU Load (1m): ${h.loadAvg1m}`,
      `RAM: ${h.ramUsedGb} / ${h.ramTotalGb} GB (${h.ramFreeGb} GB free)`,
      `Swap: ${h.swapUsedMb} / ${h.swapTotalMb} MB${h.swapWarning ? " [WARNING: HIGH SWAP]" : ""}`,
      `Disk (/): ${h.freeDiskGb} / ${h.totalDiskGb} GB free${h.diskWarning ? " [WARNING: < 10 GB FREE]" : ""}`,
    ];
    if (h.warnings.length > 0) {
      lines.push("", "Warnings:", ...h.warnings.map((w) => `  ⚠ ${w}`));
    } else {
      lines.push("Status: healthy (no resource warnings)");
    }
    return { output: lines.join("\n") };
  },
};

export const processMonitorTool: ToolDefinition = {
  name: "process_monitor",
  description:
    "Monitor running processes to spot high-CPU tasks or stuck builds (xcodebuild, swiftc, tsc, cargo, bun, etc.).",
  permission: "read",
  inputSchema: schemaFor(
    {
      action: {
        type: "string",
        description: "list (top processes) | alerts (high-CPU / stuck builds only)",
      },
      limit: {
        type: "string",
        description: "Max processes to show (default: 15).",
      },
      cpuThreshold: {
        type: "string",
        description: "CPU% threshold for alerts (default: 80).",
      },
    },
    [],
  ),
  async handler(args) {
    const action = String(args.action ?? "list");
    const limit = Math.min(40, Math.max(1, Number(args.limit ?? 15) || 15));
    const cpuThreshold = Number(args.cpuThreshold ?? 80) || 80;
    const { top, alerts } = listTopProcesses({ limit, cpuThreshold });
    const rows = action === "alerts" ? alerts : top;

    if (rows.length === 0) {
      return {
        output:
          action === "alerts"
            ? `No high-CPU (>= ${cpuThreshold}%) or stuck build processes detected.`
            : "No process information available.",
      };
    }

    const formatted = rows.map(
      (p) =>
        `PID ${String(p.pid).padEnd(6)} CPU ${p.cpu.toFixed(1).padStart(5)}%  MEM ${p.mem.toFixed(1).padStart(4)}%  TIME ${p.elapsed.padStart(8)}  ${p.suspectedStuckBuild ? "[STUCK BUILD?] " : ""}${p.args}`,
    );
    const header =
      action === "alerts"
        ? `High-CPU / stuck build alerts (>= ${cpuThreshold}% CPU):`
        : `Top ${rows.length} processes by CPU (${alerts.length} alert${alerts.length === 1 ? "" : "s"}):`;
    return { output: `${header}\n${formatted.join("\n")}` };
  },
};

export const processKillTool: ToolDefinition = {
  name: "process_kill",
  description: "Terminate a hung build or runaway process by PID (sends SIGTERM; requires write approval).",
  permission: "write",
  inputSchema: schemaFor(
    {
      pid: {
        type: "string",
        description: "Process ID (> 1) to terminate.",
      },
    },
    ["pid"],
  ),
  async handler(args) {
    const pid = Number(args.pid);
    if (!Number.isInteger(pid) || pid <= 1) {
      return { output: "Error: valid pid (> 1) is required.", isError: true };
    }
    try {
      process.kill(pid, "SIGTERM");
      return { output: `Sent SIGTERM to PID ${pid}.` };
    } catch (e) {
      return {
        output: `Error terminating PID ${pid}: ${e instanceof Error ? e.message : String(e)}`,
        isError: true,
      };
    }
  },
};

export const notifyTool: ToolDefinition = {
  name: "notify",
  description:
    "Display a native macOS Notification Center banner (great for notifying the user when a long build, script, or background task finishes).",
  permission: "read",
  inputSchema: schemaFor(
    {
      title: {
        type: "string",
        description: "Notification title (default: 'PokeClaw').",
      },
      message: {
        type: "string",
        description: "Notification body text.",
      },
      subtitle: {
        type: "string",
        description: "Optional subtitle.",
      },
    },
    ["message"],
  ),
  async handler(args) {
    const title = String(args.title ?? "PokeClaw");
    const message = String(args.message ?? "").trim();
    const subtitle = typeof args.subtitle === "string" ? args.subtitle : undefined;
    if (!message) return { output: "Error: message is required.", isError: true };
    if (platform() !== "darwin") {
      return { output: "Notifications are only supported on macOS.", isError: true };
    }
    const ok = sendMacNotification(title, message, subtitle);
    return ok
      ? { output: `Sent macOS notification: ${title} — ${message}` }
      : { output: "Failed to display macOS notification.", isError: true };
  },
};

interface DisplayBounds {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  isMain?: boolean;
}

type SlotName =
  | "full"
  | "left"
  | "right"
  | "top"
  | "bottom"
  | "center"
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right";

function computeSlotRect(d: DisplayBounds, slot: SlotName): { x: number; y: number; w: number; h: number } {
  // Leave a clean 28px menu bar inset on the primary display.
  const topInset = d.isMain ? 28 : 0;
  const x = d.x;
  const y = d.y + topInset;
  const w = d.width;
  const h = Math.max(200, d.height - topInset);

  switch (slot) {
    case "left":
      return { x, y, w: Math.round(w / 2), h };
    case "right":
      return { x: x + Math.round(w / 2), y, w: Math.round(w / 2), h };
    case "top":
      return { x, y, w, h: Math.round(h / 2) };
    case "bottom":
      return { x, y: y + Math.round(h / 2), w, h: Math.round(h / 2) };
    case "top-left":
      return { x, y, w: Math.round(w / 2), h: Math.round(h / 2) };
    case "top-right":
      return { x: x + Math.round(w / 2), y, w: Math.round(w / 2), h: Math.round(h / 2) };
    case "bottom-left":
      return { x, y: y + Math.round(h / 2), w: Math.round(w / 2), h: Math.round(h / 2) };
    case "bottom-right":
      return { x: x + Math.round(w / 2), y: y + Math.round(h / 2), w: Math.round(w / 2), h: Math.round(h / 2) };
    case "center":
      return {
        x: x + Math.round(w * 0.1),
        y: y + Math.round(h * 0.08),
        w: Math.round(w * 0.8),
        h: Math.round(h * 0.84),
      };
    case "full":
    default:
      return { x, y, w, h };
  }
}

function pickDisplay(displays: DisplayBounds[], selector: string): DisplayBounds | undefined {
  if (displays.length === 0) return undefined;
  const sel = selector.toLowerCase();
  if (sel === "vertical" || sel === "portrait") {
    return displays.find((d) => d.height > d.width) ?? displays[1] ?? displays[0];
  }
  if (sel === "landscape" || sel === "wqhd" || sel === "wide") {
    return (
      displays
        .filter((d) => d.width >= d.height)
        .sort((a, b) => b.width * b.height - a.width * a.height)[0] ?? displays[0]
    );
  }
  if (sel === "secondary") {
    return displays.find((d) => !d.isMain) ?? displays[1] ?? displays[0];
  }
  if (/^\d+$/.test(sel)) {
    return displays[Number(sel)] ?? displays[0];
  }
  return displays.find((d) => d.isMain) ?? displays[0];
}

/**
 * Multi-monitor macOS Window & Workspace Manager — understands WQHD landscape
 * and vertical portrait monitors automatically and arranges apps cleanly.
 */
export const macWorkspaceArrangeTool: ToolDefinition = {
  name: "mac_workspace_arrange",
  description:
    "Arrange macOS app windows across monitors (automatically detects WQHD/landscape vs vertical/portrait displays). Pass either a single app + display + slot, or a JSON `layout` array of `{ app, display: 'primary'|'landscape'|'vertical'|'secondary', slot: 'full'|'left'|'right'|'top'|'bottom'|'center'|'top-left'|'top-right'|'bottom-left'|'bottom-right' }`.",
  permission: "write",
  inputSchema: schemaFor(
    {
      app: {
        type: "string",
        description: "App name to position (e.g. 'Cursor', 'Safari', 'Terminal', 'Slack').",
      },
      display: {
        type: "string",
        description: "Target monitor: primary | landscape | vertical | secondary | 0 | 1 (default: primary).",
      },
      slot: {
        type: "string",
        description: "Window slot: full | left | right | top | bottom | center | top-left | top-right | bottom-left | bottom-right.",
      },
      layout: {
        type: "string",
        description: 'Optional JSON array to arrange multiple apps at once: [{"app":"Cursor","display":"landscape","slot":"left"},{"app":"Terminal","display":"vertical","slot":"bottom"}]',
      },
    },
    [],
  ),
  async handler(args) {
    if (platform() !== "darwin") {
      return { output: "Error: mac_workspace_arrange is only available on macOS.", isError: true };
    }

    const permRes = await runMacHelper<{ displays?: DisplayBounds[] }>(["permissions"]);
    if (!permRes.ok) {
      return { output: `Error querying displays: ${permRes.error}`, isError: true };
    }
    const rawDisplays = permRes.data.displays ?? [];
    if (rawDisplays.length === 0) {
      return { output: "Error: no displays detected.", isError: true };
    }

    let items: Array<{ app: string; display: string; slot: SlotName }> = [];
    if (typeof args.layout === "string" && args.layout.trim()) {
      try {
        const parsed = JSON.parse(args.layout) as Array<{ app?: string; display?: string; slot?: string }>;
        items = parsed
          .filter((x) => typeof x.app === "string" && x.app.trim().length > 0)
          .map((x) => ({
            app: x.app!.trim(),
            display: x.display ?? "primary",
            slot: (x.slot as SlotName) ?? "full",
          }));
      } catch {
        return { output: "Error: layout must be a valid JSON array.", isError: true };
      }
    } else if (typeof args.app === "string" && args.app.trim()) {
      items = [
        {
          app: args.app.trim(),
          display: String(args.display ?? "primary"),
          slot: (String(args.slot ?? "full") as SlotName),
        },
      ];
    } else {
      const desc = rawDisplays.map(
        (d, i) =>
          `[${i}] ${d.width}x${d.height} @ (${d.x},${d.y}) ${d.height > d.width ? "vertical" : "landscape"}${d.isMain ? " (primary)" : ""}`,
      );
      return {
        output: `Connected displays (${rawDisplays.length}):\n${desc.join("\n")}\n\nPass app + display + slot, or a layout JSON array.`,
      };
    }

    const results: string[] = [];
    for (const item of items) {
      const disp = pickDisplay(rawDisplays, item.display);
      if (!disp) continue;
      const rect = computeSlotRect(disp, item.slot);
      // Activate app first so its main window is ready, then move & resize.
      await runMacHelper(["app-action", "--action", "activate", "--target", item.app]);
      const moveRes = await runMacHelper([
        "window-action",
        "--action",
        "move",
        "--app",
        item.app,
        "--x",
        String(rect.x),
        "--y",
        String(rect.y),
      ]);
      const resizeRes = await runMacHelper([
        "window-action",
        "--action",
        "resize",
        "--app",
        item.app,
        "--w",
        String(rect.w),
        "--h",
        String(rect.h),
      ]);
      if (moveRes.ok && resizeRes.ok) {
        results.push(
          `✓ ${item.app} → ${item.display} (${disp.width}x${disp.height}) [${item.slot}: ${rect.x},${rect.y} ${rect.w}x${rect.h}]`,
        );
      } else {
        results.push(`✗ ${item.app}: ${!moveRes.ok ? moveRes.error : !resizeRes.ok ? resizeRes.error : "failed"}`);
      }
    }

    return { output: results.join("\n") };
  },
};
