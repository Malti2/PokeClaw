#!/usr/bin/env bun
import { Command } from "commander";
import { render } from "ink";
import React, { useState } from "react";
import { DEFAULT_REPLY_TIMEOUT_MS } from "./agent/session";
import { createAgentStack } from "./agent/bootstrap";
import { PokeClient } from "./poke/client";
import { App } from "./tui/App";
import { createMouseFilteredStdin } from "./tui/mouse";
import { OnboardingScreen } from "./tui/Onboarding";
import { runSetup } from "./setup";
import { checkAndUpdate, maybeAutoUpdateOnStartup } from "./update";
import { formatDoctorReport, runDoctorChecks } from "./doctor";
import { listWorkspaceFiles } from "./workspace/workspace";
import { syncMachineContext } from "./workspace/machine-sync";
import {
  getDaemonStatus,
  installDaemon,
  uninstallDaemon,
  writeDaemonHeartbeat,
} from "./services/daemon";
import { getSystemHealth, listTopProcesses, sendMacNotification } from "./services/system-monitor";
import { launchMenubar } from "./macos/menubar";
import { formatProgressBar, resolvePercent } from "./tools/progress";
import {
  getConfigValue,
  loadConfig,
  permissionModeOf,
  redactConfig,
  setConfigValue,
  workspaceDirOf,
} from "./config";

const program = new Command();

program
  .name("pokeclaw")
  .version("0.2.0")
  .description("OpenClaw-style macOS & terminal agent powered by Poke")
  .option("-p, --print <query>", "Non-interactive: send one query, print the answer, exit");

program
  .command("tunnel")
  .description("Start the Poke tunnel standalone (exposes local tools & macOS computer use to Poke)")
  .argument("[token]", "Login token override (falls back to Poke login / device flow)")
  .action(async (token: string | undefined) => {
    const ts = () => new Date().toISOString().slice(11, 19);
    const { tunnel } = createAgentStack({ logger: (msg) => console.log(`[${ts()}] ${msg}`) });
    const mode = permissionModeOf(loadConfig());
    tunnel.setPermissionHandler(async ({ tool }) => {
      if (mode === "readonly") {
        console.error(`[tunnel] denying ${tool.name} (readonly mode)`);
        return "deny";
      }
      console.error(`[tunnel] auto-allowing ${tool.name} (non-interactive mode)`);
      return "allow";
    });
    try {
      await tunnel.connect(token);
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      await tunnel.stop().catch(() => {});
      process.exit(1);
    }
    console.log(`Tunnel connected (${tunnel.listTools().length} tools). Press Ctrl+C to stop.`);
    await new Promise(() => {});
  });

program
  .command("doctor")
  .description("Check Poke auth, local workspace, skills, and macOS Computer Use permissions")
  .action(async () => {
    const checks = await runDoctorChecks();
    console.log(formatDoctorReport(checks));
    const hasFail = checks.some((c) => c.status === "fail");
    process.exit(hasFail ? 1 : 0);
  });

program
  .command("status")
  .description("Show PokeClaw config, workspace, tools, and skills summary")
  .action(() => {
    const cfg = loadConfig();
    const stack = createAgentStack();
    const files = listWorkspaceFiles(stack.workspaceDir);
    console.log("PokeClaw Status");
    console.log(`  Permission mode: ${permissionModeOf(cfg)}`);
    console.log(`  Tools enabled:   ${stack.tunnel.listTools().length}`);
    console.log(`  Skills loaded:   ${stack.skills.length}${stack.skills.length ? ` (${stack.skills.map((s) => s.name).join(", ")})` : ""}`);
    console.log(`  Workspace:       ${stack.workspaceDir} (${files.join(", ") || "empty"})`);
    console.log(`  Poke API key:    ${new PokeClient(cfg).hasApiKey() ? "configured" : "missing"}`);
  });

program
  .command("setup")
  .description("Check dependencies and install what's missing (per OS)")
  .action(async () => {
    const ok = await runSetup();
    process.exit(ok ? 0 : 1);
  });

program
  .command("update")
  .description("Pull the latest PokeClaw Desktop version from GitHub and refresh dependencies")
  .action(() => {
    const res = checkAndUpdate({ force: true });
    console.log(res.message);
    process.exit(res.ok ? 0 : 1);
  });

program
  .command("sync-machine")
  .description("Auto-sync MACHINE.md with installed runtimes, Homebrew packages, displays & config")
  .action(() => {
    const dir = workspaceDirOf(loadConfig());
    const res = syncMachineContext(dir, { force: true });
    console.log(`Synced machine context → ${res.path}`);
  });

