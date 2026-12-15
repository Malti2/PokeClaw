import { err, ok, optNumber, optString, needString, schemaFor, type ToolDefinition } from "./types";
import { runMacHelper, type MacAppInfo, type MacWindowInfo } from "../macos/bridge";

/**
 * macOS-native system & window management tools for Computer Use:
 * - mac_apps: list running apps, launch/activate/hide/quit apps, or open URLs/files
 * - mac_windows: list visible windows with bounds, focus/move/resize/minimize/close windows
 * - clipboard: read or write the macOS clipboard (pbpaste/pbcopy)
 */

export const macAppsTool: ToolDefinition = {
  name: "mac_apps",
  description:
    'Manage macOS applications: list running apps (`action: "list"`), launch/focus an app (`action: "activate"` or `"launch"`), ' +
    'hide (`"hide"`), quit (`"quit"`), or open a URL/file (`"open"`). Prefer this over Spotlight when switching or opening apps. macOS only.',
  inputSchema: schemaFor(
    {
      action: {
        type: "string",
        description: 'One of: "list" (default), "launch", "activate", "hide", "quit", "open".',
      },
      target: {
        type: "string",
        description: 'App name (e.g. "Safari", "Finder", "Google Chrome"), bundle ID, PID, or URL/file path (for "open").',
      },
    },
    [],
  ),
  permission: "write",
  handler: async (args) => {
    if (process.platform !== "darwin") {
      return err(`mac_apps is macOS-only (this machine: ${process.platform}).`);
    }
    const action = (optString(args, "action") ?? "list").toLowerCase();
    if (action === "list") {
      const res = await runMacHelper<MacAppInfo[]>(["apps"]);
      if (!res.ok) return err(res.error);
      if (res.data.length === 0) return ok("No regular GUI apps running.");
      const lines = res.data.map(
        (a) =>
          `${a.active ? "* " : "  "}${a.name} (pid ${a.pid}, ${a.bundleId || "no bundleId"})${a.hidden ? " [hidden]" : ""}`,
      );
      return ok(`Running apps (${res.data.length}, * = frontmost):\n${lines.join("\n")}`);
    }

    const target = needString(args, "target").trim();
    const res = await runMacHelper<{ ok: boolean; message?: string }>([
      "app-action",
      "--action",
      action,
      "--target",
      target,
    ]);
    if (!res.ok) return err(res.error);
    return ok(res.data.message ?? `Done: ${action} ${target}`);
  },
};

export const macWindowsTool: ToolDefinition = {
  name: "mac_windows",
  description:
    'Inspect and control macOS windows: list visible windows with CGWindowID and bounds (`action: "list"`), ' +
    'or `"focus"`, `"move"`, `"resize"`, `"minimize"`, `"close"` an app window. macOS only.',
  inputSchema: schemaFor(
    {
      action: {
        type: "string",
        description: 'One of: "list" (default), "focus", "move", "resize", "minimize", "close".',
      },
      app: {
        type: "string",
        description: "Optional app name or PID to filter/target (defaults to frontmost app for actions).",
      },
      title: {
        type: "string",
        description: "Optional window title substring to pick a specific window of the app.",
      },
      x: { type: "number", description: "Target X coordinate (for move)." },
      y: { type: "number", description: "Target Y coordinate (for move)." },
      w: { type: "number", description: "Target width in points (for resize)." },
      h: { type: "number", description: "Target height in points (for resize)." },
    },
    [],
  ),
  permission: "write",
  handler: async (args) => {
    if (process.platform !== "darwin") {
      return err(`mac_windows is macOS-only (this machine: ${process.platform}).`);
    }
    const action = (optString(args, "action") ?? "list").toLowerCase();
    const app = optString(args, "app");

    if (action === "list") {
      const cmd = ["windows"];
      if (app) cmd.push("--app", app);
      const res = await runMacHelper<MacWindowInfo[]>(cmd);
      if (!res.ok) return err(res.error);
      if (res.data.length === 0) return ok("No visible windows found.");
      const lines = res.data.map(
        (w) => `  #${w.id} ${w.app} (pid ${w.pid}) "${w.title || "(untitled)"}" ${w.x},${w.y} ${w.w}x${w.h}`,
      );
      return ok(`Visible windows (${res.data.length}):\n${lines.join("\n")}`);
    }

    const cmd = ["window-action", "--action", action];
    if (app) cmd.push("--app", app);
    const title = optString(args, "title");
    if (title) cmd.push("--title", title);
    const x = optNumber(args, "x");
    const y = optNumber(args, "y");
    const w = optNumber(args, "w");
    const h = optNumber(args, "h");
    if (x !== undefined) cmd.push("--x", String(x));
    if (y !== undefined) cmd.push("--y", String(y));
    if (w !== undefined) cmd.push("--w", String(w));
    if (h !== undefined) cmd.push("--h", String(h));

    const res = await runMacHelper<{ ok: boolean; message?: string }>(cmd);
    if (!res.ok) return err(res.error);
    return ok(res.data.message ?? `Window action "${action}" completed.`);
  },
};

export const clipboardTool: ToolDefinition = {
  name: "clipboard",
  description:
    'Read or write the macOS system clipboard (`action: "read"` or `"write"`). Useful for copying/pasting long text, URLs, or code between apps.',
  inputSchema: schemaFor(
    {
      action: {
        type: "string",
        description: '"read" (default) or "write".',
      },
      text: {
        type: "string",
        description: 'Text to copy into the clipboard (required when action is "write").',
      },
    },
    [],
  ),
  permission: "write",
  handler: async (args) => {
    if (process.platform !== "darwin") {
      return err(`clipboard is currently macOS-only (this machine: ${process.platform}).`);
    }
    const action = (optString(args, "action") ?? "read").toLowerCase();
    if (action === "read") {
      const proc = Bun.spawn(["pbpaste"], { stdout: "pipe", stderr: "pipe" });
      const text = proc.stdout && typeof proc.stdout !== "number"
        ? await new Response(proc.stdout).text()
        : "";
      const code = await proc.exited;
      if (code !== 0) return err(`pbpaste failed (exit ${code}).`);
      return ok(text.length > 0 ? text : "(clipboard is empty)");
    }
    if (action === "write") {
      const text = needString(args, "text");
      const proc = Bun.spawn(["pbcopy"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
      if (proc.stdin && typeof proc.stdin !== "number") {
        proc.stdin.write(text);
        proc.stdin.end();
      }
      const code = await proc.exited;
      if (code !== 0) return err(`pbcopy failed (exit ${code}).`);
      return ok(`Copied ${text.length} characters to clipboard.`);
    }
    return err(`Invalid clipboard action "${action}". Use "read" or "write".`);
  },
};
