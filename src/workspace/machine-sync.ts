import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, hostname, platform } from "node:os";
import { join } from "node:path";
import { CONFIG_DIR, loadConfig, permissionModeOf } from "../config";
import { getSystemHealth } from "../services/system-monitor";

const START_MARKER = "<!-- POKECLAW:AUTO-SYNC:START -->";
const END_MARKER = "<!-- POKECLAW:AUTO-SYNC:END -->";
const SYNC_STAMP_PATH = join(CONFIG_DIR, "last-machine-sync");
const SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;

function runQuick(cmd: string[], timeoutMs = 3000): string {
  try {
    const proc = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
    if (proc.exitCode !== 0) return "";
    return new TextDecoder().decode(proc.stdout).trim();
  } catch {
    return "";
  }
}

function detectRuntimes(): string[] {
  const probes: [string, string[]][] = [
    ["bun", ["bun", "--version"]],
    ["node", ["node", "-v"]],
    ["python3", ["python3", "--version"]],
    ["swift", ["swift", "--version"]],
    ["git", ["git", "--version"]],
    ["brew", ["brew", "--version"]],
    ["docker", ["docker", "--version"]],
    ["xcodebuild", ["xcodebuild", "-version"]],
  ];
  const found: string[] = [];
  for (const [name, cmd] of probes) {
    const out = runQuick(cmd, 2000);
    if (out) {
      const firstLine = out.split("\n")[0].trim();
      found.push(`${name}: ${firstLine}`);
    }
  }
  return found;
}

function detectBrewPackages(): string[] {
  if (platform() !== "darwin") return [];
  const out = runQuick(["brew", "list", "--formula", "-1"], 4000);
  if (!out) return [];
  return out.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 40);
}

function detectDisplays(): string[] {
  if (platform() !== "darwin") return [];
  const out = runQuick(["system_profiler", "SPDisplaysDataType", "-json"], 4000);
  if (!out) return [];
  try {
    const json = JSON.parse(out) as {
      SPDisplaysDataType?: Array<{
        spdisplays_ndrvs?: Array<{
          _name?: string;
          _spdisplays_pixels?: string;
          _spdisplays_resolution?: string;
          spdisplays_main?: string;
        }>;
      }>;
    };
    const displays: string[] = [];
    for (const gpu of json.SPDisplaysDataType ?? []) {
      for (const drv of gpu.spdisplays_ndrvs ?? []) {
        const res = drv._spdisplays_resolution || drv._spdisplays_pixels || "";
        const m = /(\d+)\s*x\s*(\d+)/i.exec(res);
        const orientation = m ? (Number(m[2]) > Number(m[1]) ? "vertical/portrait" : "landscape") : "";
        const main = drv.spdisplays_main === "spdisplays_yes" ? " (primary)" : "";
        displays.push(`${drv._name ?? "Display"}${main}: ${res}${orientation ? ` [${orientation}]` : ""}`);
      }
    }
    return displays;
  } catch {
    return [];
  }
}

export function buildAutoSyncBlock(): string {
  const health = getSystemHealth();
  const cfg = loadConfig();
  const runtimes = detectRuntimes();
  const brewPkgs = detectBrewPackages();
  const displays = detectDisplays();

  const lines: string[] = [
    START_MARKER,
    `## Auto-Synced System Context (updated ${new Date().toISOString().slice(0, 16)}Z)`,
    `- Host: ${hostname()} (${platform()}/${arch()})`,
    `- Hardware: ${health.chipName} · ${health.cpuCount} cores · ${health.ramTotalGb} GB RAM · ${health.freeDiskGb}/${health.totalDiskGb} GB disk free`,
    `- PokeClaw Config: permissionMode=${permissionModeOf(cfg)}, autoUpdate=${cfg.autoUpdate !== false}`,
  ];
  if (displays.length > 0) {
    lines.push(`- Displays: ${displays.join(" | ")}`);
  }
  if (runtimes.length > 0) {
    lines.push(`- Runtimes: ${runtimes.join("; ")}`);
  }
  if (brewPkgs.length > 0) {
    lines.push(`- Homebrew packages (${brewPkgs.length}): ${brewPkgs.join(", ")}`);
  }
  lines.push(END_MARKER);
  return lines.join("\n");
}

function shouldThrottleSync(now = Date.now()): boolean {
  try {
    if (!existsSync(SYNC_STAMP_PATH)) return false;
    const last = Number(readFileSync(SYNC_STAMP_PATH, "utf-8").trim());
    return Number.isFinite(last) && now - last < SYNC_INTERVAL_MS;
  } catch {
    return false;
  }
}

/**
 * Updates the auto-managed block in `MACHINE.md` without touching user-written notes.
 */
export function syncMachineContext(
  workspaceDir: string,
  opts: { force?: boolean } = {},
): { synced: boolean; path: string; block?: string } {
  const machinePath = join(workspaceDir, "MACHINE.md");
  if (!opts.force && shouldThrottleSync() && existsSync(machinePath)) {
    return { synced: false, path: machinePath };
  }

  mkdirSync(workspaceDir, { recursive: true });
  const existing = existsSync(machinePath) ? readFileSync(machinePath, "utf-8") : "# This Mac (PokeClaw Machine Context)\n";
  const block = buildAutoSyncBlock();

  let updated: string;
  const startIdx = existing.indexOf(START_MARKER);
  const endIdx = existing.indexOf(END_MARKER);
  if (startIdx >= 0 && endIdx > startIdx) {
    updated = existing.slice(0, startIdx) + block + existing.slice(endIdx + END_MARKER.length);
  } else {
    updated = existing.trimEnd() + "\n\n" + block + "\n";
  }

  writeFileSync(machinePath, updated, "utf-8");
  try {
    mkdirSync(CONFIG_DIR, { recursive: true });
    writeFileSync(SYNC_STAMP_PATH, String(Date.now()), "utf-8");
  } catch {
    // Non-fatal.
  }

  return { synced: true, path: machinePath, block };
}
