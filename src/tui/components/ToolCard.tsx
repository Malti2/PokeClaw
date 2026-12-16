import React from "react";
import { Box, Text } from "ink";
import { theme } from "../theme";
import { Spinner } from "./Spinner";

export type ToolStatus = "running" | "done" | "error";

/** Human-friendly one-line summary of a tool call. */
export function formatToolCall(name: string, args: Record<string, unknown>): string {
  const s = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
  switch (name) {
    case "read":
      return `Read ${s(args.path)}${args.offset ? ` @${String(args.offset)}` : ""}`;
    case "write":
      return `Write ${s(args.path)}`;
    case "edit":
      return `Edit ${s(args.path)}`;
    case "batch_edit":
      return "Batch edit (multi-file refactor)";
    case "list":
      return `List ${s(args.path ?? ".")}`;
    case "glob":
      return `Glob ${s(args.pattern)}`;
    case "grep":
      return `Grep ${s(args.pattern)}${args.path ? ` in ${s(args.path)}` : ""}`;
    case "bash":
      return s(args.command);
    case "webfetch":
      return `Fetch ${s(args.url)}`;
    case "screenshot": {
      const scope = args.app
        ? ` (${s(args.app)})`
        : args.region
          ? ` (${s(args.region)})`
          : "";
      const ann = args.annotate === "true" ? " [annotated]" : "";
      return `Screenshot${scope}${ann}`;
    }
    case "ui_snapshot":
      return `UI snapshot${args.app ? ` (${s(args.app)})` : ""}${args.query ? ` "${s(args.query)}"` : ""}`;
    case "ui_click":
      return `Click ${s(args.target)}${args.button && args.button !== "left" ? ` (${s(args.button)})` : ""}${args.hover === "true" ? " [hover]" : ""}`;
    case "ui_type":
      return `Type${args.target ? ` into ${s(args.target)}` : ""}: ${s(args.text).slice(0, 40)}`;
    case "ui_hotkey":
      return `Hotkey ${s(args.keys)}`;
    case "ui_scroll":
      return `Scroll ${s(args.direction)}${args.target ? ` @ ${s(args.target)}` : ""}`;
    case "ui_drag":
      return `Drag ${s(args.from)} → ${s(args.to)}`;
    case "ui_wait":
      return args.query ? `Wait for "${s(args.query)}"` : `Wait ${s(args.ms ?? 1000)}ms`;
    case "mac_apps":
      return `Apps: ${s(args.action ?? "list")}${args.target ? ` ${s(args.target)}` : ""}`;
    case "mac_windows":
      return `Windows: ${s(args.action ?? "list")}${args.app ? ` (${s(args.app)})` : ""}`;
    case "mac_workspace_arrange":
      return `Arrange workspace${args.app ? `: ${s(args.app)}` : ""}`;
    case "clipboard":
      return `Clipboard: ${s(args.action ?? "read")}`;
    case "system_health":
      return "System health (CPU/RAM/Swap/Disk)";
    case "process_monitor":
      return `Process monitor (${s(args.action ?? "list")})`;
    case "process_kill":
      return `Terminate PID ${s(args.pid)}`;
    case "notify":
      return `Notify: ${s(args.title ?? "PokeClaw")}`;
    case "memory_read":
      return `Memory read ${s(args.file ?? "(list)")}`;
    case "memory_write":
      return `Memory write ${s(args.file ?? "MEMORY.md")}`;
    case "memory_search":
      return `Memory search "${s(args.query)}"`;
    case "load_skill":
      return `Load skill ${s(args.name)}`;
    case "todo_write":
      return "Update todos";
    case "todo_read":
      return "Read todos";
    case "reply_to_terminal":
      return "Reply";
    default:
      return `${name}(${Object.entries(args)
        .map(([k, v]) => `${k}=${s(v)}`)
        .join(", ")})`;
  }
}

function toolIcon(name: string): string {
  if (name === "bash") return "⌘";
  if (name === "write" || name === "edit" || name === "batch_edit") return "✎";
  if (name === "read" || name === "list") return "📄";
  if (name === "grep" || name === "glob") return "⌕";
  if (name.startsWith("mac_") || name.startsWith("ui_") || name === "screenshot") return "🖥";
  if (name === "system_health" || name === "process_monitor" || name === "process_kill") return "⚡";
  if (name === "clipboard") return "📋";
  if (name === "notify") return "🔔";
  return "⚙";
}

function lineColor(line: string): string | undefined {
  if (line.startsWith("+") && !line.startsWith("+++")) return theme.success;
  if (line.startsWith("-") && !line.startsWith("---")) return theme.error;
  if (line.startsWith("@@")) return theme.brand;
  if (/^(stderr:|error:|✗|fail\b|fatal:)/i.test(line.trim())) return theme.error;
  if (/^(✓|\(pass\)|ok\b|done\b|success)/i.test(line.trim())) return theme.success;
  if (/^(⚠|warn\b|warning:)/i.test(line.trim())) return theme.warning;
  if (/^exit code:\s*0\b/i.test(line.trim())) return theme.success;
  if (/^exit code:\s*[1-9]/i.test(line.trim())) return theme.error;
  return undefined;
}

export interface ToolEntry {
  id: string;
  name: string;
  label: string;
  status: ToolStatus;
  output: string;
  ms: number;
}

const MAX_BASH_LINES = 16;
const MAX_TOOL_LINES = 8;

/**
 * Collapse multi-line shell commands / heredocs into a single clean terminal line
 * so large `cat <<'EOF'` scripts never overflow Ink's bordered ToolCard.
 */
