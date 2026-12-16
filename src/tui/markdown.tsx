import React from "react";
import { Text } from "ink";
import { theme } from "./theme";

let keyCounter = 0;
const k = () => `md-${keyCounter++}`;

const KEYWORDS = new Set([
  "const", "let", "var", "function", "return", "if", "else", "for", "while", "switch", "case",
  "break", "continue", "import", "export", "from", "default", "class", "interface", "type",
  "enum", "extends", "implements", "async", "await", "try", "catch", "finally", "throw", "new",
  "public", "private", "protected", "readonly", "static", "true", "false", "null", "undefined",
  "func", "struct", "protocol", "actor", "guard", "defer", "in", "of", "def", "None", "True",
  "False", "elif", "with", "as", "pass", "lambda", "fn", "pub", "mut", "match", "impl", "use",
]);

function highlightCodeLine(line: string, lang: string): React.ReactNode {
  const lower = lang.toLowerCase();
  if (lower === "diff" || lower === "patch") {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      return <Text key={k()} color={theme.success}>{line}</Text>;
    }
    if (line.startsWith("-") && !line.startsWith("---")) {
      return <Text key={k()} color={theme.error}>{line}</Text>;
    }
    if (line.startsWith("@@")) {
      return <Text key={k()} color={theme.brand}>{line}</Text>;
    }
    return <Text key={k()} color={theme.dim}>{line}</Text>;
  }

  // Whole-line comments
  if (/^\s*(\/\/|#|--)/.test(line)) {
    return <Text key={k()} color={theme.dim}>{line}</Text>;
  }

  const parts: React.ReactNode[] = [];
  const tokenRe =
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/.*$|#.*$|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > last) {
      parts.push(<Text key={k()} color={theme.code}>{line.slice(last, m.index)}</Text>);
    }
    const tok = m[0];
    if (tok.startsWith("//") || tok.startsWith("#")) {
      parts.push(<Text key={k()} color={theme.dim}>{tok}</Text>);
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) {
      parts.push(<Text key={k()} color={theme.success}>{tok}</Text>);
    } else if (/^\d/.test(tok)) {
      parts.push(<Text key={k()} color={theme.warning}>{tok}</Text>);
    } else if (KEYWORDS.has(tok)) {
      parts.push(<Text key={k()} color={theme.accent} bold>{tok}</Text>);
    } else if (/^[A-Z][A-Za-z0-9_]*$/.test(tok)) {
      parts.push(<Text key={k()} color={theme.brand}>{tok}</Text>);
    } else {
      parts.push(<Text key={k()} color={theme.code}>{tok}</Text>);
    }
    last = m.index + tok.length;
  }
  if (last < line.length) {
    parts.push(<Text key={k()} color={theme.code}>{line.slice(last)}</Text>);
  }
  return <Text key={k()}>{parts.length > 0 ? parts : " "}</Text>;
}

function parseTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = parseTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function renderTable(header: string[], rows: string[][]): React.ReactNode {
  const colCount = Math.max(header.length, ...rows.map((r) => r.length));
  const widths = Array.from({ length: colCount }, (_, col) => {
    const h = (header[col] ?? "").length;
    const maxR = rows.reduce((acc, r) => Math.max(acc, (r[col] ?? "").length), 0);
    return Math.min(36, Math.max(3, h, maxR));
  });

  const pad = (val: string, w: number) => {
    const clean = val.length > w ? `${val.slice(0, w - 1)}…` : val;
    return clean + " ".repeat(Math.max(0, w - clean.length));
  };

  const border = (l: string, m: string, r: string) =>
    `${l}${widths.map((w) => "─".repeat(w + 2)).join(m)}${r}`;

  return (
    <Text key={k()}>
      <Text color={theme.dim}>{border("┌", "┬", "┐")}</Text>
      {"\n"}
      <Text color={theme.dim}>│ </Text>
      {widths.map((w, ci) => (
        <React.Fragment key={k()}>
          <Text bold color={theme.brand}>{pad(header[ci] ?? "", w)}</Text>
          <Text color={theme.dim}>{ci < widths.length - 1 ? " │ " : " │"}</Text>
        </React.Fragment>
      ))}
      {"\n"}
      <Text color={theme.dim}>{border("├", "┼", "┤")}</Text>
      {rows.map((row) => (
        <React.Fragment key={k()}>
          {"\n"}
          <Text color={theme.dim}>│ </Text>
          {widths.map((w, ci) => (
            <React.Fragment key={k()}>
              <Text>{pad(row[ci] ?? "", w)}</Text>
              <Text color={theme.dim}>{ci < widths.length - 1 ? " │ " : " │"}</Text>
            </React.Fragment>
          ))}
        </React.Fragment>
      ))}
      {"\n"}
      <Text color={theme.dim}>{border("└", "┴", "┘")}</Text>
    </Text>
  );
}

