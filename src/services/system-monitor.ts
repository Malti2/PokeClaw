import { cpus, freemem, loadavg, platform, totalmem } from "node:os";

export const LOW_DISK_GB_THRESHOLD = 10;
export const HIGH_SWAP_MB_THRESHOLD = 1024;
export const HIGH_CPU_PERCENT_THRESHOLD = 80;

export interface SystemHealth {
  platform: string;
  chipName: string;
  cpuCount: number;
  loadAvg1m: number;
  ramTotalGb: number;
  ramUsedGb: number;
  ramFreeGb: number;
  swapUsedMb: number;
  swapTotalMb: number;
  freeDiskGb: number;
  totalDiskGb: number;
  diskWarning: boolean;
  swapWarning: boolean;
  warnings: string[];
  summary: string;
}

export interface ProcessInfo {
  pid: number;
  cpu: number;
  mem: number;
  elapsed: string;
  command: string;
  args: string;
  suspectedStuckBuild: boolean;
}

function runCmd(cmd: string[], timeoutMs = 3000): string {
  try {
    const proc = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
    if (proc.exitCode !== 0) return "";
    return new TextDecoder().decode(proc.stdout).trim();
  } catch {
    return "";
  }
}

function parseDisk(): { freeGb: number; totalGb: number } {
  const out = runCmd(["df", "-k", "/"]);
  const lines = out.split("\n");
  if (lines.length < 2) return { freeGb: 0, totalGb: 0 };
  const cols = lines[lines.length - 1].trim().split(/\s+/);
  const totalKb = Number(cols[1]);
  const availKb = Number(cols[3]);
  if (!Number.isFinite(totalKb) || !Number.isFinite(availKb)) return { freeGb: 0, totalGb: 0 };
  return {
    totalGb: Number((totalKb / (1024 * 1024)).toFixed(1)),
    freeGb: Number((availKb / (1024 * 1024)).toFixed(1)),
  };
}

function parseMacSwap(): { usedMb: number; totalMb: number } {
  if (platform() !== "darwin") return { usedMb: 0, totalMb: 0 };
  const out = runCmd(["sysctl", "-n", "vm.swapusage"]);
  // Example: total = 2048.00M  used = 512.50M  free = 1535.50M  (encrypted)
  const parseUnit = (val: string, unit: string): number => {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return unit.toUpperCase() === "G" ? n * 1024 : n;
  };
  const totalM = /total\s*=\s*([\d.]+)([MG])/i.exec(out);
  const usedM = /used\s*=\s*([\d.]+)([MG])/i.exec(out);
  return {
    totalMb: totalM ? Math.round(parseUnit(totalM[1], totalM[2])) : 0,
    usedMb: usedM ? Math.round(parseUnit(usedM[1], usedM[2])) : 0,
  };
}

export function getSystemHealth(): SystemHealth {
  const cpuList = cpus();
  const chipName =
    (platform() === "darwin" ? runCmd(["sysctl", "-n", "machdep.cpu.brand_string"]) : "") ||
    cpuList[0]?.model ||
    "Unknown CPU";
  const cpuCount = cpuList.length || 1;
  const loadAvg1m = Number((loadavg()[0] ?? 0).toFixed(2));

  const ramTotalGb = Number((totalmem() / 1024 ** 3).toFixed(1));
  const ramFreeGb = Number((freemem() / 1024 ** 3).toFixed(1));
  const ramUsedGb = Number(Math.max(0, ramTotalGb - ramFreeGb).toFixed(1));

  const swap = parseMacSwap();
  const disk = parseDisk();

  const diskWarning = disk.totalGb > 0 && disk.freeGb < LOW_DISK_GB_THRESHOLD;
  const swapWarning = swap.usedMb >= HIGH_SWAP_MB_THRESHOLD;

  const warnings: string[] = [];
  if (diskWarning) {
    warnings.push(`Low disk space: ${disk.freeGb} GB free (< ${LOW_DISK_GB_THRESHOLD} GB threshold)`);
  }
  if (swapWarning) {
    warnings.push(`Swap pressure: ${swap.usedMb} MB swap used (RAM ${ramUsedGb}/${ramTotalGb} GB)`);
  }
  if (loadAvg1m > cpuCount * 1.5) {
    warnings.push(`High CPU load: ${loadAvg1m} across ${cpuCount} cores`);
  }

  const parts = [`Load ${loadAvg1m}`, `RAM ${ramUsedGb}/${ramTotalGb}G`];
  if (swap.usedMb > 0) parts.push(`Swap ${swap.usedMb}M`);
  if (disk.totalGb > 0) parts.push(`Disk ${disk.freeGb}G free`);

  return {
    platform: platform(),
    chipName,
    cpuCount,
    loadAvg1m,
    ramTotalGb,
    ramUsedGb,
    ramFreeGb,
    swapUsedMb: swap.usedMb,
    swapTotalMb: swap.totalMb,
    freeDiskGb: disk.freeGb,
    totalDiskGb: disk.totalGb,
    diskWarning,
    swapWarning,
    warnings,
    summary: parts.join(" · "),
  };
}

const BUILD_COMMAND_RE =
  /\b(xcodebuild|swiftc|swift-frontend|clang|rustc|cargo|tsc|vite|webpack|next|bun|node|gradle|maven|docker|make|ninja)\b/i;

export function listTopProcesses(opts: { limit?: number; cpuThreshold?: number } = {}): {
  top: ProcessInfo[];
  alerts: ProcessInfo[];
} {
  const limit = opts.limit ?? 15;
  const cpuThreshold = opts.cpuThreshold ?? HIGH_CPU_PERCENT_THRESHOLD;
  const out = runCmd(["ps", "-Ao", "pid=,pcpu=,pmem=,etime=,comm=,args=", "-r"], 4000);
  if (!out) return { top: [], alerts: [] };

  const all: ProcessInfo[] = [];
  for (const raw of out.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(\d+)\s+([\d.]+)\s+([\d.]+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const cpu = Number(m[2]);
    const mem = Number(m[3]);
    const elapsed = m[4];
    const command = m[5];
    const args = (m[6] || command).slice(0, 160);
    const isBuild = BUILD_COMMAND_RE.test(command) || BUILD_COMMAND_RE.test(args);
    const suspectedStuckBuild = isBuild && cpu >= cpuThreshold;
    all.push({ pid, cpu, mem, elapsed, command, args, suspectedStuckBuild });
  }

  const top = all.slice(0, limit);
  const alerts = all.filter((p) => p.cpu >= cpuThreshold || p.suspectedStuckBuild).slice(0, 10);
  return { top, alerts };
}

function escapeAppleScript(str: string): string {
  return str.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

/** Sends a native macOS Notification Center banner (no-op on non-macOS). */
export function sendMacNotification(title: string, message: string, subtitle?: string): boolean {
  if (platform() !== "darwin") return false;
  const t = escapeAppleScript(title.slice(0, 80));
  const m = escapeAppleScript(message.slice(0, 240));
  const sub = subtitle ? ` subtitle "${escapeAppleScript(subtitle.slice(0, 80))}"` : "";
  const script = `display notification "${m}" with title "${t}"${sub}`;
  try {
    const proc = Bun.spawnSync(["osascript", "-e", script], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 4000,
    });
    return proc.exitCode === 0;
  } catch {
    return false;
  }
}
