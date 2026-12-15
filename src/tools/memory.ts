import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { err, needString, ok, optString, schemaFor, type ToolDefinition } from "./types";
import {
  ensureWorkspace,
  listWorkspaceFiles,
  resolveWorkspacePath,
} from "../workspace/workspace";

/**
 * PokeClaw local workspace memory tools.
 * Scoped strictly to the local PokeClaw workspace directory (MACHINE.md,
 * POKECLAW.md, MEMORY.md, and memory/*.md) so Poke can persist machine-specific
 * context, learned macOS app quirks, and local workflows across sessions.
 */
export function createMemoryTools(workspaceDir: string): ToolDefinition[] {
  const memoryReadTool: ToolDefinition = {
    name: "memory_read",
    description:
      "Read a file from the local PokeClaw workspace (e.g. MACHINE.md, POKECLAW.md, MEMORY.md, or memory/<topic>.md). " +
      "Omit `file` to list all workspace markdown files.",
    inputSchema: schemaFor(
      {
        file: {
          type: "string",
          description: 'Relative path inside the PokeClaw workspace, e.g. "MEMORY.md", "MACHINE.md", "POKECLAW.md", or "memory/notes.md".',
        },
      },
      [],
    ),
    permission: "read",
    handler: async (args) => {
      ensureWorkspace(workspaceDir);
      const file = optString(args, "file");
      if (!file) {
        const files = listWorkspaceFiles(workspaceDir);
        return ok(
          files.length > 0
            ? `PokeClaw workspace (${workspaceDir}):\n${files.map((f) => `  - ${f}`).join("\n")}`
            : `PokeClaw workspace (${workspaceDir}) is empty.`,
        );
      }
      const full = resolveWorkspacePath(workspaceDir, file);
      if (!full) return err(`Invalid workspace path "${file}".`);
      if (!existsSync(full)) {
        const files = listWorkspaceFiles(workspaceDir);
        return err(`Workspace file "${file}" does not exist. Available: ${files.join(", ") || "(none)"}.`);
      }
      const content = readFileSync(full, "utf-8");
      return ok(content || "(empty file)");
    },
  };

  const memoryWriteTool: ToolDefinition = {
    name: "memory_write",
    description:
      "Save machine-specific notes, learned macOS UI quirks, local repo paths, or workflow memory into the local PokeClaw workspace " +
      '(e.g. "MEMORY.md", "MACHINE.md", "POKECLAW.md", or "memory/<topic>.md"). Defaults to appending; pass mode="replace" to overwrite.',
    inputSchema: schemaFor(
      {
        file: {
          type: "string",
          description: 'Target workspace file (default "MEMORY.md"), e.g. "MEMORY.md", "MACHINE.md", or "memory/2026-12-15.md".',
        },
        content: {
          type: "string",
          description: "Markdown content to append or write.",
        },
        mode: {
          type: "string",
          description: '"append" (default) or "replace".',
        },
      },
      ["content"],
    ),
    permission: "write",
    handler: async (args) => {
      ensureWorkspace(workspaceDir);
      const file = optString(args, "file") ?? "MEMORY.md";
      const content = needString(args, "content");
      const mode = (optString(args, "mode") ?? "append").toLowerCase();
      if (mode !== "append" && mode !== "replace") {
        return err(`Invalid mode "${mode}". Use "append" or "replace".`);
      }
      if (!file.endsWith(".md")) {
        return err(`Workspace memory files must end with ".md" (got "${file}").`);
      }
      const full = resolveWorkspacePath(workspaceDir, file);
      if (!full) return err(`Invalid workspace path "${file}".`);
      mkdirSync(dirname(full), { recursive: true });

      if (mode === "replace" || !existsSync(full)) {
        writeFileSync(full, content.endsWith("\n") ? content : content + "\n", "utf-8");
        return ok(`Wrote ${file} (${content.length} chars).`);
      }
      const existing = readFileSync(full, "utf-8");
      const sep = existing.endsWith("\n") ? "\n" : "\n\n";
      writeFileSync(full, existing + sep + content.trimEnd() + "\n", "utf-8");
      return ok(`Appended to ${file} (${content.length} chars).`);
    },
  };

  const memorySearchTool: ToolDefinition = {
    name: "memory_search",
    description:
      "Search across all markdown files in the local PokeClaw workspace (MACHINE.md, POKECLAW.md, MEMORY.md, memory/*.md) for a keyword or phrase.",
    inputSchema: schemaFor(
      {
        query: {
          type: "string",
          description: "Case-insensitive search term.",
        },
      },
      ["query"],
    ),
    permission: "read",
    handler: async (args) => {
      ensureWorkspace(workspaceDir);
      const query = needString(args, "query").trim().toLowerCase();
      const files = listWorkspaceFiles(workspaceDir);
      const hits: string[] = [];
      for (const rel of files) {
        const full = resolveWorkspacePath(workspaceDir, rel);
        if (!full) continue;
        const lines = readFileSync(full, "utf-8").split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (line.toLowerCase().includes(query)) {
            hits.push(`${rel}:${idx + 1}: ${line}`);
          }
        });
      }
      if (hits.length === 0) return ok(`No matches for "${query}" in PokeClaw workspace.`);
      return ok(
        `Found ${hits.length} match(es) for "${query}":\n${hits.slice(0, 50).join("\n")}` +
          (hits.length > 50 ? `\n… (${hits.length - 50} more)` : ""),
      );
    },
  };

  return [memoryReadTool, memoryWriteTool, memorySearchTool];
}
