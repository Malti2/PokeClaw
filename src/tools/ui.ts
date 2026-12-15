import { err, ok, optNumber, optString, needString, schemaFor, type ToolDefinition } from "./types";
import { runMacHelper } from "../macos/bridge";

/**
 * Native macOS Computer Use tools built on Apple's AXUIElement & CGEvent APIs
 * via the compiled `pokeclaw-mac` Swift helper.
 *
 * - 50x faster than AppleScript System Events traversal
 * - Zero external dependencies (no cliclick needed)
 * - Full Unicode typing (umlauts, emojis), hotkeys, right/double/triple click,
 *   drag-and-drop, scroll, and element waiting
 * - Other platforms return a clear, honest error.
 */

export interface UiNode {
  i: number;
  role: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  path: string;
  kids: UiNode[];
  subrole?: string;
  value?: string;
  enabled?: boolean;
  focused?: boolean;
  actions?: string[];
}

export interface FlatNode extends UiNode {
  id: string;
  depth: number;
  clickable: boolean;
}

const CLICKABLE_ROLES = new Set([
  "button",
  "menu item",
  "menu button",
  "menu bar item",
  "link",
  "checkbox",
  "check box",
  "radio button",
  "pop up button",
  "combo box",
  "text field",
  "secure text field",
  "text area",
  "search field",
  "scroll bar",
  "slider",
  "tab",
  "tab group",
  "row",
  "cell",
  "outline row",
  "disclosure triangle",
  "incrementor",
  "toolbar button",
  "segmented control",
]);

export function isClickable(role: string, actions?: string[]): boolean {
  if (CLICKABLE_ROLES.has(role.toLowerCase())) return true;
  if (actions && actions.some((a) => a === "AXPress" || a === "AXConfirm" || a === "AXShowMenu")) {
    return true;
  }
  return false;
}

/** Flatten the nested snapshot tree (BFS) and assign stable ids e1, e2, … */
export function flattenSnapshot(roots: UiNode[]): FlatNode[] {
  const out: FlatNode[] = [];
  let n = 0;
  const queue: Array<{ node: UiNode; depth: number }> = roots.map((node) => ({ node, depth: 0 }));
  while (queue.length > 0) {
    const { node, depth } = queue.shift()!;
    n++;
    out.push({
      ...node,
      id: `e${n}`,
      depth,
      clickable: isClickable(node.role, node.actions),
    });
    for (const k of node.kids) queue.push({ node: k, depth: depth + 1 });
  }
  return out;
}

