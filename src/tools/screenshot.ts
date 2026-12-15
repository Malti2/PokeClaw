import { err, ok, optNumber, optString, schemaFor, type ToolDefinition, type ToolImage } from "./types";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runMacHelper, type MacScreenshotInfo, type MacWindowInfo } from "../macos/bridge";
import { captureLiveSnapshot, type FlatNode } from "./ui";

const MAX_BYTES = 8 * 1024 * 1024; // 8 MB cap on the image we hand to Poke

/**
 * Platform capture commands. Each writes a PNG to the given path.
 * Exported for tests: pass a platform override to check other OSes.
 */
export function captureCommand(
  platform: NodeJS.Platform,
  outPath: string,
): string[] | null {
  if (platform === "darwin") {
    return ["screencapture", "-x", "-t", "png", outPath];
  }
  if (platform === "win32") {
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "Add-Type -AssemblyName System.Drawing;",
      "$b = New-Object System.Drawing.Bitmap(",
      "[System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Width,",
      "[System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Height);",
      "$g = [System.Drawing.Graphics]::FromImage($b);",
      "$g.CopyFromScreen(0, 0, 0, 0, $b.Size);",
      `$b.Save('${outPath.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png);`,
    ].join(" ");
    return ["powershell", "-NoProfile", "-Command", ps];
  }
  if (platform === "linux") {
    return [
      "sh",
      "-c",
      `if command -v grim >/dev/null; then grim "${outPath}"; ` +
        `elif command -v gnome-screenshot >/dev/null; then gnome-screenshot -f "${outPath}"; ` +
        `elif command -v scrot >/dev/null; then scrot "${outPath}"; ` +
        `elif command -v import >/dev/null; then import -window root "${outPath}"; ` +
        `else echo "NO_CAPTURE_TOOL" >&2; exit 3; fi`,
    ];
  }
  return null;
}

/**
 * Capture the screen (or a specific window / region / display) and return it
 * as an image block so Poke can see it. On macOS, uses the native helper for
 * Retina-safe downscaling, window/region capture, and optional Set-of-Mark
 * clickable element overlays (`annotate: "true"`).
 */