program
  .command("health")
  .description("Inspect M1 CPU load, RAM, swap pressure, free disk (<10 GB warning) & top processes")
  .action(() => {
    const h = getSystemHealth();
    console.log(`Chip:     ${h.chipName} (${h.cpuCount} cores)`);
    console.log(`Load 1m:  ${h.loadAvg1m}`);
    console.log(`RAM:      ${h.ramUsedGb} / ${h.ramTotalGb} GB (${h.ramFreeGb} GB free)`);
    console.log(`Swap:     ${h.swapUsedMb} / ${h.swapTotalMb} MB${h.swapWarning ? " [WARNING]" : ""}`);
    console.log(`Disk (/): ${h.freeDiskGb} / ${h.totalDiskGb} GB free${h.diskWarning ? " [WARNING < 10 GB]" : ""}`);
    if (h.warnings.length > 0) {
      console.log("\nWarnings:");
      for (const w of h.warnings) console.log(`  ⚠ ${w}`);
    }
    const { top, alerts } = listTopProcesses({ limit: 8 });
    if (top.length > 0) {
      console.log(`\nTop Processes (${alerts.length} alert${alerts.length === 1 ? "" : "s"}):`);
      for (const p of top) {
        console.log(
          `  PID ${String(p.pid).padEnd(6)} CPU ${p.cpu.toFixed(1).padStart(5)}%  MEM ${p.mem.toFixed(1).padStart(4)}%  ${p.suspectedStuckBuild ? "[STUCK BUILD?] " : ""}${p.command}`,
        );
      }
    }
  });

program
  .command("menubar")
  .description("Launch the native macOS menu bar status item (tunnel, active agent & M1 load)")
  .option("-f, --foreground", "Run menubar app in the foreground")
  .action((opts: { foreground?: boolean }) => {
    const res = launchMenubar(Boolean(opts.foreground));
    console.log(res.message);
    if (!res.ok) process.exit(1);
  });

const daemonCmd = program
  .command("daemon")
  .description("Manage the background macOS launchd daemon (auto-start & auto-reconnect without Terminal)");

daemonCmd
  .command("install")
  .description("Install and start the macOS LaunchAgent daemon")
  .action(() => {
    const res = installDaemon();
    console.log(res.message);
    process.exit(res.ok ? 0 : 1);
  });

daemonCmd
  .command("uninstall")
  .description("Stop and remove the macOS LaunchAgent daemon")
  .action(() => {
    const res = uninstallDaemon();
    console.log(res.message);
    process.exit(res.ok ? 0 : 1);
  });

daemonCmd
  .command("status")
  .description("Show LaunchAgent daemon & heartbeat status")
  .action(() => {
    console.log(getDaemonStatus());
  });

daemonCmd
  .command("run")
  .description("Run the background Poke tunnel daemon in the foreground (used by launchd)")
  .action(async () => {
    const ts = () => new Date().toISOString().slice(11, 19);
    const { tunnel } = createAgentStack({ logger: (msg) => console.log(`[${ts()}] ${msg}`) });
    const mode = permissionModeOf(loadConfig());
    let activeTool: string | undefined;
    let lastWarnNotifiedAt = 0;

    tunnel.setPermissionHandler(async ({ tool }) => {
      if (mode === "readonly") return "deny";
      return "allow";
    });
    tunnel.onToolEvent((ev) => {
      if (ev.type === "tool-output") return;
      if (ev.type === "tool-start") {
        activeTool = ev.name;
        console.log(`[${ts()}] [tool] ${ev.name} …`);
      } else {
        activeTool = undefined;
        console.log(`[${ts()}] [tool] ${ev.name} ${ev.isError ? "✗" : "✓"} (${((ev.ms ?? 0) / 1000).toFixed(1)}s)`);
      }
    });
    tunnel.onProgressEvent((ev) => {
      const badge = ev.step && ev.total ? `[${ev.step}/${ev.total}] ` : "";
      console.log(`[${ts()}] [progress] ${badge}${ev.message}`);
    });

    const beat = () => {
      const h = getSystemHealth();
      writeDaemonHeartbeat({
        pid: process.pid,
        connected: tunnel.isConnected,
        reconnecting: tunnel.isReconnecting,
        toolCount: tunnel.listTools().length,
        activeTool,
        healthSummary: h.summary,
        warnings: h.warnings,
        updatedAt: new Date().toISOString(),
      });
      if (h.warnings.length > 0 && Date.now() - lastWarnNotifiedAt > 30 * 60 * 1000) {
        lastWarnNotifiedAt = Date.now();
        sendMacNotification("PokeClaw Resource Alert", h.warnings[0]);
      }
    };

    const hbTimer = setInterval(beat, 5000);
    process.on("SIGTERM", () => {
      clearInterval(hbTimer);
      void tunnel.stop().finally(() => process.exit(0));
    });
    process.on("SIGINT", () => {
      clearInterval(hbTimer);
      void tunnel.stop().finally(() => process.exit(0));
    });

    try {
      await tunnel.connect();
      beat();
      console.log(`[${ts()}] PokeClaw daemon connected (${tunnel.listTools().length} tools).`);
    } catch (e) {
      console.error(`[${ts()}] Daemon connect failed: ${e instanceof Error ? e.message : String(e)}`);
      clearInterval(hbTimer);
      await tunnel.stop().catch(() => {});
      process.exit(1);
    }
    await new Promise(() => {});
  });

const configCmd = program.command("config").description("Manage pokeclaw configuration");

