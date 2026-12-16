import React, { useEffect, useState } from "react";
import { Box, Text } from "ink";
import { theme } from "../theme";
import { renderMarkdown } from "../markdown";
import type { ProgressEvent } from "../../tools/progress";

export function UserMessage({ text }: { text: string }) {
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text color={theme.user} bold>
        ❯ You
      </Text>
      <Box marginLeft={2}>
        <Text>{text}</Text>
      </Box>
    </Box>
  );
}

/**
 * Renders Poke's reply with smooth typewriter streaming so text flows cleanly
 * in the terminal instead of popping in as a single wall of text.
 */
export function AssistantMessage({ text, stream = false }: { text: string; stream?: boolean }) {
  const [visibleLen, setVisibleLen] = useState(() => (stream ? 0 : text.length));

  useEffect(() => {
    if (!stream || visibleLen >= text.length) {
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
          return text.length;
        }
        return next;
      });
    }, 16);
    return () => clearInterval(timer);
  }, [text, stream]);

  const isStreaming = visibleLen < text.length;
  const shown = isStreaming ? text.slice(0, visibleLen) : text;

  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text color={theme.brand} bold>
        🌴 Poke{isStreaming ? " ▍" : ""}
      </Text>
      <Box marginLeft={2} flexDirection="column">
        {renderMarkdown(shown)}
      </Box>
    </Box>
  );
}

export function ProgressMessage({ event }: { event: ProgressEvent }) {
  const icon =
    event.status === "done"
      ? "✓"
      : event.status === "warn"
        ? "⚠"
        : event.status === "error"
          ? "✗"
          : "▸";
  const color =
    event.status === "done"
      ? theme.success
      : event.status === "warn"
        ? theme.warning
        : event.status === "error"
          ? theme.error
          : theme.brand;
  const badge =
    typeof event.step === "number" && typeof event.total === "number"
      ? `[${event.step}/${event.total}] `
      : "";
  return (
    <Box marginLeft={2}>
      <Text color={color} bold>
        {icon} {badge}
      </Text>
      <Text color={theme.dim}>{event.message}</Text>
    </Box>
  );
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
