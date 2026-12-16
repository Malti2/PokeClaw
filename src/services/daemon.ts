import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, platform, userInfo } from "node:os";
import { join } from "node:path";
import { CONFIG_DIR } from "../config";
import { resolveRepoRoot } from "../update";

export const DAEMON_LABEL = "ai.pokeclaw.daemon";
export const DAEMON_PLIST_PATH = join(homedir(), "Library", "LaunchAgents", `${DAEMON_LABEL}.plist`);
export const DAEMON_LOG_PATH = join(CONFIG_DIR, "daemon.log");
export const DAEMON_STATUS_PATH = join(CONFIG_DIR, "daemon-status.json");

export interface DaemonHeartbeat {
  pid: number;
  connected: boolean;
  reconnecting: boolean;
  toolCount: number;
  activeTool?: string;
  healthSummary?: string;
  warnings?: string[];
  updatedAt: string;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildLaunchAgentPlist(bunPath: string, entryPath: string): string {
  const pathEnv = `${join(homedir(), ".bun", "bin")}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${DAEMON_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(bunPath)}</string>
    <string>${escapeXml(entryPath)}</string>
    <string>daemon</string>
    <string>run</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${escapeXml(pathEnv)}</string>
    <key>HOME</key>
    <string>${escapeXml(homedir())}</string>
  </dict>
  <key>StandardOutPath</key>
  <string>${escapeXml(DAEMON_LOG_PATH)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(DAEMON_LOG_PATH)}</string>
</dict>
</plist>
`;
}

function runLaunchctl(args: string[]): { ok: boolean; output: string } {
  try {
    const proc = Bun.spawnSync(["launchctl", ...args], { stdout: "pipe", stderr: "pipe", timeout: 8000 });
    const out = (
      new TextDecoder().decode(proc.stdout) +
      "\n" +
      new TextDecoder().decode(proc.stderr)
    ).trim();
    return { ok: proc.exitCode === 0, output: out };
  } catch (e) {
    return { ok: false, output: e instanceof Error ? e.message : String(e) };
  }
}

export function installDaemon(): { ok: boolean; message: string } {
  if (platform() !== "darwin") {
    return { ok: false, message: "launchd daemon is only supported on macOS." };
  }
  const launchAgentsDir = join(homedir(), "Library", "LaunchAgents");
  mkdirSync(launchAgentsDir, { recursive: true });
  mkdirSync(CONFIG_DIR, { recursive: true });

  const bunPath = process.execPath || join(homedir(), ".bun", "bin", "bun");
  const entryPath = join(resolveRepoRoot(), "src", "main.tsx");
  writeFileSync(DAEMON_PLIST_PATH, buildLaunchAgentPlist(bunPath, entryPath), "utf-8");

  const uid = userInfo().uid;
  const domain = `gui/${uid}`;
  // Unload any previous instance first (ignore error if not loaded).
  runLaunchctl(["bootout", domain, DAEMON_PLIST_PATH]);
  const res = runLaunchctl(["bootstrap", domain, DAEMON_PLIST_PATH]);
  if (!res.ok) {
    // Fallback for older macOS launchctl behavior.
    const legacy = runLaunchctl(["load", "-w", DAEMON_PLIST_PATH]);
    if (!legacy.ok) {
      return {
        ok: false,
        message: `Wrote ${DAEMON_PLIST_PATH}, but launchctl failed: ${res.output || legacy.output}`,
      };
    }
  }
  return {
    ok: true,
    message: `Installed and started LaunchAgent ${DAEMON_LABEL}\n  Plist: ${DAEMON_PLIST_PATH}\n  Logs:  ${DAEMON_LOG_PATH}`,
  };
}

export function uninstallDaemon(): { ok: boolean; message: string } {
  if (platform() !== "darwin") {
    return { ok: false, message: "launchd daemon is only supported on macOS." };
  }
  const uid = userInfo().uid;
  runLaunchctl(["bootout", `gui/${uid}`, DAEMON_PLIST_PATH]);
  runLaunchctl(["unload", "-w", DAEMON_PLIST_PATH]);
  if (existsSync(DAEMON_PLIST_PATH)) {
    unlinkSync(DAEMON_PLIST_PATH);
  }
  if (existsSync(DAEMON_STATUS_PATH)) {
    try {
      unlinkSync(DAEMON_STATUS_PATH);
    } catch {
      // ignore
    }
  }
  return { ok: true, message: `Stopped and removed LaunchAgent ${DAEMON_LABEL}.` };
}

export function writeDaemonHeartbeat(hb: DaemonHeartbeat): void {
  try {
    mkdirSync(CONFIG_DIR, { recursive: true });
    writeFileSync(DAEMON_STATUS_PATH, JSON.stringify(hb, null, 2) + "\n", "utf-8");
  } catch {
    // Non-fatal.
  }
}

export function readDaemonHeartbeat(): DaemonHeartbeat | null {
  try {
    if (!existsSync(DAEMON_STATUS_PATH)) return null;
    return JSON.parse(readFileSync(DAEMON_STATUS_PATH, "utf-8")) as DaemonHeartbeat;
  } catch {
    return null;
  }
}

export function getDaemonStatus(): string {
  const installed = existsSync(DAEMON_PLIST_PATH);
  const hb = readDaemonHeartbeat();
  const lines = [
    `LaunchAgent (${DAEMON_LABEL}): ${installed ? "installed" : "not installed"}`,
    `  Plist: ${DAEMON_PLIST_PATH}`,
    `  Logs:  ${DAEMON_LOG_PATH}`,
  ];
  if (hb) {
    const ageSec = Math.max(0, Math.round((Date.now() - Date.parse(hb.updatedAt)) / 1000));
    const alive = ageSec < 30;
    lines.push(
      `  State: ${alive ? (hb.connected ? "connected" : hb.reconnecting ? "reconnecting" : "running") : "stale"} (PID ${hb.pid}, ${hb.toolCount} tools, updated ${ageSec}s ago)`,
    );
    if (hb.activeTool) lines.push(`  Active tool: ${hb.activeTool}`);
    if (hb.healthSummary) lines.push(`  System: ${hb.healthSummary}`);
  } else {
    lines.push("  State: no active heartbeat");
  }
  return lines.join("\n");
}