configCmd
  .command("set <key> <value>")
  .description("Set a config value (keys: apiKey, baseUrl, permissionMode, tools, skillsDirs, disabledSkills, workspaceDir)")
  .action((key: string, value: string) => {
    try {
      setConfigValue(key, value);
      console.log(`Set ${key}.`);
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    }
  });

configCmd
  .command("get <key>")
  .description("Get a config value")
  .action((key: string) => {
    try {
      const v = getConfigValue(key);
      console.log(v ?? "");
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    }
  });

configCmd
  .command("list")
  .description("List config values (apiKey is redacted)")
  .action(() => {
    const cfg = redactConfig(loadConfig());
    for (const [k, v] of Object.entries(cfg)) {
      console.log(`${k}=${v}`);
    }
  });

/**
 * Single Ink root: the onboarding is a fullscreen screen inside the same
 * render() call, so there is no unmount/remount cycle around the key prompt.
 */
function Root() {
  const [onboarded, setOnboarded] = useState(() => new PokeClient().hasApiKey());
  if (!onboarded) {
    return <OnboardingScreen onComplete={() => setOnboarded(true)} />;
  }
  return <App />;
}

program.action(async () => {
  const opts = program.opts<{ print?: string }>();

  if (opts.print) {
    await runPrint(opts.print);
    return;
  }

  if (!new PokeClient().hasApiKey() && !(process.stdin.isTTY && process.stdout.isTTY)) {
    console.error("No Poke API key found.");
    console.error("");
    console.error("Get a V2 API key at https://poke.com/kitchen/api-keys, then run:");
    console.error("  pokeclaw config set apiKey <your-key>");
    console.error("or export POKE_API_KEY=<your-key>");
    process.exit(1);
  }
  const updated = maybeAutoUpdateOnStartup();
  if (updated) {
    console.error(`${updated.message} Restarting…`);
    const child = Bun.spawnSync([process.execPath, ...process.argv.slice(1)], {
      stdio: ["inherit", "inherit", "inherit"],
      env: { ...process.env, POKECLAW_NO_AUTO_UPDATE: "1" },
    });
    process.exit(child.exitCode ?? 0);
  }

  // Enter alternate screen buffer, clear terminal, and enable SGR mouse-wheel scrolling
  // so the chat bar stays pinned to the bottom even while scrolling up.
  let restoredScreen = false;
  const restoreScreen = () => {
    if (restoredScreen || !process.stdout.isTTY) return;
    restoredScreen = true;
    process.stdout.write("\x1b[?1006l\x1b[?1000l\x1b[?1049l");
  };
  if (process.stdout.isTTY) {
    process.stdout.write("\x1b[?1049h\x1b[2J\x1b[H\x1b[?1000h\x1b[?1006h");
    process.once("exit", restoreScreen);
  }

  const stdin = process.stdin.isTTY ? createMouseFilteredStdin(process.stdin) : process.stdin;
  const instance = render(<Root />, { stdin });
  await instance.waitUntilExit();
  restoreScreen();
  process.exit(0);
});

async function runPrint(query: string): Promise<void> {
  // Tunnel internals go to stderr so stdout carries only the answer.
  const { tunnel, session } = createAgentStack({
    logger: (msg) => console.error(`[tunnel] ${msg}`),
  });
  const mode = permissionModeOf(loadConfig());
  tunnel.setPermissionHandler(async ({ tool }) => {
    if (mode === "readonly") {
      console.error(`[print] denying ${tool.name} (readonly mode)`);
      return "deny";
    }
    console.error(`[print] auto-allowing ${tool.name} (non-interactive --print)`);
    return "allow";
  });
  let progressLineOpen = false;
  const finishProgressLine = () => {
    if (progressLineOpen) {
      process.stderr.write("\n");
      progressLineOpen = false;
    }
  };
  tunnel.onProgressEvent((ev) => {
    const line = formatProgressBar(ev);
    const pct = resolvePercent(ev);
    const isDone = pct === 100 || ev.status === "done";
    if (process.stderr.isTTY) {
      process.stderr.write(`\x1b[2K\r${line}${isDone ? "\n" : ""}`);
      progressLineOpen = !isDone;
    } else {
      console.error(line);
    }
  });
  tunnel.onToolEvent((ev) => {
    if (ev.name === "update_progress" || ev.name === "progress_update") return;
    if (ev.type === "tool-output") return;
    finishProgressLine();
    if (ev.type === "tool-start") {
      console.error(`[tool] ${ev.name} …`);
    } else {
      console.error(`[tool] ${ev.name} ${ev.isError ? "✗" : "✓"} (${((ev.ms ?? 0) / 1000).toFixed(1)}s)`);
    }
  });

  const controller = new AbortController();
  process.on("SIGINT", () => controller.abort());
  try {
    const answer = await session.ask(query, {
      signal: controller.signal,
      timeoutMs: DEFAULT_REPLY_TIMEOUT_MS,
    });
    finishProgressLine();
    console.log(answer);
  } catch (e) {
    console.error(`Error: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  } finally {
    await tunnel.stop();
  }
}

program.parseAsync(process.argv);
