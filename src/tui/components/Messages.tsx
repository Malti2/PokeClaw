import React, { useEffect, useState } from "react";
import { Box, Text } from "ink";
import { theme } from "../theme";
import { renderMarkdown } from "../markdown";
import { resolvePercent, type ProgressEvent } from "../../tools/progress";

export function UserMessage({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Box>
        <Text backgroundColor="#2b303b" color={theme.user} bold>
          {" ❯ You "}
        </Text>
      </Box>
      <Box marginLeft={1} flexDirection="column">
        {lines.map((line, i) => (
          <Text key={i} backgroundColor="#1e222a" color="white">
            {` ${line || " "} `}
          </Text>
        ))}
      </Box>
    </Box>
  );
}

// Tracks assistant message IDs that have already finished (or been scrolled past)
// so remounting them while scrolling never replays the typewriter animation.
const finishedStreamIds = new Set<string>();

/**
 * Renders Poke's reply with smooth typewriter streaming so text flows cleanly
 * in the terminal instead of popping in as a single wall of text.
 */
export function AssistantMessage({
  id,
  text,
  stream = false,
}: {
  id?: string;
  text: string;
  stream?: boolean;
}) {
  const shouldStream = stream && !(id && finishedStreamIds.has(id));
  const [visibleLen, setVisibleLen] = useState(() => (shouldStream ? 0 : text.length));

  useEffect(() => {
    if (!shouldStream || visibleLen >= text.length) {
      if (id) finishedStreamIds.add(id);
      setVisibleLen(text.length);
      return;
    }
    // Adaptive chunk size so short answers feel fluid and very long answers still finish in ~1.2s.
    const chunk = Math.max(4, Math.ceil(text.length / 70));
    const timer = setInterval(() => {
      setVisibleLen((prev) => {
        const next = prev + chunk;
        if (next >= text.length) {
          clearInterval(timer);
          if (id) finishedStreamIds.add(id);
          return text.length;
        }
        return next;
      });
    }, 16);
    return () => {
      clearInterval(timer);
      // If unmounted mid-stream (e.g. user scrolled away), mark done so scrolling back shows full text.
      if (id) finishedStreamIds.add(id);
    };
  }, [id, text, shouldStream]);

  const isStreaming = visibleLen < text.length;
  const shown = isStreaming ? text.slice(0, visibleLen) : text;

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="#3b404d"
      paddingX={1}
      marginBottom={1}
    >
      <Box marginBottom={0}>
        <Text backgroundColor="#1e2b26" color={theme.brand} bold>
          {` 🌴 Poke${isStreaming ? " ▍" : ""} `}
        </Text>
      </Box>
      <Box marginTop={0} marginLeft={1} flexDirection="column">
        {renderMarkdown(shown)}
      </Box>
    </Box>
  );
}

/**
 * Single live in-place progress bar widget:
 *   `[████████░░░░░░░░] 50% | running unit tests...`
 *   `[████████████████] 100% | done ✓`
 */
export function ProgressBarWidget({ event, width = 16 }: { event: ProgressEvent; width?: number }) {
  const pct = resolvePercent(event);
  const isDone = pct === 100 || event.status === "done";
  const barColor =
    event.status === "error"
      ? theme.error
      : event.status === "warn"
        ? theme.warning
        : isDone
          ? theme.success
          : theme.brand;
  const label = event.message.trim() || (isDone ? "done" : "working...");

  if (pct === undefined) {
    const icon = isDone ? "✓" : event.status === "warn" ? "⚠" : event.status === "error" ? "✗" : "▸";
    return (
      <Box marginBottom={1}>
        <Text color={barColor} bold>
          {icon}{" "}
        </Text>
        <Text color={theme.dim}>{label}</Text>
      </Box>
    );
  }

  const filled = Math.round((pct / 100) * width);
  const empty = width - filled;
  const check = isDone && !label.endsWith("✓") ? " ✓" : "";

  return (
    <Box marginBottom={1}>
      <Text color={theme.dim}>[</Text>
      <Text color={barColor}>{"█".repeat(filled)}</Text>
      <Text color={theme.dim}>{"░".repeat(empty)}</Text>
      <Text color={theme.dim}>] </Text>
      <Text color={barColor} bold>
        {String(pct).padStart(3)}%
      </Text>
      <Text color={theme.faint}> | </Text>
      <Text color={isDone ? theme.success : theme.assistant}>
        {label}
        {check}
      </Text>
    </Box>
  );
}

export function ProgressMessage({ event }: { event: ProgressEvent }) {
  return <ProgressBarWidget event={event} />;
}

export function SystemMessage({ text }: { text: string }) {
  return (
    <Box marginBottom={1}>
      <Text color={theme.dim} italic>
        {text}
      </Text>
    </Box>
  );
}

export function ErrorMessage({ text }: { text: string }) {
  return (
    <Box marginBottom={1}>
      <Text color={theme.error}>✗ {text}</Text>
    </Box>
  );
}
