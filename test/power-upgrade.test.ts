import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildUnifiedDiff, previewToolDiff } from "../src/tools/diff";
import { batchEditTool } from "../src/tools/batch-edit";
import {
  createProgressTool,
  createTaskCompleteTool,
  createUpdateProgressTool,
  formatProgressBar,
  type ProgressEvent,
  type TaskCompleteEvent,
} from "../src/tools/progress";
import { formatBashCommand } from "../src/tui/components/ToolCard";
import { getGitSnapshot, gitContextNote } from "../src/services/git-watcher";
import { getSystemHealth, listTopProcesses } from "../src/services/system-monitor";
import { buildLaunchAgentPlist } from "../src/services/daemon";
import { syncMachineContext } from "../src/workspace/machine-sync";
import { renderMarkdown } from "../src/tui/markdown";
import { decideEnterAction } from "../src/tui/App";
import { stripSgrMouseEvents } from "../src/tui/mouse";
import { bashTool } from "../src/tools/bash";
import { ToolManager } from "../src/tools/manager";

describe("Power Upgrade Suite", () => {
  test("buildUnifiedDiff & previewToolDiff show added/removed lines before file overwrite", () => {
    const dir = mkdtempSync(join(tmpdir(), "pokeclaw-diff-"));
    try {
      const f = join(dir, "demo.ts");
      writeFileSync(f, "const a = 1;\nconst b = 2;\n", "utf-8");
      const diff = previewToolDiff(
        "edit",
        { path: "demo.ts", oldString: "const b = 2;", newString: "const b = 42;" },
        dir,
      );
      expect(diff.some((l) => l.kind === "del" && l.text.includes("const b = 2;"))).toBe(true);
      expect(diff.some((l) => l.kind === "add" && l.text.includes("const b = 42;"))).toBe(true);

      const direct = buildUnifiedDiff("hello\nworld", "hello\npoke", "note.txt");
      expect(direct.some((l) => l.kind === "header")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("batch_edit applies multi-file edits atomically and rolls back on validation failure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pokeclaw-batch-"));
    try {
      const a = join(dir, "a.ts");
      const b = join(dir, "b.ts");
      writeFileSync(a, "export const foo = 1;\n", "utf-8");
      writeFileSync(b, "import { foo } from './a';\n", "utf-8");

      // Invalid second edit -> neither file should be touched.
      const failRes = await batchEditTool.handler(
        {
          edits: JSON.stringify([
            { path: "a.ts", oldString: "foo", newString: "bar" },
            { path: "b.ts", oldString: "NON_EXISTENT", newString: "bar" },
          ]),
        },
        { cwd: dir },
      );
      expect(failRes.isError).toBe(true);
      expect(readFileSync(a, "utf-8")).toContain("foo");

      // Valid batch edit -> both files updated.
      const okRes = await batchEditTool.handler(
        {
          edits: JSON.stringify([
            { path: "a.ts", oldString: "foo", newString: "bar" },
            { path: "b.ts", oldString: "foo", newString: "bar" },
          ]),
        },
        { cwd: dir },
      );
      expect(okRes.isError).toBeFalsy();
      expect(readFileSync(a, "utf-8")).toContain("bar");
      expect(readFileSync(b, "utf-8")).toContain("bar");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("update_progress & formatProgressBar render sleek in-place bar without resolving reply", async () => {
    const events: ProgressEvent[] = [];
    const tool = createUpdateProgressTool((ev) => events.push(ev));
    const r50 = await tool.handler(
      { percent: 50, status: "running unit tests..." },
      { cwd: process.cwd() },
    );
    expect(r50.isError).toBeFalsy();
    expect(formatProgressBar(events[0])).toBe("[████████░░░░░░░░] 50% | running unit tests...");

    const r100 = await tool.handler({ percent: 100, status: "done" }, { cwd: process.cwd() });
    expect(r100.isError).toBeFalsy();
    expect(formatProgressBar(events[1])).toBe("[████████████████] 100% | done ✓");
  });

  test("progress_update emits chunked step/total progress events", async () => {
    const events: ProgressEvent[] = [];
    const tool = createProgressTool((ev) => events.push(ev));
    const res = await tool.handler(
      { step: "2", total: "3", message: "Running tests", status: "running" },
      { cwd: process.cwd() },
    );
    expect(res.isError).toBeFalsy();
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      percent: undefined,
      step: 2,
      total: 3,
      message: "Running tests",
      status: "running",
    });
  });

  test("git-watcher detects current PokeClaw repo and branch", () => {
    const snap = getGitSnapshot(process.cwd());
    expect(snap.isRepo).toBe(true);
    expect(snap.repoName).toBe("PokeClaw");
    expect(snap.branch).toBeTruthy();
    expect(gitContextNote(process.cwd())).toContain("Live git status:");
  });

  test("system-monitor reports CPU/RAM/Disk health and running processes", () => {
    const h = getSystemHealth();
    expect(h.cpuCount).toBeGreaterThan(0);
    expect(h.ramTotalGb).toBeGreaterThan(0);
    expect(h.summary).toContain("RAM");
    const procs = listTopProcesses({ limit: 5 });
    expect(procs.top.length).toBeGreaterThan(0);
  });

  test("syncMachineContext updates MACHINE.md while preserving user notes", () => {
    const dir = mkdtempSync(join(tmpdir(), "pokeclaw-ws-"));
    try {
      const customNote = "# This Mac\n\nMy custom user note that must never be deleted.\n";
      writeFileSync(join(dir, "MACHINE.md"), customNote, "utf-8");

      const first = syncMachineContext(dir, { force: true });
      expect(first.synced).toBe(true);
      const afterFirst = readFileSync(first.path, "utf-8");
      expect(afterFirst).toContain("My custom user note that must never be deleted.");
      expect(afterFirst).toContain("POKECLAW:AUTO-SYNC:START");
      expect(afterFirst).toContain("Hardware:");

      // Running again replaces the block in-place without duplicating it.
      const second = syncMachineContext(dir, { force: true });
      const afterSecond = readFileSync(second.path, "utf-8");
      expect(afterSecond.split("POKECLAW:AUTO-SYNC:START").length - 1).toBe(1);
      expect(afterSecond).toContain("My custom user note that must never be deleted.");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("buildLaunchAgentPlist generates valid launchd XML", () => {
    const plist = buildLaunchAgentPlist("/opt/bun/bin/bun", "/Users/test/pokeclaw/src/main.tsx");
    expect(plist).toContain("ai.pokeclaw.daemon");
    expect(plist).toContain("<string>daemon</string>");
    expect(plist).toContain("<string>run</string>");
    expect(plist).toContain("<key>KeepAlive</key>");
  });

  test("renderMarkdown renders syntax-highlighted code blocks, tables, and file paths", () => {
    const md = [
      "# Status",
      "",
      "| Metric | Value |",
      "| --- | --- |",
      "| RAM | 16 GB |",
      "",
      "Check src/tui/App.tsx:42 for details.",
      "",
      "```ts",
      'const x = "hello"; // comment',
      "```",
    ].join("\n");
    const nodes = renderMarkdown(md);
    expect(nodes.length).toBeGreaterThanOrEqual(4);
  });

  test("task_complete marks tasks done/failed and emits completion event", async () => {
    const events: TaskCompleteEvent[] = [];
    const tool = createTaskCompleteTool((ev) => events.push(ev));
    const res = await tool.handler({ summary: "Built website and verified preview" }, { cwd: process.cwd() });
    expect(res.isError).toBeFalsy();
    expect(events).toEqual([{ summary: "Built website and verified preview", status: "done" }]);
  });

  test("formatBashCommand collapses multi-line heredocs to one clean line so borders never break", () => {
    const res = formatBashCommand("cat > index.html <<'EOF'\n<!doctype html>\n<html></html>\nEOF");
    expect(res.line).toBe("cat > index.html <<'EOF'");
    expect(res.extraLines).toBe(3);
  });

  test("stripSgrMouseEvents strips batched/split trackpad sequences without leaking artifacts", () => {
    // Rapid batched trackpad burst (2 up, 1 down)
    const burst = stripSgrMouseEvents(
      "\x1b[<64;110;33M\x1b[<64;110;34M\x1b[<65;110;34M",
    );
    expect(burst.clean).toBe("");
    expect(burst.carry).toBe("");
    expect(burst.wheelDelta).toBe(1);

    // Split across two chunks mid-sequence
    const part1 = stripSgrMouseEvents("hi\x1b[<64;11");
    expect(part1.clean).toBe("hi");
    expect(part1.carry).toBe("\x1b[<64;11");
    const part2 = stripSgrMouseEvents("0;34M!", part1.carry);
    expect(part2.clean).toBe("!");
    expect(part2.carry).toBe("");
    expect(part2.wheelDelta).toBe(1);

    // Normal arrow keys & Esc stay untouched
    expect(stripSgrMouseEvents("\x1b[A\x1b").clean).toBe("\x1b[A\x1b");
  });

  test("decideEnterAction handles idle send, 1x Enter queue, and 2x Enter force-send", () => {
    expect(decideEnterAction({ waiting: false, trimmedInput: "hi", queuedCount: 0 })).toBe("send-now");
    expect(decideEnterAction({ waiting: false, trimmedInput: "", queuedCount: 0 })).toBe("noop");
    expect(decideEnterAction({ waiting: true, trimmedInput: "next", queuedCount: 0 })).toBe("queue");
    expect(decideEnterAction({ waiting: true, trimmedInput: "", queuedCount: 1 })).toBe("force-send-queued");
    expect(decideEnterAction({ waiting: true, trimmedInput: "", queuedCount: 0 })).toBe("noop");
  });

  test("bashTool streams live stdout chunks via ctx.onOutput", async () => {
    const chunks: string[] = [];
    const res = await bashTool.handler(
      { command: "echo line1 && echo line2" },
      { cwd: process.cwd(), onOutput: (c) => chunks.push(c) },
    );
    expect(res.isError).toBeFalsy();
    expect(chunks.join("")).toContain("line1");
    expect(chunks.join("")).toContain("line2");
  });

  test("ToolManager registers all new power-upgrade tools", () => {
    const mgr = new ToolManager({ onProgress: () => {}, onReplyToTerminal: () => {} });
    const names = new Set(mgr.list().map((t) => t.name));
    expect(names.has("batch_edit")).toBe(true);
    expect(names.has("update_progress")).toBe(true);
    expect(names.has("progress_update")).toBe(true);
    expect(names.has("system_health")).toBe(true);
    expect(names.has("process_monitor")).toBe(true);
    expect(names.has("process_kill")).toBe(true);
    expect(names.has("notify")).toBe(true);
    expect(names.has("mac_workspace_arrange")).toBe(true);
    expect(mgr.get("process_kill")?.permission).toBe("write");
  });
});
