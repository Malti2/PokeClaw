import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureWorkspace,
  listWorkspaceFiles,
  resolveWorkspacePath,
  workspaceContextNote,
} from "../src/workspace/workspace";
import { createMemoryTools } from "../src/tools/memory";
import { buildAgentMessage } from "../src/poke/client";

function makeTempWs(): string {
  const dir = join(tmpdir(), `pokeclaw-ws-test-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe("PokeClaw local workspace", () => {
  test("ensureWorkspace seeds POKECLAW.md, MACHINE.md, MEMORY.md without overwriting edits", () => {
    const dir = makeTempWs();
    try {
      ensureWorkspace(dir);
      expect(existsSync(join(dir, "POKECLAW.md"))).toBe(true);
      expect(existsSync(join(dir, "MACHINE.md"))).toBe(true);
      expect(existsSync(join(dir, "MEMORY.md"))).toBe(true);
      expect(existsSync(join(dir, "memory"))).toBe(true);

      // User edits MACHINE.md — subsequent ensureWorkspace must preserve it.
      writeFileSync(join(dir, "MACHINE.md"), "# Custom Mac\n- Editor: Cursor\n");
      ensureWorkspace(dir);
      expect(readFileSync(join(dir, "MACHINE.md"), "utf-8")).toContain("Editor: Cursor");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("resolveWorkspacePath blocks path traversal and symlinks escaping workspace", () => {
    const dir = makeTempWs();
    const outside = makeTempWs();
    try {
      const secretFile = join(outside, "secret.md");
      writeFileSync(secretFile, "top secret");
      symlinkSync(secretFile, join(dir, "leak.md"));
      symlinkSync(outside, join(dir, "escape-dir"));

      expect(resolveWorkspacePath(dir, "MEMORY.md")).toBe(join(dir, "MEMORY.md"));
      expect(resolveWorkspacePath(dir, "memory/2026-12-15.md")).toBe(join(dir, "memory", "2026-12-15.md"));
      expect(resolveWorkspacePath(dir, "../secret.md")).toBeNull();
      expect(resolveWorkspacePath(dir, "memory/../../etc/passwd")).toBeNull();
      expect(resolveWorkspacePath(dir, "")).toBeNull();
      expect(resolveWorkspacePath(dir, "leak.md")).toBeNull();
      expect(resolveWorkspacePath(dir, "escape-dir/new.md")).toBeNull();
      expect(listWorkspaceFiles(dir)).not.toContain("leak.md");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("memory_read, memory_write, and memory_search round-trip cleanly", async () => {
    const dir = makeTempWs();
    try {
      const [readTool, writeTool, searchTool] = createMemoryTools(dir);
      const ctx = { cwd: dir };

      // List files
      const listed = await readTool.handler({}, ctx);
      expect(listed.isError).toBeFalsy();
      expect(listed.output).toContain("MACHINE.md");
      expect(listed.output).toContain("POKECLAW.md");

      // Append to MEMORY.md
      const appended = await writeTool.handler(
        { file: "MEMORY.md", content: "- Chrome DevTools shortcut is Opt+Cmd+I" },
        ctx,
      );
      expect(appended.isError).toBeFalsy();

      // Write topic file in memory/
      const topic = await writeTool.handler(
        { file: "memory/xcode.md", content: "# Xcode\nSimulator runs iPhone 17.", mode: "replace" },
        ctx,
      );
      expect(topic.isError).toBeFalsy();

      // Search finds both
      const found = await searchTool.handler({ query: "iphone 17" }, ctx);
      expect(found.isError).toBeFalsy();
      expect(found.output).toContain("memory/xcode.md");

      // Rejects non-.md and path traversal
      const badExt = await writeTool.handler({ file: "script.sh", content: "rm -rf /" }, ctx);
      expect(badExt.isError).toBe(true);
      const badPath = await writeTool.handler({ file: "../escape.md", content: "nope" }, ctx);
      expect(badPath.isError).toBe(true);

      // workspaceContextNote includes custom MEMORY.md
      const note = workspaceContextNote(dir);
      expect(note).toContain("MACHINE.md");
      expect(note).toContain("Chrome DevTools shortcut");
      expect(listWorkspaceFiles(dir)).toContain("memory/xcode.md");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("buildAgentMessage includes workspaceNote and skillsNote before prompt", () => {
    const msg = buildAgentMessage("Open Safari", {
      workspaceNote: "Local PokeClaw workspace: MACHINE.md",
      skillsNote: "Available skills:\n- macos-computer-use",
    });
    expect(msg).toContain("Local PokeClaw workspace");
    expect(msg).toContain("macos-computer-use");
    expect(msg.endsWith("Open Safari")).toBe(true);
  });
});
