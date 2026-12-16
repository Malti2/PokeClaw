import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface DiffLine {
  kind: "header" | "hunk" | "add" | "del" | "ctx";
  text: string;
}

/**
 * Generates a compact unified diff between `before` and `after` for terminal preview.
 */
export function buildUnifiedDiff(
  before: string,
  after: string,
  label: string,
  maxLines = 24,
): DiffLine[] {
  if (before === after) return [];
  const a = before.replace(/\r\n?/g, "\n").split("\n");
  const b = after.replace(/\r\n?/g, "\n").split("\n");

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;

  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const ctxBefore = Math.max(0, start - 2);
  const ctxAfterA = Math.min(a.length - 1, endA + 2);
  const ctxAfterB = Math.min(b.length - 1, endB + 2);

  const out: DiffLine[] = [
    { kind: "header", text: `--- ${label}` },
    { kind: "hunk", text: `@@ -${ctxBefore + 1},${Math.max(0, endA - start + 1)} +${ctxBefore + 1},${Math.max(0, endB - start + 1)} @@` },
  ];

  for (let i = ctxBefore; i < start; i++) {
    out.push({ kind: "ctx", text: `  ${a[i]}` });
  }
  for (let i = start; i <= endA; i++) {
    out.push({ kind: "del", text: `- ${a[i]}` });
  }
  for (let i = start; i <= endB; i++) {
    out.push({ kind: "add", text: `+ ${b[i]}` });
  }
  for (let i = endA + 1; i <= ctxAfterA && i - endA + endB <= ctxAfterB; i++) {
    out.push({ kind: "ctx", text: `  ${a[i]}` });
  }

  if (out.length > maxLines) {
    const omitted = out.length - (maxLines - 1);
    return [...out.slice(0, maxLines - 1), { kind: "hunk", text: `… (${omitted} more diff lines)` }];
  }
  return out;
}

/**
 * Produces a live diff preview for file-modifying tools before the user approves them.
 */
export function previewToolDiff(
  toolName: string,
  args: Record<string, unknown>,
  cwd: string = process.cwd(),
): DiffLine[] {
  if (toolName === "write") {
    const rawPath = typeof args.path === "string" ? args.path : "";
    const content = typeof args.content === "string" ? args.content : "";
    if (!rawPath) return [];
    const abs = resolve(cwd, rawPath);
    const before = existsSync(abs) ? readFileSync(abs, "utf-8") : "";
    return buildUnifiedDiff(before, content, rawPath, 20);
  }

  if (toolName === "edit") {
    const rawPath = typeof args.path === "string" ? args.path : "";
    const oldStr = typeof args.old_string === "string" ? args.old_string : typeof args.oldString === "string" ? args.oldString : "";
    const newStr = typeof args.new_string === "string" ? args.new_string : typeof args.newString === "string" ? args.newString : "";
    if (!rawPath || !oldStr) return [];
    const abs = resolve(cwd, rawPath);
    if (!existsSync(abs)) return [];
    const before = readFileSync(abs, "utf-8");
    const replaceAll = args.replace_all === true || args.replace_all === "true" || args.replaceAll === true;
    const after = replaceAll ? before.split(oldStr).join(newStr) : before.replace(oldStr, newStr);
    return buildUnifiedDiff(before, after, rawPath, 20);
  }

  if (toolName === "batch_edit") {
    let rawEdits: unknown = args.edits;
    if (typeof rawEdits === "string") {
      try {
        rawEdits = JSON.parse(rawEdits);
      } catch {
        return [];
      }
    }
    if (!Array.isArray(rawEdits)) return [];
    const combined: DiffLine[] = [];
    for (const item of rawEdits.slice(0, 5)) {
      if (typeof item !== "object" || item === null) continue;
      const e = item as Record<string, unknown>;
      const p = typeof e.path === "string" ? e.path : "";
      const oldS = typeof e.old_string === "string" ? e.old_string : typeof e.oldString === "string" ? e.oldString : "";
      const newS = typeof e.new_string === "string" ? e.new_string : typeof e.newString === "string" ? e.newString : "";
      if (!p || !oldS) continue;
      const abs = resolve(cwd, p);
      if (!existsSync(abs)) continue;
      const before = readFileSync(abs, "utf-8");
      const after = e.replaceAll === true || e.replace_all === true ? before.split(oldS).join(newS) : before.replace(oldS, newS);
      combined.push(...buildUnifiedDiff(before, after, p, 8));
    }
    return combined.slice(0, 26);
  }

  return [];
}
