import { schemaFor, type ToolDefinition } from "./types";

export interface ProgressEvent {
  step?: number;
  total?: number;
  message: string;
  status: "running" | "done" | "warn" | "error";
}

/**
 * Lets Poke emit live chunked progress updates during long-running scripts or
 * multi-step tasks (e.g. `1/3 Building…`, `2/3 Running tests…`, `3/3 Done`).
 */
export function createProgressTool(onProgress: (ev: ProgressEvent) => void): ToolDefinition {
  return {
    name: "progress_update",
    description:
      "Stream a live progress update into the user's PokeClaw terminal during long or multi-step tasks (e.g. step=1, total=3, message='Building project').",
    permission: "read",
    inputSchema: schemaFor(
      {
        message: {
          type: "string",
          description: "Short status line to display (e.g. 'Running test suite').",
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
      const step = args.step !== undefined ? Number(args.step) : undefined;
      const total = args.total !== undefined ? Number(args.total) : undefined;
      const rawStatus = String(args.status ?? "running");
      const status: ProgressEvent["status"] =
        rawStatus === "done" || rawStatus === "warn" || rawStatus === "error" ? rawStatus : "running";
      onProgress({
        step: Number.isFinite(step) ? step : undefined,
        total: Number.isFinite(total) ? total : undefined,
        message,
        status,
      });
      const prefix =
        Number.isFinite(step) && Number.isFinite(total) ? `[${step}/${total}] ` : "";
      return { output: `Displayed progress: ${prefix}${message}` };
    },
  };
}
