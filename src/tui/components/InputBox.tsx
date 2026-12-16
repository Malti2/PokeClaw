import React from "react";
import { Box, Text } from "ink";
import { theme } from "../theme";
import { Spinner } from "./Spinner";

export interface InputBoxProps {
  value: string;
  cursor: number;
  waiting: boolean;
  waitingSecs: number;
  /** Shown when Poke is still running background tools or an active task not yet marked complete. */
  activeTaskLabel?: string;
  queuedMessages?: string[];
  scrollOffset?: number;
}

/**
 * Sticky bottom multiline chat bar. Stays interactive even while Poke is thinking:
 * - 1x Enter while waiting queues the message to send right after Poke replies.
 * - 2x Enter (Enter again with a queued message) aborts the wait and sends immediately.
 */
export function InputBox({
  value,
  cursor,
  waiting,
  waitingSecs,
  activeTaskLabel,
  queuedMessages = [],
  scrollOffset = 0,
}: InputBoxProps) {
  const isBusy = waiting || Boolean(activeTaskLabel);
  const lines = value.split("\n");
  let remaining = cursor;
  let cursorLine = 0;
  let cursorCol = 0;
  for (let i = 0; i < lines.length; i++) {
    if (remaining <= lines[i].length) {
      cursorLine = i;
      cursorCol = remaining;
      break;
    }
    remaining -= lines[i].length + 1;
  }

  return (
    <Box flexDirection="column" flexShrink={0}>
      {isBusy && (
        <Box marginBottom={0}>
          <Spinner
            label={
              activeTaskLabel
                ? `🌴 Poke is working (${activeTaskLabel})…${waitingSecs > 0 ? ` ${waitingSecs}s` : ""}`
                : `🌴 Poke is working… ${waitingSecs}s`
            }
          />
          {waiting && <Text color={theme.faint}> · Esc abort</Text>}
        </Box>
      )}
      {queuedMessages.length > 0 && (
        <Box>
          <Text color={theme.warning} bold>
            ⏳ Queued ({queuedMessages.length}):{" "}
          </Text>
          <Text color={theme.dim}>
            "{queuedMessages[0].slice(0, 60)}
            {queuedMessages[0].length > 60 ? "…" : ""}"
          </Text>
          <Text color={theme.faint}> — press Enter again to send now</Text>
        </Box>
      )}
      <Box
        borderStyle="round"
        borderColor={isBusy ? theme.brand : theme.dim}
        paddingX={1}
        flexDirection="column"
      >
        {lines.map((line, i) => {
          const prefix = i === 0 ? "❯ " : "  ";
          if (i === cursorLine) {
            const before = line.slice(0, cursorCol);
            const at = line[cursorCol] ?? " ";
            const after = line.slice(cursorCol + 1);
            return (
              <Text key={i}>
                <Text color={theme.brand} bold>
                  {prefix}
                </Text>
                {before}
                <Text inverse>{at}</Text>
                {after}
              </Text>
            );
          }
          return (
            <Text key={i}>
              <Text color={theme.dim}>{prefix}</Text>
              {line || " "}
            </Text>
          );
        })}
      </Box>
      <Text color={theme.faint}>
        {waiting
          ? " Enter queue after reply · 2× Enter send now · Alt+Enter newline · PgUp/PgDn scroll"
          : " Enter send · Alt+Enter newline · / commands · PgUp/PgDn scroll"}
        {scrollOffset > 0 ? ` · ↑ scrolled +${scrollOffset} (End to jump down)` : ""}
      </Text>
    </Box>
  );
}
