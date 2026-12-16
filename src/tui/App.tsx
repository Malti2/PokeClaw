import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useApp, useInput, useStdout } from "ink";
import { theme } from "./theme";
import { onMouseWheel } from "./mouse";
import { Header, StatusBar } from "./components/Chrome";
import {
  AssistantMessage,
  ErrorMessage,
  ProgressBarWidget,
  SystemMessage,
  UserMessage,
} from "./components/Messages";
import { formatToolCall, ToolCard, type ToolEntry } from "./components/ToolCard";
import { InputBox } from "./components/InputBox";
import { filterSlashCommands, SlashMenu, SLASH_COMMANDS } from "./components/SlashMenu";
import { PermissionPrompt, type PendingPermission } from "./components/PermissionPrompt";
import { Spinner } from "./components/Spinner";
import { type LoginCodeInfo, type PermissionDecision } from "../services/tunnel";
import { createAgentStack } from "../agent/bootstrap";
import { loadConfig, permissionModeOf, redactConfig, setConfigValue, type PermissionMode } from "../config";
import { formatDoctorReport, runDoctorChecks } from "../doctor";
import { listWorkspaceFiles } from "../workspace/workspace";
import { syncMachineContext } from "../workspace/machine-sync";
import { getGitSnapshot } from "../services/git-watcher";
import { getSystemHealth, listTopProcesses, sendMacNotification } from "../services/system-monitor";
import { getDaemonStatus } from "../services/daemon";
import { launchMenubar } from "../macos/menubar";
import { previewToolDiff } from "../tools/diff";
import type { ProgressEvent } from "../tools/progress";

type Entry =
  | { kind: "user"; id: string; text: string }
  | { kind: "assistant"; id: string; text: string; stream?: boolean }
  | { kind: "tool"; entry: ToolEntry }
  | { kind: "system"; id: string; text: string }
  | { kind: "error"; id: string; text: string };

interface PendingPermissionState extends PendingPermission {
  resolve: (d: PermissionDecision) => void;
}

let idCounter = 0;
const uid = () => `e${++idCounter}`;

/** Fullscreen device-login screen shown while the tunnel waits for Poke auth. */
function PokeLoginScreen({ info }: { info: LoginCodeInfo }) {
  const { stdout } = useStdout();
  const height = stdout?.rows ? Math.max(stdout.rows - 2, 10) : undefined;
  return (
    <Box flexDirection="column" height={height} justifyContent="center" alignItems="center">
      <Box
        borderStyle="round"
        borderColor={theme.brand}
        paddingX={4}
        paddingY={2}
        width={62}
        flexDirection="column"
        alignItems="center"
      >
        <Text bold>
          <Text>🌴 </Text>
          <Text>Connect your Poke account</Text>
        </Text>
        <Box marginTop={1}>
          <Text dimColor>One-time login so pokeclaw can open the tool tunnel.</Text>
        </Box>
        <Box marginTop={1} flexDirection="column" alignItems="center">
          <Text dimColor>Open this page and enter the code:</Text>
          <Text color={theme.brand}>{info.loginUrl}</Text>
          <Box marginTop={1} borderStyle="round" borderColor={theme.brand} paddingX={4} paddingY={1}>
            <Text bold>{info.userCode}</Text>
          </Box>
          <Box marginTop={1}>
            <Spinner label="Waiting for approval…" />
          </Box>
        </Box>
      </Box>
    </Box>
  );
}

function summarizeArgs(toolName: string, args: Record<string, unknown>): string {
  const s = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
  if (toolName === "bash") return String(args.command ?? "");
  if (toolName === "write" || toolName === "edit") return String(args.path ?? "");
  const json = JSON.stringify(args);
  return json.length > 160 ? json.slice(0, 160) + "…" : json;
}

const HELP_TEXT = [
  "Commands:",
  ...SLASH_COMMANDS.map((c) => `  ${c.name} — ${c.description}`),
  "",
  "Keys: Enter send · Alt+Enter newline · Esc abort/wait · 1/2/3 answer permission prompts · Ctrl+C quit",
].join("\n");

/** Remove the character before the cursor (Backspace semantics). Pure helper, exported for tests. */
export function applyBackspace(input: string, cursor: number): { input: string; cursor: number } {
  if (cursor <= 0) return { input, cursor };
  return {
    input: input.slice(0, cursor - 1) + input.slice(cursor),
    cursor: cursor - 1,
  };
}

