import { schemaFor, type ToolDefinition } from "./types";

export interface ProgressEvent {
  /** Progress percentage from 0 to 100. */
  percent?: number;
  step?: number;
  total?: number;
  message: string;
  status: "running" | "done" | "warn" | "error";
}

export function resolvePercent(ev: ProgressEvent): number | undefined {
  if (typeof ev.percent === "number" && Number.isFinite(ev.percent)) {
    return Math.max(0, Math.min(100, Math.round(ev.percent)));
  }
  if (
    typeof ev.step === "number" &&
    typeof ev.total === "number" &&
    Number.isFinite(ev.step) &&
    Number.isFinite(ev.total) &&
    ev.total > 0
  ) {
    return Math.max(0, Math.min(100, Math.round((ev.step / ev.total) * 100)));
  }
  if (ev.status === "done") return 100;
  return undefined;
}

/**
 * Formats a compact single-line progress bar:
 *   `[████████░░░░░░░░] 50% | running unit tests...`
 *   `[████████████████] 100% | done ✓`
 */
export function formatProgressBar(ev: ProgressEvent, width = 16): string {
  const pct = resolvePercent(ev);
  const label = ev.message.trim() || (pct === 100 ? "done" : "working...");
  if (pct === undefined) {
    const icon =
      ev.status === "done" ? "✓" : ev.status === "warn" ? "⚠" : ev.status === "error" ? "✗" : "▸";
    return `${icon} ${label}`;
  }
  const filled = Math.round((pct / 100) * width);
  const bar = `[${"█".repeat(filled)}${"░".repeat(width - filled)}]`;
  const isDone = pct >= 100 || ev.status === "done";
  const suffix = isDone && !label.endsWith("✓") ? " ✓" : "";
  return `${bar} ${pct}% | ${label}${suffix}`;
}

export interface TaskCompleteEvent {
  summary: string;
  status: "done" | "failed";
}

/**
 * Marks the current multi-step task as finished in PokeClaw's terminal UI
 * so the persistent "Poke is working…" status clears and shows a completion banner.
 */
export function createTaskCompleteTool(
  onTaskComplete: (ev: TaskCompleteEvent) => void,
): ToolDefinition {
  return {
    name: "task_complete",
    description:
      "Mark the current task as finished in the user's PokeClaw terminal UI. Call this at the end of any multi-step or longer task so the terminal stops showing 'Poke is working…' and displays a clean completion banner.",
    permission: "read",
    inputSchema: schemaFor(
      {
        summary: {
          type: "string",
          description: "Short one-line summary of what was completed (e.g. 'Built index.html and opened preview').",
        },
        status: {
          type: "string",
          description: "Optional outcome: done | failed (default: done).",
        },
      },
      ["summary"],
    ),
    async handler(args) {
      const summary = String(args.summary ?? "").trim() || "Task completed";
      const status: TaskCompleteEvent["status"] = args.status === "failed" ? "failed" : "done";
      onTaskComplete({ summary, status });
      return { output: `Marked task ${status}: ${summary}` };
    },
  };
}

/**
 * Primary non-final progress tool: `update_progress(percent, status)`.
 * Updates a single in-place progress bar in the TUI (or `\x1b[2K\r` in CLI)
 * without triggering `reply_to_terminal` or spamming the transcript.
 */
export function createUpdateProgressTool(onProgress: (ev: ProgressEvent) => void): ToolDefinition {
  return {
    name: "update_progress",
    description:
      "Update the live in-place progress bar in the user's terminal during long-running tasks (non-final; does NOT end the turn like reply_to_terminal). Example: percent=50, status='running unit tests...'.",
    permission: "read",
    inputSchema: schemaFor(
      {
        percent: {
          type: "number",
          description: "Task completion percentage from 0 to 100.",
        },
        status: {
          type: "string",
          description: "Short status text shown beside the progress bar (e.g. 'running unit tests...', 'done').",
        },
      },
      ["percent", "status"],
    ),
    async handler(args) {
      const rawPct = typeof args.percent === "number" ? args.percent : Number(args.percent);
      if (!Number.isFinite(rawPct)) {
        return { output: "Error: percent must be a number between 0 and 100.", isError: true };
      }
      const percent = Math.max(0, Math.min(100, Math.round(rawPct)));
      const message = String(args.status ?? "").trim() || (percent >= 100 ? "done" : "working...");
      const ev: ProgressEvent = {
        percent,
        message,
        status: percent >= 100 ? "done" : "running",
      };
      onProgress(ev);
      return { output: `Progress updated: ${formatProgressBar(ev)}` };
    },
  };
}

/**
 * Step-based progress tool (`progress_update`) sharing the same in-place progress channel.
 */
export function createProgressTool(onProgress: (ev: ProgressEvent) => void): ToolDefinition {
  return {
    name: "progress_update",
    description:
      "Update the live in-place progress indicator during multi-step tasks (e.g. step=1, total=3, message='Building project'). Non-final; does NOT end the turn.",
    permission: "read",
    inputSchema: schemaFor(
      {
        message: {
          type: "string",
          description: "Short status line to display (e.g. 'Running test suite').",
        },
        percent: {
          type: "number",
          description: "Optional completion percentage (0-100).",
        },
        step: {
          type: "string",
          description: "Optional current step number (e.g. '1').",
        },
        total: {
          type: "string",
          description: "Optional total step count (e.g. '3').",
        },
        status: {
          type: "string",
          description: "Optional status: running | done | warn | error (default: running).",
        },
      },
      ["message"],
    ),
    async handler(args) {
      const message = String(args.message ?? "").trim();
      if (!message) {
        return { output: "Error: message is required.", isError: true };
      }
      const pctRaw = args.percent !== undefined ? Number(args.percent) : undefined;
      const step = args.step !== undefined ? Number(args.step) : undefined;
      const total = args.total !== undefined ? Number(args.total) : undefined;
      const rawStatus = String(args.status ?? "running");
      const status: ProgressEvent["status"] =
        rawStatus === "done" || rawStatus === "warn" || rawStatus === "error" ? rawStatus : "running";
      const ev: ProgressEvent = {
        percent: Number.isFinite(pctRaw) ? Math.max(0, Math.min(100, Math.round(pctRaw!))) : undefined,
        step: Number.isFinite(step) ? step : undefined,
        total: Number.isFinite(total) ? total : undefined,
        message,
        status,
      };
      onProgress(ev);
      return { output: `Displayed progress: ${formatProgressBar(ev)}` };
    },
  };
}