/** Inline formatting: **bold**, *italic*, `code`, [text](url), and clean file paths. */
function renderInline(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re =
    /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]]+\]\([^)]+\)|(?:~\/|\/[A-Za-z0-9._-]+\/|\b(?:src|ios|native|scripts|tests)\/)[A-Za-z0-9._/-]+(?::\d+(?:-\d+)?)?)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(<Text key={k()}>{text.slice(last, m.index)}</Text>);
    const tok = m[0];
    if (tok.startsWith("**")) {
      out.push(
        <Text key={k()} bold>
          {tok.slice(2, -2)}
        </Text>,
      );
    } else if (tok.startsWith("*")) {
      out.push(
        <Text key={k()} italic>
          {tok.slice(1, -1)}
        </Text>,
      );
    } else if (tok.startsWith("`")) {
      out.push(
        <Text key={k()} color={theme.code} backgroundColor="#1e1e1e">
          {tok.slice(1, -1)}
        </Text>,
      );
    } else if (tok.startsWith("[")) {
      const lm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
      if (lm) {
        out.push(
          <Text key={k()} color={theme.brand} underline>
            {lm[1]}
          </Text>,
        );
        out.push(
          <Text key={k()} color={theme.dim}>
            {" "}
            ({lm[2]})
          </Text>,
        );
      } else {
        out.push(<Text key={k()}>{tok}</Text>);
      }
    } else {
      // Highlighted file path
      out.push(
        <Text key={k()} color={theme.brand} underline>
          {tok}
        </Text>,
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(<Text key={k()}>{text.slice(last)}</Text>);
  return out;
}

/**
 * Terminal Markdown renderer: headings, syntax-highlighted code blocks,
 * box-drawn tables, file paths, lists, blockquotes, and inline formatting.
 */
export function renderMarkdown(source: string): React.ReactNode[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block with syntax highlighting
    const fence = /^```(\S*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1];
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        code.push(lines[i]);
        i++;
      }
      i++; // skip closing fence
      blocks.push(
        <Text key={k()}>
          <Text color={theme.dim}>{lang ? `── ${lang} ` : "── "}────────────────────</Text>
          {code.map((codeLine) => (
            <React.Fragment key={k()}>
              {"\n"}
              {highlightCodeLine(codeLine, lang)}
            </React.Fragment>
          ))}
        </Text>,
      );
      continue;
    }

    // Markdown table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const header = parseTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && !/^\s*$/.test(lines[i])) {
        rows.push(parseTableRow(lines[i]));
        i++;
      }
      blocks.push(renderTable(header, rows));
      continue;
    }

    // Heading
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      blocks.push(
        <Text key={k()} bold color={level === 1 ? theme.brand : theme.assistant}>
          {renderInline(heading[2])}
        </Text>,
      );
      i++;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(
        <Text key={k()} color={theme.dim} italic>
          {"│ "}
          {quote.join("\n│ ")}
        </Text>,
      );
      continue;
    }

    // List (bulleted or numbered)
    const listItem = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (listItem) {
      const items: { marker: string; text: string }[] = [];
      while (i < lines.length) {
        const lm = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (!lm) break;
        const marker = /^\d/.test(lm[1]) ? lm[1] : "•";
        items.push({ marker, text: lm[2] });
        i++;
      }
      blocks.push(
        <Text key={k()}>
          {items.map((it, idx) => (
            <Text key={k()}>
              <Text color={theme.brand}>{it.marker}</Text> {renderInline(it.text)}
              {idx < items.length - 1 ? "\n" : ""}
            </Text>
          ))}
        </Text>,
      );
      continue;
    }

    // Blank line -> spacer
    if (/^\s*$/.test(line)) {
      blocks.push(<Text key={k()}>{" "}</Text>);
      i++;
      continue;
    }

    // Paragraph: gather consecutive plain lines
    const para: string[] = [];
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^```/.test(lines[i]) &&
      !/^(#{1,4})\s/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      para.push(lines[i]);
      i++;
    }
    blocks.push(<Text key={k()}>{renderInline(para.join(" "))}</Text>);
  }

  return blocks;
}