export type EnterAction = "noop" | "send-now" | "queue" | "force-send-queued";

/**
 * Decides what pressing Enter does in the sticky chat bar:
 * - Idle + text -> send immediately.
 * - Waiting + text -> 1x Enter queues message to send after Poke replies.
 * - Waiting + empty input + queued message -> 2x Enter aborts wait and sends queued message now.
 */
export function decideEnterAction(opts: {
  waiting: boolean;
  trimmedInput: string;
  queuedCount: number;
}): EnterAction {
  if (!opts.waiting) {
    return opts.trimmedInput.length > 0 ? "send-now" : "noop";
  }
  if (opts.trimmedInput.length > 0) return "queue";
  if (opts.queuedCount > 0) return "force-send-queued";
  return "noop";
}

export function App() {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [termRows, setTermRows] = useState<number>(() => stdout?.rows ?? 30);
  const [scrollOffset, setScrollOffset] = useState(0);
  const [entries, setEntries] = useState<Entry[]>([
    {
      kind: "system",
      id: uid(),
      text: "Ask anything. Poke processes it in the cloud and can run tools on this machine (with your permission).",
    },
  ]);
  const [input, setInput] = useState("");
  const [cursor, setCursor] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [waitSecs, setWaitSecs] = useState(0);
  const [activeTools, setActiveTools] = useState<string[]>([]);
  const [taskActive, setTaskActive] = useState(false);
  const [queuedMessages, setQueuedMessages] = useState<string[]>([]);
  const [liveProgress, setLiveProgress] = useState<ProgressEvent | null>(null);
  const [pendingPermission, setPendingPermission] = useState<PendingPermissionState | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [loginCode, setLoginCode] = useState<LoginCodeInfo | null>(null);
  const [permMode, setPermMode] = useState<PermissionMode>(() => permissionModeOf(loadConfig()));
  const [gitSummary, setGitSummary] = useState<string>(() => getGitSnapshot().summary);
  const [healthSummary, setHealthSummary] = useState<string>(() => getSystemHealth().summary);
  const [hasResourceWarning, setHasResourceWarning] = useState<boolean>(
    () => getSystemHealth().warnings.length > 0,
  );
  const warnedResourcesRef = useRef(false);
  const lastAssistantRef = useRef<string>("");
  const taskStartedAtRef = useRef<number | null>(null);

  const { tunnel, session, skills, workspaceDir } = useMemo(() => createAgentStack(), []);
  const abortRef = useRef<AbortController | null>(null);
  const queueRef = useRef<string[]>([]);
  const forceSendNextRef = useRef<string | null>(null);
  const sendQueryRef = useRef<(prompt: string) => void>(() => {});

  const pushEntry = useCallback((e: Entry) => {
    setEntries((prev) => [...prev, e]);
  }, []);

  const quitCleanly = useCallback(() => {
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, 1500));
    void Promise.race([tunnel.stop().catch(() => {}), timeout]).finally(() => exit());
  }, [tunnel, exit]);

  // Track terminal height on resize so the bottom chat bar stays pinned.
  useEffect(() => {
    if (!stdout) return;
    const onResize = () => setTermRows(stdout.rows || 30);
    stdout.on("resize", onResize);
    return () => {
      stdout.off("resize", onResize);
    };
  }, [stdout]);

  // Smooth trackpad/mouse-wheel scrolling intercepted before Ink sees stdin.
  useEffect(() => {
    return onMouseWheel((delta) => {
      setScrollOffset((o) => {
        const maxOffset = Math.max(0, entries.length - 1);
        return Math.max(0, Math.min(maxOffset, o + delta));
      });
    });
  }, [entries.length]);

  // Wire tunnel events + permission handler once.
  useEffect(() => {
    const HIDDEN_TOOL_CARDS = new Set([
      "update_progress",
      "progress_update",
      "task_complete",
      "reply_to_terminal",
    ]);
    const off = tunnel.onToolEvent((ev) => {
      // Internal progress/reply/completion tools render in dedicated widgets, not noisy ToolCards.
      if (HIDDEN_TOOL_CARDS.has(ev.name)) return;
      if (ev.type === "tool-start") {
        if (taskStartedAtRef.current === null) taskStartedAtRef.current = Date.now();
        setActiveTools((prev) => [...prev, ev.name]);
        const entry: ToolEntry = {
          id: uid(),
          name: ev.name,
          label: formatToolCall(ev.name, ev.args),
          status: "running",
          output: "",
          ms: 0,
        };
        setEntries((prev) => [...prev, { kind: "tool", entry }]);
      } else if (ev.type === "tool-output") {
        const chunk = ev.chunk ?? "";
        if (!chunk) return;
        setEntries((prev) => {
          const idx = prev.findIndex(
            (e) => e.kind === "tool" && e.entry.name === ev.name && e.entry.status === "running",
          );
          if (idx < 0) return prev;
          const next = [...prev];
          const old = (next[idx] as { kind: "tool"; entry: ToolEntry }).entry;
          const combined = (old.output + chunk).slice(-20_000);
          next[idx] = {
            kind: "tool",
            entry: { ...old, output: combined },
          };
          return next;
        });
      } else {
        setActiveTools((prev) => {
          const i = prev.indexOf(ev.name);
          if (i < 0) return prev;
          return [...prev.slice(0, i), ...prev.slice(i + 1)];
        });
        setEntries((prev) => {
          const idx = prev.findIndex(
            (e) => e.kind === "tool" && e.entry.name === ev.name && e.entry.status === "running",
          );
          if (idx < 0) return prev;
          const next = [...prev];
          const old = (next[idx] as { kind: "tool"; entry: ToolEntry }).entry;
          next[idx] = {
            kind: "tool",
            entry: {
              ...old,
              status: ev.isError ? "error" : "done",
              output: ev.output ?? "",
              ms: ev.ms ?? 0,
            },
          };
          return next;
        });
      }
    });

    const offProgress = tunnel.onProgressEvent((ev) => {
      if (taskStartedAtRef.current === null) taskStartedAtRef.current = Date.now();
      setLiveProgress(ev);
      const isDone = ev.status === "done" || (ev.percent !== undefined && ev.percent >= 100);
      setTaskActive(!isDone);
    });

    const offTaskComplete = tunnel.onTaskCompleteEvent((ev) => {
      const elapsedMs = taskStartedAtRef.current ? Date.now() - taskStartedAtRef.current : 0;
      taskStartedAtRef.current = null;
      setTaskActive(false);
      setLiveProgress({
        percent: 100,
        message: ev.summary,
        status: ev.status === "failed" ? "error" : "done",
      });
      setEntries((prev) => [
        ...prev,
        {
          kind: "system",
          id: uid(),
          text:
            ev.status === "failed"
              ? `✗ Task failed: ${ev.summary}`
              : `✓ Task completed: ${ev.summary}`,
        },
      ]);
      // Only send a macOS notification banner for longer tasks (>= 45s).
      if (elapsedMs >= 45_000) {
        sendMacNotification(
          ev.status === "failed" ? "PokeClaw — Task Failed" : "PokeClaw — Task Completed",
          ev.summary.slice(0, 140),
        );
      }
    });

    tunnel.setPermissionHandler(({ tool, args }) => {
      return new Promise<PermissionDecision>((resolve) => {
        setPendingPermission({
          toolName: tool.name,
          summary: formatToolCall(tool.name, args),
          detail: summarizeArgs(tool.name, args),
          diff: previewToolDiff(tool.name, args, process.cwd()),
          resolve,
        });
      });
    });

    tunnel.setLoginCodeHandler(setLoginCode);

    const timer = setInterval(() => {
      setConnected(tunnel.isConnected);
      setReconnecting(tunnel.isReconnecting);
    }, 2000);

    const watcherTimer = setInterval(() => {
      setGitSummary(getGitSnapshot().summary);
      const h = getSystemHealth();
      setHealthSummary(h.summary);
      setHasResourceWarning(h.warnings.length > 0);
      if (h.warnings.length > 0 && !warnedResourcesRef.current) {
        warnedResourcesRef.current = true;
        setEntries((prev) => [
          ...prev,
          { kind: "system", id: uid(), text: `⚠ Resource alert: ${h.warnings.join(" | ")}` },
        ]);
      }
    }, 10_000);

    return () => {
      clearInterval(timer);
      clearInterval(watcherTimer);
      tunnel.setLoginCodeHandler(null);
      off();
      offProgress();
      offTaskComplete();
    };
  }, [tunnel]);

  const isBusy = waiting || activeTools.length > 0 || taskActive;
  const activeTaskLabel =
    activeTools.length > 0
      ? activeTools[activeTools.length - 1]
      : taskActive
        ? (liveProgress?.message || "task running")
        : undefined;

  // Waiting / active-task elapsed-time ticker.
  useEffect(() => {
    if (!isBusy) {
      setWaitSecs(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => setWaitSecs(Math.floor((Date.now() - started) / 1000)), 500);
    return () => clearInterval(timer);
  }, [isBusy]);

  const runSlash = useCallback(
    (cmd: string) => {
      const [name, arg] = cmd.split(/\s+/);
      switch (name) {
        case "/help":
          pushEntry({ kind: "system", id: uid(), text: HELP_TEXT });
          break;
        case "/copy": {
          const textToCopy = lastAssistantRef.current;
          if (!textToCopy) {
            pushEntry({ kind: "system", id: uid(), text: "No Poke reply to copy yet." });
            break;
          }
          try {
            const proc = Bun.spawnSync(["pbcopy"], {
              stdin: new TextEncoder().encode(textToCopy),
              stdout: "pipe",
              stderr: "pipe",
            });
            pushEntry({
              kind: proc.exitCode === 0 ? "system" : "error",
              id: uid(),
              text:
                proc.exitCode === 0
                  ? `Copied last reply (${textToCopy.length} chars) to clipboard via pbcopy.`
                  : "pbcopy failed (macOS clipboard unavailable).",
            });
          } catch (e) {
            pushEntry({
              kind: "error",
              id: uid(),
              text: `pbcopy error: ${e instanceof Error ? e.message : String(e)}`,
            });
          }
          break;
        }
        case "/paste": {
          try {
            const proc = Bun.spawnSync(["pbpaste"], { stdout: "pipe", stderr: "pipe" });
            const pasted = new TextDecoder().decode(proc.stdout);
            if (!pasted) {
              pushEntry({ kind: "system", id: uid(), text: "Clipboard is empty." });
            } else {
              setInput(pasted);
              setCursor(pasted.length);
              pushEntry({
                kind: "system",
                id: uid(),
                text: `Pasted ${pasted.length} chars from clipboard into input (press Enter to send).`,
              });
            }
          } catch (e) {
            pushEntry({
              kind: "error",
              id: uid(),
              text: `pbpaste error: ${e instanceof Error ? e.message : String(e)}`,
            });
          }
          break;
        }
        case "/git": {
          const snap = getGitSnapshot();
          setGitSummary(snap.summary);
          pushEntry({
            kind: "system",
            id: uid(),
            text: snap.isRepo
              ? `Git: ${snap.repoName} (${snap.branch}) · ${snap.staged} staged, ${snap.unstaged} modified, ${snap.untracked} untracked · ↑${snap.ahead} ↓${snap.behind}`
              : "Current directory is not a Git repository.",
          });
          break;
        }
        case "/health": {
          const h = getSystemHealth();
          setHealthSummary(h.summary);
          setHasResourceWarning(h.warnings.length > 0);
          pushEntry({
            kind: "system",
            id: uid(),
            text: [
              `System Health (${h.chipName}, ${h.cpuCount} cores):`,
              `  Load (1m): ${h.loadAvg1m}`,
              `  RAM:       ${h.ramUsedGb} / ${h.ramTotalGb} GB (${h.ramFreeGb} GB free)`,
              `  Swap:      ${h.swapUsedMb} / ${h.swapTotalMb} MB${h.swapWarning ? " ⚠ HIGH" : ""}`,
              `  Disk (/):  ${h.freeDiskGb} / ${h.totalDiskGb} GB free${h.diskWarning ? " ⚠ < 10 GB" : ""}`,
              ...(h.warnings.length ? ["  Warnings:  " + h.warnings.join(" | ")] : ["  Status:    healthy"]),
            ].join("\n"),
          });
          break;
        }
        case "/ps": {
          const { top, alerts } = listTopProcesses({ limit: 8 });
          const lines = top.map(
            (p) =>
              `  PID ${String(p.pid).padEnd(6)} CPU ${p.cpu.toFixed(1).padStart(5)}%  MEM ${p.mem.toFixed(1).padStart(4)}%  ${p.suspectedStuckBuild ? "[STUCK BUILD?] " : ""}${p.command}`,
          );
          pushEntry({
            kind: "system",
            id: uid(),
            text: `Top processes (${alerts.length} high-CPU/build alert${alerts.length === 1 ? "" : "s"}):\n${lines.join("\n")}`,
          });
          break;
        }
        case "/sync": {
          const res = syncMachineContext(workspaceDir, { force: true });
          pushEntry({
            kind: "system",
            id: uid(),
            text: `Synced machine context → ${res.path}`,
          });
          break;
        }
        case "/menubar": {
          const res = launchMenubar(false);
          pushEntry({ kind: res.ok ? "system" : "error", id: uid(), text: res.message });
          break;
        }
        case "/daemon": {
          pushEntry({ kind: "system", id: uid(), text: getDaemonStatus() });
          break;
        }
        case "/mode": {
          const next = arg?.trim().toLowerCase();
          if (next === "ask" || next === "auto" || next === "readonly") {
            tunnel.setPermissionMode(next);
            setPermMode(next);
            try {
              setConfigValue("permissionMode", next);
            } catch {
              // keep in-session mode even if config write fails
            }
            pushEntry({ kind: "system", id: uid(), text: `Permission mode set to "${next}".` });
          } else {
            pushEntry({
              kind: "system",
              id: uid(),
              text: `Current permission mode: ${permMode}. Usage: /mode ask | auto | readonly`,
            });
          }
          break;
        }
        case "/doctor": {
          pushEntry({ kind: "system", id: uid(), text: "Running PokeClaw doctor…" });
          void runDoctorChecks().then((checks) => {
            pushEntry({ kind: "system", id: uid(), text: formatDoctorReport(checks) });
          });
          break;
        }
        case "/memory": {
          const files = listWorkspaceFiles(workspaceDir);
          pushEntry({
            kind: "system",
            id: uid(),
            text:
              `PokeClaw workspace: ${workspaceDir}\n` +
              (files.length
                ? files.map((f) => `  - ${f}`).join("\n")
                : "  (no markdown files yet)"),
          });
          break;
        }
        case "/clear":
          setEntries([]);
          tunnel.clearSessionPermissions();
          break;
        case "/config": {
          const cfg = redactConfig(loadConfig());
          const lines = Object.entries(cfg).map(([k, v]) => `  ${k}: ${v}`);
          pushEntry({
            kind: "system",
            id: uid(),
            text: lines.length ? `Config:\n${lines.join("\n")}` : "Config is empty. Run: pokeclaw config set apiKey <V2-key>",
          });
          break;
        }
        case "/tools": {
          const tools = tunnel.listTools();
          pushEntry({
            kind: "system",
            id: uid(),
            text: `Available tools (${tools.length}):\n${tools.map((t) => `  ${t.name} — ${t.description}`).join("\n")}`,
          });
          break;
        }
        case "/skills": {
          pushEntry({
            kind: "system",
            id: uid(),
            text: skills.length
              ? `Installed skills (${skills.length}):\n${skills.map((s) => `  ${s.name}${s.description ? ` — ${s.description}` : ""}`).join("\n")}`
              : "No skills installed. Drop a skill folder with a SKILL.md into ~/.config/pokeclaw/skills/",
          });
          break;
        }
        case "/tunnel":
          pushEntry({
            kind: "system",
            id: uid(),
            text: tunnel.isConnected ? "Tunnel is connected." : "Tunnel is not connected yet (connects on first query).",
          });
          break;
        case "/exit":
          quitCleanly();
          break;
        default:
          pushEntry({ kind: "error", id: uid(), text: `Unknown command "${name}". Try /help.` });
      }
    },
    [pushEntry, tunnel, exit, skills, workspaceDir, permMode],
  );

  const sendQuery = useCallback(
    (prompt: string) => {
      pushEntry({ kind: "user", id: uid(), text: prompt });
      setScrollOffset(0);
      setLiveProgress(null);
      setWaiting(true);
      const startedAt = Date.now();
      const controller = new AbortController();
      abortRef.current = controller;
      void (async () => {
        try {
          const answer = await session.ask(prompt, { signal: controller.signal });
          lastAssistantRef.current = answer;
          pushEntry({ kind: "assistant", id: uid(), text: answer, stream: true });
          setConnected(tunnel.isConnected);
          setReconnecting(tunnel.isReconnecting);
          setGitSummary(getGitSnapshot().summary);
        } catch (e) {
          // Suppress noisy abort error when user double-Enter force-sent a new message.
          if (!forceSendNextRef.current) {
            pushEntry({
              kind: "error",
              id: uid(),
              text: e instanceof Error ? e.message : String(e),
            });
          }
        } finally {
          abortRef.current = null;
          const forced = forceSendNextRef.current;
          if (forced) {
            forceSendNextRef.current = null;
            setTimeout(() => sendQueryRef.current(forced), 0);
            return;
          }
          if (queueRef.current.length > 0) {
            const [nextMsg, ...rest] = queueRef.current;
            queueRef.current = rest;
            setQueuedMessages(rest);
            setTimeout(() => sendQueryRef.current(nextMsg), 0);
            return;
          }
          setWaiting(false);
        }
      })();
    },
    [pushEntry, session, tunnel],
  );
  sendQueryRef.current = sendQuery;

  const submit = useCallback(
    (text: string) => {
      if (pendingPermission) return;
      const trimmed = text.trim();
      // Slash commands always run immediately without interrupting Poke.
      if (trimmed.startsWith("/")) {
        pushEntry({ kind: "user", id: uid(), text: trimmed });
        setScrollOffset(0);
        runSlash(trimmed);
        setInput("");
        setCursor(0);
        setSlashIndex(0);
        return;
      }

      const action = decideEnterAction({
        waiting,
        trimmedInput: trimmed,
        queuedCount: queueRef.current.length,
      });

      if (action === "send-now") {
        setInput("");
        setCursor(0);
        sendQuery(trimmed);
      } else if (action === "queue") {
        const nextQueue = [...queueRef.current, trimmed];
        queueRef.current = nextQueue;
        setQueuedMessages(nextQueue);
        setInput("");
        setCursor(0);
      } else if (action === "force-send-queued") {
        const [first, ...rest] = queueRef.current;
        queueRef.current = rest;
        setQueuedMessages(rest);
        forceSendNextRef.current = first;
        abortRef.current?.abort();
      }
    },
    [waiting, pendingPermission, pushEntry, runSlash, sendQuery],
  );

  const insertText = useCallback(
    (t: string) => {
      setInput((prev) => {
        const next = prev.slice(0, cursor) + t + prev.slice(cursor);
        return next;
      });
      setCursor((c) => c + t.length);
    },
    [cursor],
  );

  const slashOpen =
    !pendingPermission &&
    input.startsWith("/") &&
    !input.includes("\n") &&
    filterSlashCommands(input).length > 0;
  const slashMatches = slashOpen ? filterSlashCommands(input) : [];

  useInput((ch, key) => {
    // Defense-in-depth: never let raw SGR mouse escape fragments enter the composer.
    if (ch && ch.includes("[<")) {
      return;
    }

    // Permission prompt has top priority.
    if (pendingPermission) {
      if (ch === "1") {
        pendingPermission.resolve("allow");
        setPendingPermission(null);
      } else if (ch === "2" || key.escape) {
        pendingPermission.resolve("deny");
        setPendingPermission(null);
      } else if (ch === "3") {
        pendingPermission.resolve("allow-session");
        setPendingPermission(null);
      }
      return;
    }

    if (key.ctrl && ch === "c") {
      quitCleanly();
      return;
    }

    // Viewport scrolling — keeps the bottom chat bar permanently pinned.
    if (key.pageUp || (key.ctrl && ch === "u")) {
      setScrollOffset((o) => Math.min(Math.max(0, entries.length - 1), o + 3));
      return;
    }
    if (key.pageDown || (key.ctrl && ch === "d")) {
      setScrollOffset((o) => Math.max(0, o - 3));
      return;
    }

    // Esc aborts current wait / clears active task (or jumps back to bottom if scrolled).
    if (key.escape) {
      if (waiting || taskActive) {
        queueRef.current = [];
        setQueuedMessages([]);
        setTaskActive(false);
        abortRef.current?.abort();
      } else if (scrollOffset > 0) {
        setScrollOffset(0);
      } else if (slashOpen) {
        setInput("");
        setCursor(0);
      }
      return;
    }

    // Slash menu navigation.
    if (slashOpen) {
      if (key.downArrow) {
        setSlashIndex((i) => (i + 1) % slashMatches.length);
        return;
      }
      if (key.upArrow) {
        setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length);
        return;
      }
      if (key.tab || key.return) {
        const chosen = slashMatches[slashIndex] ?? slashMatches[0];
        if (chosen) {
          setInput(chosen.name + " ");
          setCursor(chosen.name.length + 1);
          setSlashIndex(0);
        }
        return;
      }
      if (key.escape) {
        setInput("");
        setCursor(0);
        return;
      }
    }

    if (key.return) {
      if (key.meta) {
        insertText("\n");
      } else {
        submit(input);
      }
      return;
    }
    if (key.escape) {
      return;
    }
    // Note: macOS sends DEL (\x7f) for the Backspace key, which Ink reports
    // as key.delete (not key.backspace). Treat it like backspace: delete
    // the character before the cursor, the way every other app behaves.
    if (key.backspace || key.delete) {
      const next = applyBackspace(input, cursor);
      setInput(next.input);
      setCursor(next.cursor);
      return;
    }
    if (key.leftArrow) {
      setCursor((c) => Math.max(0, c - 1));
      return;
    }
    if (key.rightArrow) {
      setCursor((c) => Math.min(input.length, c + 1));
      return;
    }
    if (key.upArrow || key.downArrow) {
      // Move cursor across wrapped lines: approximate with line jumps.
      const lines = input.split("\n");
      let remaining = cursor;
      let lineIdx = 0;
      for (let i = 0; i < lines.length; i++) {
        if (remaining <= lines[i].length) {
          lineIdx = i;
          break;
        }
        remaining -= lines[i].length + 1;
        lineIdx = i + 1;
      }
      const col = remaining;
      const target = key.upArrow ? lineIdx - 1 : lineIdx + 1;
      if (target >= 0 && target < lines.length) {
        const newCol = Math.min(col, lines[target].length);
        let pos = 0;
        for (let i = 0; i < target; i++) pos += lines[i].length + 1;
        setCursor(pos + newCol);
      }
      return;
    }
    if (ch && !key.ctrl && !key.meta) {
      insertText(ch);
      if (input.startsWith("/")) setSlashIndex(0);
    }
  });

  const visibleEntries =
    scrollOffset > 0 ? entries.slice(0, Math.max(1, entries.length - scrollOffset)) : entries;

  // Use termRows - 1 so Ink never triggers a 1-line terminal scroll in alternate-screen mode.
  const viewportHeight = Math.max(12, termRows - 1);

  return (
    <>
      {loginCode ? (
        <PokeLoginScreen info={loginCode} />
      ) : (
        <Box flexDirection="column" height={viewportHeight} paddingX={1}>
          <Box flexShrink={0}>
            <Header cwd={process.cwd()} gitSummary={gitSummary} />
          </Box>
          <Box
            flexDirection="column"
            flexGrow={1}
            justifyContent="flex-end"
            overflow="hidden"
          >
            {visibleEntries.map((e) => {
              let node: React.ReactNode;
              switch (e.kind) {
                case "user":
                  node = <UserMessage text={e.text} />;
                  break;
                case "assistant":
                  node = <AssistantMessage id={e.id} text={e.text} stream={e.stream} />;
                  break;
                case "system":
                  node = <SystemMessage text={e.text} />;
                  break;
                case "error":
                  node = <ErrorMessage text={e.text} />;
                  break;
                case "tool":
                  node = (
                    <ToolCard
                      entry={e.entry}
                      expanded={e.entry.status === "error"}
                    />
                  );
                  break;
              }
              return (
                <Box
                  key={e.kind === "tool" ? e.entry.id : e.id}
                  flexDirection="column"
                  flexShrink={0}
                >
                  {node}
                </Box>
              );
            })}
          </Box>
          <Box flexDirection="column" flexShrink={0}>
            {liveProgress && <ProgressBarWidget event={liveProgress} />}
            {pendingPermission && <PermissionPrompt pending={pendingPermission} />}
            {slashOpen && <SlashMenu commands={slashMatches} selected={slashIndex} />}
            <InputBox
              value={input}
              cursor={cursor}
              waiting={waiting}
              waitingSecs={waitSecs}
              activeTaskLabel={activeTaskLabel}
              queuedMessages={queuedMessages}
              scrollOffset={scrollOffset}
            />
            <StatusBar
              connected={connected}
              reconnecting={reconnecting}
              permissionMode={permMode}
              toolCount={tunnel.listTools().length}
              skillCount={skills.length}
              healthSummary={healthSummary}
              hasResourceWarning={hasResourceWarning}
            />
          </Box>
        </Box>
      )}
    </>
  );
}
