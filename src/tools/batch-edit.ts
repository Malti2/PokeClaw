import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { schemaFor, type ToolDefinition } from "./types";

interface BatchEditItem {
  path: string;
  oldString: string;
  newString: string;
  replaceAll?: boolean;
}

function parseEdits(raw: unknown): BatchEditItem[] | string {
  let arr: unknown = raw;
  if (typeof arr === "string") {
    try {
      arr = JSON.parse(arr);
    } catch {
      return "edits must be a valid JSON array.";
    }
  }
  if (!Array.isArray(arr) || arr.length === 0) {
    return "edits must be a non-empty array of { path, oldString, newString } objects.";
  }
  const out: BatchEditItem[] = [];
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i];
    if (typeof item !== "object" || item === null) {
      return `edits[${i}] must be an object.`;
    }
    const r = item as Record<string, unknown>;
    const path = typeof r.path === "string" ? r.path.trim() : "";
    const oldString =
      typeof r.oldString === "string"
        ? r.oldString
        : typeof r.old_string === "string"
          ? r.old_string
          : "";
    const newString =
      typeof r.newString === "string"
        ? r.newString
        : typeof r.new_string === "string"
          ? r.new_string
          : "";
    if (!path) return `edits[${i}].path is required.`;
    if (!oldString) return `edits[${i}].oldString is required.`;
    out.push({
      path,
      oldString,
      newString,
      replaceAll: r.replaceAll === true || r.replace_all === true,
    });
  }
  return out;
}

/**
 * Atomic multi-file batch edit tool: validates every file & match BEFORE writing
 * anything so multi-file refactors never leave the repo half-edited.
 */
export const batchEditTool: ToolDefinition = {
  name: "batch_edit",
  description:
    "Atomically apply multiple exact string replacements across one or more files in a single step. Validates all matches before writing any file. Pass `edits` as a JSON array of `{ path, oldString, newString, replaceAll? }`.",
  permission: "write",
  inputSchema: schemaFor(
    {
      edits: {
        type: "string",
        description: 'JSON array of edits: [{"path":"src/a.ts","oldString":"foo","newString":"bar"}]',
      },
    },
    ["edits"],
  ),
  async handler(args, ctx) {
    const parsed = parseEdits(args.edits);
    if (typeof parsed === "string") {
      return { output: `Error: ${parsed}`, isError: true };
    }

    // Phase 1: Validate and compute all resulting file contents in memory first.
    const staged = new Map<string, { displayPath: string; content: string; replacements: number }>();

    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i];
      const abs = resolve(ctx.cwd, item.path);
      let current: string;
      if (staged.has(abs)) {
        current = staged.get(abs)!.content;
      } else {
        if (!existsSync(abs)) {
          return { output: `Error: edits[${i}] file not found: ${item.path}`, isError: true };
        }
        current = readFileSync(abs, "utf-8");
      }

      const occurrences = current.split(item.oldString).length - 1;
      if (occurrences === 0) {
        return {
          output: `Error: edits[${i}] oldString not found in ${item.path}. No files were modified.`,
          isError: true,
        };
      }
      if (!item.replaceAll && occurrences > 1) {
        return {
          output: `Error: edits[${i}] oldString matched ${occurrences} times in ${item.path}. Pass replaceAll: true or provide more context. No files were modified.`,
          isError: true,
        };
      }

      const next = item.replaceAll
        ? current.split(item.oldString).join(item.newString)
        : current.replace(item.oldString, item.newString);
      const prev = staged.get(abs);
      staged.set(abs, {
        displayPath: item.path,
        content: next,
        replacements: (prev?.replacements ?? 0) + (item.replaceAll ? occurrences : 1),
      });
    }

    // Phase 2: Write all validated files.
    const summary: string[] = [];
    for (const [abs, file] of staged.entries()) {
      writeFileSync(abs, file.content, "utf-8");
      summary.push(`  ✓ ${file.displayPath} (${file.replacements} replacement${file.replacements === 1 ? "" : "s"})`);
    }

    return {
      output: `Applied ${parsed.length} edit(s) across ${staged.size} file(s):\n${summary.join("\n")}`,
    };
  },
};