export const screenshotTool: ToolDefinition = {
  name: "screenshot",
  description:
    "Capture the screen (or a specific app window, region, or display) as an image so you can see what's on screen. " +
    "On macOS, automatically scales Retina captures to stay crisp and fast, reports logical screen coordinates, and " +
    'supports `annotate: "true"` to draw [e1], [e2], … Set-of-Mark overlays for clickable UI elements that work directly with ui_click.',
  inputSchema: schemaFor(
    {
      note: {
        type: "string",
        description: "Optional note about why the screenshot is taken (shown to the user).",
      },
      app: {
        type: "string",
        description: "macOS: capture only the front window of this app (name or PID).",
      },
      windowId: {
        type: "number",
        description: "macOS: capture a specific CGWindowID (from mac_windows).",
      },
      region: {
        type: "string",
        description: 'macOS: capture a logical screen region "x,y,w,h".',
      },
      display: {
        type: "number",
        description: "macOS: display index (1-based, for multi-monitor setups).",
      },
      annotate: {
        type: "string",
        description: 'macOS: set to "true" to overlay [e1], [e2], … bounding boxes for clickable UI elements (Set-of-Mark).',
      },
      format: {
        type: "string",
        description: 'macOS: image format "jpeg" (smaller/faster, default) or "png".',
      },
      maxWidth: {
        type: "number",
        description: "macOS: max image width in pixels (default 1440).",
      },
    },
    [],
  ),
  permission: "write",
  handler: async (args) => {
    const note = optString(args, "note");
    const platform = process.platform;

    if (platform === "darwin") {
      return captureMacScreenshot(args, note);
    }

    const outPath = join(tmpdir(), `pokeclaw-screenshot-${Date.now()}.png`);
    const cmd = captureCommand(platform, outPath);
    if (!cmd) {
      return err(`Screenshots are not supported on this platform (${platform}).`);
    }

    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
    } catch (e) {
      return err(`Failed to start screen capture: ${e instanceof Error ? e.message : String(e)}`);
    }
    const stderr = await (proc.stderr && typeof proc.stderr !== "number"
      ? new Response(proc.stderr).text().catch(() => "")
      : "");
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      await unlink(outPath).catch(() => {});
      if (stderr.includes("NO_CAPTURE_TOOL")) {
        return err(
          "No screen capture tool found on Linux. Install one of: grim (Wayland), gnome-screenshot, scrot, or imagemagick (X11).",
        );
      }
      return err(`Screen capture failed (exit ${exitCode}): ${stderr.trim() || "no details"}`);
    }

    let buf: Buffer;
    try {
      buf = await readFile(outPath);
    } catch (e) {
      return err(`Capture ran but the PNG is unreadable: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      await unlink(outPath).catch(() => {});
    }
    if (buf.length === 0) return err("Screen capture produced an empty image.");
    if (buf.length > MAX_BYTES) {
      return err(
        `Screenshot is ${(buf.length / 1024 / 1024).toFixed(1)} MB, over the ${MAX_BYTES / 1024 / 1024} MB limit.`,
      );
    }

    const images: ToolImage[] = [{ data: buf.toString("base64"), mimeType: "image/png" }];
    const prefix = note ? `Note: ${note}\n` : "";
    return {
      ...ok(`${prefix}Screenshot captured (${(buf.length / 1024).toFixed(0)} KB PNG). The image is attached to this result.`),
      images,
    };
  },
};

async function captureMacScreenshot(args: Record<string, unknown>, note?: string) {
  const app = optString(args, "app");
  const windowId = optNumber(args, "windowId");
  const region = optString(args, "region");
  const display = optNumber(args, "display");
  const annotate = optString(args, "annotate") === "true";
  const requestedFmt = (optString(args, "format") ?? "jpeg").toLowerCase();
  const fmt: "png" | "jpeg" = requestedFmt === "png" ? "png" : "jpeg";
  const maxWidth = optNumber(args, "maxWidth") ?? 1440;

  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const outPath = join(tmpdir(), `pokeclaw-screenshot-${stamp}.${fmt === "jpeg" ? "jpg" : "png"}`);
  let boxesPath: string | null = null;
  const clickableById = new Map<string, FlatNode>();

  try {
    if (annotate) {
      let snapshotApp = app;
      if (!snapshotApp && windowId !== undefined) {
        const wins = await runMacHelper<MacWindowInfo[]>(["windows"]);
        if (wins.ok) {
          const match = wins.data.find((w) => w.id === windowId);
          if (match) snapshotApp = String(match.pid);
        }
      }
      const snap = await captureLiveSnapshot({ app: snapshotApp, maxDepth: 8, maxNodes: 350 });
      if (snap.ok) {
        // Note: negative x/y are valid on secondary displays positioned left/above the primary display.
        const clickable = snap.flat
          .filter((el) => el.clickable && el.w > 2 && el.h > 2)
          .slice(0, 80);
        for (const el of clickable) clickableById.set(el.id, el);
        const boxes = clickable.map((el) => ({
          id: el.id,
          x: el.x,
          y: el.y,
          w: el.w,
          h: el.h,
        }));
        boxesPath = join(tmpdir(), `pokeclaw-boxes-${stamp}.json`);
        await writeFile(boxesPath, JSON.stringify(boxes), "utf-8");
      }
    }

    const cmd = ["screenshot", "--out", outPath, "--format", fmt, "--max-width", String(maxWidth)];
    if (windowId !== undefined) cmd.push("--window-id", String(windowId));
    else if (app) cmd.push("--app", app);
    else if (region) cmd.push("--region", region);
    else if (display !== undefined) cmd.push("--display", String(display));
    if (boxesPath) cmd.push("--annotate", boxesPath);

    const res = await runMacHelper<MacScreenshotInfo>(cmd, 30_000);
    if (!res.ok) return err(res.error);

    const buf = await readFile(outPath);
    if (buf.length === 0) return err("Screen capture produced an empty image.");
    if (buf.length > MAX_BYTES) {
      return err(
        `Screenshot is ${(buf.length / 1024 / 1024).toFixed(1)} MB, over the ${MAX_BYTES / 1024 / 1024} MB limit. Try format="jpeg" or smaller maxWidth.`,
      );
    }

    const mimeType = fmt === "jpeg" ? "image/jpeg" : "image/png";
    const info = res.data;
    const prefix = note ? `Note: ${note}\n` : "";
    const meta =
      `Screenshot captured (${(buf.length / 1024).toFixed(0)} KB ${fmt.toUpperCase()}, ` +
      `image ${info.width}x${info.height}, logical screen ${info.logicalWidth}x${info.logicalHeight} ` +
      `origin ${info.originX},${info.originY}).`;

    // Only include elements that were actually drawn inside the captured window/region/display
    // so the legend never discloses UI content outside the requested capture bounds.
    const drawnIds = info.annotatedIds ?? [];
    const legendLines = drawnIds
      .map((id) => clickableById.get(id))
      .filter((el): el is FlatNode => Boolean(el))
      .map(
        (el) => `  [${el.id}] ${el.role}${el.name ? ` "${el.name}"` : ""}${el.value && el.value !== el.name ? ` val="${el.value}"` : ""}`,
      );

    const legend =
      legendLines.length > 0
        ? `\nAnnotated clickable elements (${info.annotatedCount} drawn, use ids with ui_click / ui_type):\n${legendLines.join("\n")}`
        : "";
    return {
      ...ok(`${prefix}${meta}${legend}`),
      images: [{ data: buf.toString("base64"), mimeType }],
    };
  } catch (e) {
    return err(`macOS screenshot failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await unlink(outPath).catch(() => {});
    if (boxesPath) await unlink(boxesPath).catch(() => {});
  }
}