/** Filter a flattened snapshot by text query and/or interactiveOnly. */
export function filterSnapshot(
  flat: FlatNode[],
  opts: { query?: string; interactiveOnly?: boolean },
): FlatNode[] {
  const q = opts.query?.trim().toLowerCase();
  return flat.filter((el) => {
    if (opts.interactiveOnly && !el.clickable) return false;
    if (q) {
      const hay = `${el.role} ${el.subrole ?? ""} ${el.name} ${el.value ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** Human/LLM-readable tree. Clickable elements are marked so Poke knows what it can press. */
export function formatSnapshot(flat: FlatNode[], maxNodes = 300): string {
  const lines: string[] = [];
  for (const el of flat.slice(0, maxNodes)) {
    const indent = "  ".repeat(Math.min(el.depth, 8));
    const label = el.name ? ` "${el.name}"` : "";
    const val = el.value && el.value !== el.name ? ` val="${el.value}"` : "";
    const geom = el.w > 0 && el.h > 0 ? ` ${el.x},${el.y} ${el.w}x${el.h}` : "";
    const flags: string[] = [];
    if (el.clickable) flags.push("clickable");
    if (el.focused) flags.push("focused");
    if (el.enabled === false) flags.push("disabled");
    const mark = flags.length > 0 ? ` [${flags.join(", ")}]` : "";
    lines.push(`${indent}[${el.id}] ${el.role}${label}${val}${geom}${mark}`);
  }
  if (flat.length > maxNodes) lines.push(`… (${flat.length - maxNodes} more elements)`);
  return lines.join("\n");
}

/** id -> FlatNode, kept from the last snapshot so ui_click/ui_type/ui_drag/screenshot can resolve e12 etc. */
const snapshotNodes = new Map<string, FlatNode>();
let lastSnapshotList: FlatNode[] = [];
let lastSnapshotApp = "";

export function rememberSnapshot(flat: FlatNode[], appName = ""): void {
  snapshotNodes.clear();
  lastSnapshotList = flat;
  lastSnapshotApp = appName;
  for (const el of flat) snapshotNodes.set(el.id, el);
}

export function resolveTarget(target: string): string | null {
  return snapshotNodes.get(target)?.path ?? null;
}

export function resolveNode(target: string): FlatNode | null {
  return snapshotNodes.get(target) ?? null;
}

export function getLastSnapshot(): { app: string; nodes: FlatNode[] } {
  return { app: lastSnapshotApp, nodes: lastSnapshotList };
}

/** Parse either an element id ("e12") -> center coords, or "x,y" coords. */
export function parsePointOrElement(target: string): { x: number; y: number } | null {
  const node = resolveNode(target);
  if (node && node.w > 0 && node.h > 0) {
    return {
      x: Math.round(node.x + node.w / 2),
      y: Math.round(node.y + node.h / 2),
    };
  }
  const m = target.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (m) {
    return { x: Math.round(Number(m[1])), y: Math.round(Number(m[2])) };
  }
  return null;
}

interface NativeSnapshotPayload {
  app: string;
  bundleId: string;
  pid: number;
  roots: UiNode[];
}

/** Take a live native AX snapshot and optionally remember its elements. Shared with screenshot(annotate=true). */
export async function captureLiveSnapshot(opts: {
  app?: string;
  maxDepth?: number;
  maxNodes?: number;
  remember?: boolean;
} = {}): Promise<{ ok: true; app: string; pid: number; flat: FlatNode[] } | { ok: false; error: string }> {
  const args = ["snapshot"];
  if (opts.app) args.push("--app", opts.app);
  if (opts.maxDepth !== undefined) args.push("--depth", String(opts.maxDepth));
  if (opts.maxNodes !== undefined) args.push("--max-nodes", String(opts.maxNodes));

  const res = await runMacHelper<NativeSnapshotPayload>(args, 20_000);
  if (!res.ok) return { ok: false, error: res.error };

  const flat = flattenSnapshot(res.data.roots ?? []);
  if (opts.remember !== false) {
    rememberSnapshot(flat, res.data.app);
  }
  return { ok: true, app: res.data.app, pid: res.data.pid, flat };
}

export const uiSnapshotTool: ToolDefinition = {
  name: "ui_snapshot",
  description:
    "Inspect a macOS app's UI as a fast native accessibility tree: every visible element with an id like [e12], " +
    "role, name, value, focus/enabled state, and bounding box. Clickable elements are marked [clickable]. " +
    "Supports targeting any running app (`app`), filtering to interactive elements (`interactiveOnly`), or searching (`query`). " +
    "Use returned ids with ui_click, ui_type, ui_scroll, or ui_drag. macOS only.",
  inputSchema: schemaFor(
    {
      app: {
        type: "string",
        description: "Optional app name, bundle ID, or PID to inspect. Defaults to the frontmost app.",
      },
      query: {
        type: "string",
        description: "Optional substring filter matching element role, name, or value (case-insensitive).",
      },
      interactiveOnly: {
        type: "string",
        description: 'Set to "true" to return only clickable/interactive elements. Default "false".',
      },
      maxDepth: {
        type: "number",
        description: "Max accessibility tree depth (default 8).",
      },
      maxNodes: {
        type: "number",
        description: "Max elements to show in output (default 250).",
      },
    },
    [],
  ),
  permission: "write",
  handler: async (args) => {
    if (process.platform !== "darwin") {
      return err(`ui_snapshot is currently macOS-only (this machine: ${process.platform}).`);
    }
    const app = optString(args, "app");
    const query = optString(args, "query");
    const interactiveOnly = optString(args, "interactiveOnly") === "true";
    const maxDepth = optNumber(args, "maxDepth") ?? 8;
    const maxNodes = optNumber(args, "maxNodes") ?? 250;

    const snap = await captureLiveSnapshot({ app, maxDepth, maxNodes: Math.max(maxNodes, 350) });
    if (!snap.ok) return err(snap.error);

    const shown = filterSnapshot(snap.flat, { query, interactiveOnly });
    const clickableCount = snap.flat.filter((f) => f.clickable).length;
    const filterNote =
      query || interactiveOnly
        ? ` (showing ${shown.length} matching${query ? ` query="${query}"` : ""}${interactiveOnly ? " interactiveOnly" : ""})`
        : "";
    return ok(
      `UI snapshot for "${snap.app}" (pid ${snap.pid}): ${snap.flat.length} elements (${clickableCount} clickable)${filterNote}.\n` +
        `Use element ids (e.g. e12) with ui_click / ui_type.\n\n` +
        (shown.length > 0 ? formatSnapshot(shown, maxNodes) : "(no matching elements)"),
    );
  },
};

export const uiClickTool: ToolDefinition = {
  name: "ui_click",
  description:
    'Click (or hover) a UI element by its id from ui_snapshot / annotated screenshot (e.g. "e12") or by "x,y" logical screen coordinates. ' +
    "Supports left/right/middle button, single/double/triple click, modifier keys (cmd, shift, opt, ctrl), and hover. Native macOS CGEvent + AXPress — no cliclick required.",
  inputSchema: schemaFor(
    {
      target: {
        type: "string",
        description: 'Element id from ui_snapshot (e.g. "e12") or "x,y" logical screen coordinates.',
      },
      button: {
        type: "string",
        description: 'Mouse button: "left" (default), "right", or "middle".',
      },
      clicks: {
        type: "number",
        description: "Click count: 1 (default), 2 (double-click), or 3 (triple-click).",
      },
      double: {
        type: "string",
        description: 'Backwards-compatible alias: set to "true" for a double click.',
      },
      modifiers: {
        type: "string",
        description: 'Optional comma-separated modifiers held during click, e.g. "cmd", "shift", "cmd,shift".',
      },
      hover: {
        type: "string",
        description: 'Set to "true" to move the cursor to the target without clicking.',
      },
    },
    ["target"],
  ),
  permission: "write",
  handler: async (args) => {
    if (process.platform !== "darwin") {
      return err(`ui_click is currently macOS-only (this machine: ${process.platform}).`);
    }
    const target = needString(args, "target").trim();
    const button = optString(args, "button") ?? "left";
    const doubleFlag = optString(args, "double") === "true";
    const clicks = optNumber(args, "clicks") ?? (doubleFlag ? 2 : 1);
    const modifiers = optString(args, "modifiers");
    const hover = optString(args, "hover") === "true";

    const cmd = ["click", "--button", button, "--clicks", String(clicks)];
    if (modifiers) cmd.push("--modifiers", modifiers);
    if (hover) cmd.push("--hover");

    const axPath = resolveTarget(target);
    if (axPath) {
      cmd.push("--path", axPath);
    } else {
      const m = target.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
      if (!m) {
        return err(
          `Unknown target "${target}". Take a fresh ui_snapshot (or annotated screenshot) and use an element id like "e12", or pass "x,y" coordinates.`,
        );
      }
      cmd.push("--x", m[1], "--y", m[2]);
    }

    const res = await runMacHelper<{ ok: boolean; method?: string; message?: string }>(cmd);
    if (!res.ok) return err(`Click on ${target} failed: ${res.error}`);
    return ok(res.data.message ?? `Clicked ${target}.`);
  },
};

export const uiTypeTool: ToolDefinition = {
  name: "ui_type",
  description:
    "Type text into the focused UI element (or optionally click/focus a target element id first). " +
    "Supports full Unicode (German umlauts äöüß, emojis, multiline text), clearing existing text (`clear`), clipboard paste mode (`paste`), and pressing Return (`submit`). macOS only.",
  inputSchema: schemaFor(
    {
      text: { type: "string", description: "The text to type." },
      target: {
        type: "string",
        description: 'Optional element id from ui_snapshot (e.g. "e5") to focus/click before typing.',
      },
      clear: {
        type: "string",
        description: 'Set to "true" to select-all and clear the field before typing.',
      },
      submit: {
        type: "string",
        description: 'Set to "true" to press Return after typing. Default "false".',
      },
      paste: {
        type: "string",
        description: 'Set to "true" to insert via clipboard paste (preserves prior clipboard). Auto-enabled for multiline/long text.',
      },
    },
    ["text"],
  ),
  permission: "write",
  handler: async (args) => {
    if (process.platform !== "darwin") {
      return err(`ui_type is currently macOS-only (this machine: ${process.platform}).`);
    }
    const text = needString(args, "text");
    const target = optString(args, "target")?.trim();
    const clear = optString(args, "clear") === "true";
    const submit = optString(args, "submit") === "true";
    const paste = optString(args, "paste") === "true";

    const cmd = ["type", "--text", text];
    if (target) {
      const axPath = resolveTarget(target);
      if (!axPath) {
        return err(`Unknown target "${target}". Take a fresh ui_snapshot first.`);
      }
      cmd.push("--path", axPath);
    }
    if (clear) cmd.push("--clear");
    if (submit) cmd.push("--submit");
    if (paste) cmd.push("--paste");

    const res = await runMacHelper<{ ok: boolean; message?: string }>(cmd);
    if (!res.ok) return err(`Typing failed: ${res.error}`);
    return ok(res.data.message ?? `Typed ${text.length} characters.`);
  },
};

export const uiHotkeyTool: ToolDefinition = {
  name: "ui_hotkey",
  description:
    'Press a keyboard shortcut or special key on macOS, e.g. "cmd+space", "cmd+c", "cmd+v", "cmd+tab", "cmd+shift+4", "escape", "return", "tab", "up", "down", "left", "right", "delete", "f1"-"f12". macOS only.',
  inputSchema: schemaFor(
    {
      keys: {
        type: "string",
        description: 'Key or modifier+key combo, e.g. "cmd+c", "cmd+l", "escape", "return".',
      },
    },
    ["keys"],
  ),
  permission: "write",
  handler: async (args) => {
    if (process.platform !== "darwin") {
      return err(`ui_hotkey is currently macOS-only (this machine: ${process.platform}).`);
    }
    const keys = needString(args, "keys").trim();
    const res = await runMacHelper<{ ok: boolean; message?: string }>(["hotkey", "--keys", keys]);
    if (!res.ok) return err(`Hotkey "${keys}" failed: ${res.error}`);
    return ok(res.data.message ?? `Pressed ${keys}.`);
  },
};

export const uiScrollTool: ToolDefinition = {
  name: "ui_scroll",
  description:
    'Scroll vertically or horizontally at a target element id (e.g. "e12"), "x,y" coordinates, or the current cursor position. ' +
    'Pass direction ("up", "down", "left", "right") and optional amount in pixels (default 300). macOS only.',
  inputSchema: schemaFor(
    {
      direction: {
        type: "string",
        description: 'Scroll direction: "down", "up", "left", or "right".',
      },
      amount: {
        type: "number",
        description: "Scroll distance in pixels (default 300).",
      },
      target: {
        type: "string",
        description: 'Optional element id (e.g. "e12") or "x,y" coordinates to move the cursor to before scrolling.',
      },
    },
    ["direction"],
  ),
  permission: "write",
  handler: async (args) => {
    if (process.platform !== "darwin") {
      return err(`ui_scroll is currently macOS-only (this machine: ${process.platform}).`);
    }
    const dir = needString(args, "direction").trim().toLowerCase();
    const amount = Math.abs(optNumber(args, "amount") ?? 300);
    let dx = 0;
    let dy = 0;
    switch (dir) {
      case "down":
        dy = -amount;
        break;
      case "up":
        dy = amount;
        break;
      case "right":
        dx = -amount;
        break;
      case "left":
        dx = amount;
        break;
      default:
        return err(`Invalid direction "${dir}". Use "up", "down", "left", or "right".`);
    }

    const cmd = ["scroll", "--dx", String(dx), "--dy", String(dy)];
    const target = optString(args, "target")?.trim();
    if (target) {
      const pt = parsePointOrElement(target);
      if (!pt) return err(`Unknown scroll target "${target}". Use an element id or "x,y".`);
      cmd.push("--x", String(pt.x), "--y", String(pt.y));
    }

    const res = await runMacHelper<{ ok: boolean; message?: string }>(cmd);
    if (!res.ok) return err(`Scroll failed: ${res.error}`);
    return ok(`Scrolled ${dir} by ${amount}px${target ? ` at ${target}` : ""}.`);
  },
};

export const uiDragTool: ToolDefinition = {
  name: "ui_drag",
  description:
    'Drag from one UI element or "x,y" coordinate to another (for sliders, drag-and-drop, window dragging, text selection). macOS only.',
  inputSchema: schemaFor(
    {
      from: { type: "string", description: 'Start element id (e.g. "e4") or "x,y" coordinates.' },
      to: { type: "string", description: 'End element id (e.g. "e9") or "x,y" coordinates.' },
      durationMs: { type: "number", description: "Drag duration in milliseconds (default 300)." },
    },
    ["from", "to"],
  ),
  permission: "write",
  handler: async (args) => {
    if (process.platform !== "darwin") {
      return err(`ui_drag is currently macOS-only (this machine: ${process.platform}).`);
    }
    const from = needString(args, "from").trim();
    const to = needString(args, "to").trim();
    const p1 = parsePointOrElement(from);
    const p2 = parsePointOrElement(to);
    if (!p1) return err(`Unknown drag start "${from}". Use an element id or "x,y".`);
    if (!p2) return err(`Unknown drag end "${to}". Use an element id or "x,y".`);
    const durationMs = optNumber(args, "durationMs") ?? 300;

    const res = await runMacHelper<{ ok: boolean; message?: string }>([
      "drag",
      "--x1", String(p1.x),
      "--y1", String(p1.y),
      "--x2", String(p2.x),
      "--y2", String(p2.y),
      "--duration-ms", String(durationMs),
    ]);
    if (!res.ok) return err(`Drag failed: ${res.error}`);
    return ok(res.data.message ?? `Dragged from ${from} to ${to}.`);
  },
};

export const uiWaitTool: ToolDefinition = {
  name: "ui_wait",
  description:
    "Wait either for a fixed duration (`ms`) or until a UI element matching `query` appears in the accessibility tree (macOS). " +
    "Avoids busy-polling after launching an app, clicking a link, or submitting a dialog.",
  inputSchema: schemaFor(
    {
      query: {
        type: "string",
        description: "Optional substring to wait for in ui_snapshot (matches element role, name, or value).",
      },
      app: {
        type: "string",
        description: "Optional app name/PID to watch when `query` is set.",
      },
      ms: {
        type: "number",
        description: "Fixed wait duration in milliseconds (max 30000) when `query` is not set.",
      },
      timeoutMs: {
        type: "number",
        description: "Max time to wait for `query` in milliseconds (default 10000, max 30000).",
      },
    },
    [],
  ),
  permission: "write",
  handler: async (args) => {
    const query = optString(args, "query");
    const app = optString(args, "app");

    if (!query) {
      const ms = Math.min(Math.max(optNumber(args, "ms") ?? 1000, 50), 30_000);
      await Bun.sleep(ms);
      return ok(`Waited ${ms}ms.`);
    }

    if (process.platform !== "darwin") {
      return err(`ui_wait with query is currently macOS-only (this machine: ${process.platform}).`);
    }

    const timeoutMs = Math.min(Math.max(optNumber(args, "timeoutMs") ?? 10_000, 500), 30_000);
    const deadline = Date.now() + timeoutMs;
    let attempts = 0;

    while (Date.now() < deadline) {
      attempts++;
      const snap = await captureLiveSnapshot({ app, maxDepth: 8, maxNodes: 300, remember: false });
      if (snap.ok) {
        const matches = filterSnapshot(snap.flat, { query });
        if (matches.length > 0) {
          rememberSnapshot(snap.flat, snap.app);
          return ok(
            `Found ${matches.length} element(s) matching "${query}" in "${snap.app}" after ${attempts} check(s):\n` +
              formatSnapshot(matches, 20),
          );
        }
      }
      await Bun.sleep(500);
    }

    return err(`Timed out after ${timeoutMs}ms waiting for UI element matching "${query}".`);
  },
};