export function formatBashCommand(raw: string, maxLen = 110): { line: string; extraLines: number } {
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  const lines = normalized.split("\n");
  const first = lines[0].replace(/\s+/g, " ").trim();
  const truncated = first.length > maxLen ? first.slice(0, maxLen - 1) + "…" : first;
  return { line: truncated, extraLines: Math.max(0, lines.length - 1) };
}

function cleanBashOutput(raw: string): { exitLine?: string; bodyLines: string[] } {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  let exitLine: string | undefined;
  const bodyLines: string[] = [];
  for (const l of lines) {
    if (!exitLine && /^exit code:\s*\d+/i.test(l.trim())) {
      exitLine = l.trim();
      continue;
    }
    if (l.trim() === "stdout:") continue;
    bodyLines.push(l);
  }
  while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1].trim() === "") {
    bodyLines.pop();
  }
  return { exitLine, bodyLines };
}

/**
 * Framed terminal block for `bash` code execution with live-streaming stdout/stderr,
 * plus clean formatted output cards for all other tools.
 */
export function ToolCard({ entry, expanded }: { entry: ToolEntry; expanded?: boolean }) {
  const { name, status, label, output, ms } = entry;
  const isBash = name === "bash";
  const borderColor =
    status === "running" ? theme.tool : status === "error" ? theme.error : isBash ? theme.brand : theme.dim;
  const statusColor =
    status === "running" ? theme.tool : status === "done" ? theme.success : theme.error;

  if (isBash) {
    const { line: cmdLine, extraLines } = formatBashCommand(label);
    const { exitLine, bodyLines } = cleanBashOutput(output);
    const hasOutput = bodyLines.length > 0;
    const isLong = bodyLines.length > MAX_BASH_LINES;
    // While running, tail the latest lines so live output auto-scrolls smoothly.
    const shown = isLong
      ? status === "running"
        ? bodyLines.slice(-MAX_BASH_LINES)
        : bodyLines.slice(0, MAX_BASH_LINES)
      : bodyLines;

    return (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={borderColor}
        paddingX={1}
        marginLeft={1}
        marginBottom={1}
      >
        <Box justifyContent="space-between">
          <Box>
            <Text color={theme.brand} bold>
              🌴 Poke · Terminal{" "}
            </Text>
            {status === "running" ? (
              <Spinner label="running…" />
            ) : (
              <Text color={statusColor} bold>
                {status === "done" ? "✓" : "✗"} {exitLine ?? (status === "done" ? "done" : "failed")}
              </Text>
            )}
          </Box>
          {status !== "running" && <Text color={theme.faint}>{(ms / 1000).toFixed(1)}s</Text>}
        </Box>
        <Box>
          <Text color={theme.brand} bold wrap="truncate-end">
            $ {cmdLine}
          </Text>
          {extraLines > 0 && (
            <Text color={theme.faint}> (+{extraLines} {extraLines === 1 ? "line" : "lines"})</Text>
          )}
        </Box>
        {hasOutput ? (
          <Box flexDirection="column" marginTop={1}>
            {isLong && status === "running" && (
              <Text color={theme.faint} wrap="truncate-end">
                … {bodyLines.length - shown.length} earlier lines
              </Text>
            )}
            {shown.map((line, i) => (
              <Text key={i} color={lineColor(line) ?? theme.code} wrap="truncate-end">
                {line || " "}
              </Text>
            ))}
            {isLong && status !== "running" && (
              <Text color={theme.faint} wrap="truncate-end">
                … {bodyLines.length - shown.length} more lines
              </Text>
            )}
          </Box>
        ) : status === "running" ? (
          <Text color={theme.dim}>…</Text>
        ) : null}
      </Box>
    );
  }

  // Rich formatted card for all non-bash tools (edit, batch_edit, write, read, grep, health, macOS, etc.)
  const rawLines = output ? output.replace(/\r\n?/g, "\n").split("\n").filter((l, i, arr) => i < arr.length - 1 || l.trim() !== "") : [];
  const showBody =
    rawLines.length > 0 &&
    name !== "reply_to_terminal" &&
    (expanded || status === "error" || rawLines.length <= 20 || name === "batch_edit" || name === "system_health" || name === "process_monitor" || name === "mac_workspace_arrange");
  const maxLines = expanded || status === "error" ? MAX_BASH_LINES : MAX_TOOL_LINES;
  const shown = rawLines.slice(0, maxLines);
  const truncated = rawLines.length > maxLines;

  return (
    <Box flexDirection="column" marginLeft={1} marginBottom={1}>
      <Box>
        <Text color={theme.dim}>│ </Text>
        {status === "running" ? (
          <Spinner label="" />
        ) : (
          <Text color={statusColor} bold>
            {status === "done" ? "✓" : "✗"}{" "}
          </Text>
        )}
        <Text color={theme.brand}>{toolIcon(name)} </Text>
        <Text color={status === "running" ? theme.tool : theme.assistant} bold={status === "running"}>
          {label}
        </Text>
        {status !== "running" && <Text color={theme.faint}> · {(ms / 1000).toFixed(1)}s</Text>}
      </Box>
      {showBody && (
        <Box marginLeft={3} flexDirection="column">
          {shown.map((line, i) => (
            <Text key={i} color={lineColor(line) ?? theme.dim} wrap="truncate-end">
              {line}
            </Text>
          ))}
          {truncated && <Text color={theme.faint}>… {rawLines.length - shown.length} more lines</Text>}
        </Box>
      )}
    </Box>
  );
}
