import { PassThrough } from "node:stream";

export interface MouseParseResult {
  /** Non-mouse keyboard bytes to forward to Ink. */
  clean: string;
  /** Incomplete trailing ESC/SGR mouse prefix to prepend to the next chunk. */
  carry: string;
  /** Net scroll delta: positive = scroll up (older), negative = scroll down (newer). */
  wheelDelta: number;
}

const COMPLETE_SGR_MOUSE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
// Matches an incomplete SGR mouse sequence at the very end of a chunk, e.g. "\x1b", "\x1b[", "\x1b[<64;11"
const TRAILING_SGR_PREFIX = /\x1b(?:\[(?:<[0-9;]*)?)?$/;

/**
 * Pure parser that strips all SGR mouse escape sequences (`\x1b[<btn;x;yM/m`) from a
 * raw stdin chunk — even when batched rapidly by macOS trackpads or split across chunks —
 * and returns the net wheel delta plus clean keyboard bytes for Ink.
 */
export function stripSgrMouseEvents(chunk: string, prevCarry = ""): MouseParseResult {
  const buf = prevCarry + chunk;
  let wheelDelta = 0;

  // Extract and remove all complete SGR mouse sequences.
  const withoutComplete = buf.replace(COMPLETE_SGR_MOUSE, (_match, btnStr: string) => {
    const btn = Number(btnStr);
    // SGR wheel up = 64 (and 64+modifiers), wheel down = 65 (and 65+modifiers).
    const base = btn & ~28; // mask Shift(4) | Meta(8) | Ctrl(16)
    if (base === 64) wheelDelta += 1;
    else if (base === 65) wheelDelta -= 1;
    return "";
  });

  // Hold back any incomplete SGR mouse sequence at the tail for the next chunk
  // (both "\x1b[" and "\x1b[<..." prefixes), without delaying bare Esc ("\x1b").
  const partialMatch = withoutComplete.match(/\x1b\[(?:<[0-9;]*)?$/);
  if (partialMatch) {
    return {
      clean: withoutComplete.slice(0, partialMatch.index),
      carry: partialMatch[0],
      wheelDelta,
    };
  }

  void TRAILING_SGR_PREFIX;
  return { clean: withoutComplete, carry: "", wheelDelta };
}

type WheelListener = (delta: number) => void;
const wheelListeners = new Set<WheelListener>();

export function onMouseWheel(listener: WheelListener): () => void {
  wheelListeners.add(listener);
  return () => {
    wheelListeners.delete(listener);
  };
}

/**
 * Wraps `process.stdin` in a PassThrough stream that intercepts and strips all
 * SGR mouse events before Ink ever sees them, preventing `[<64;...M` artifacts
 * in the InputBox while delivering smooth trackpad/wheel scroll events.
 */
export function createMouseFilteredStdin(
  source: NodeJS.ReadStream = process.stdin,
): NodeJS.ReadStream {
  const pass = new PassThrough();
  let carry = "";

  const onData = (raw: Buffer | string) => {
    const str = typeof raw === "string" ? raw : raw.toString("utf8");
    const { clean, carry: nextCarry, wheelDelta } = stripSgrMouseEvents(str, carry);
    carry = nextCarry;
    if (wheelDelta !== 0) {
      for (const fn of wheelListeners) fn(wheelDelta);
    }
    if (clean.length > 0) {
      pass.write(clean);
    }
  };

  source.on("data", onData);
  source.on("end", () => pass.end());

  // Proxy TTY & stream lifecycle methods Ink expects on its stdin stream.
  const proxy = pass as unknown as NodeJS.ReadStream;
  Object.defineProperty(proxy, "isTTY", { get: () => source.isTTY });
  Object.defineProperty(proxy, "isRaw", { get: () => source.isRaw });
  proxy.setRawMode = (mode: boolean) => {
    if (typeof source.setRawMode === "function") source.setRawMode(mode);
    return proxy;
  };
  proxy.ref = () => {
    source.ref();
    return proxy;
  };
  proxy.unref = () => {
    source.unref();
    return proxy;
  };
  const origResume = pass.resume.bind(pass);
  proxy.resume = () => {
    source.resume();
    origResume();
    return proxy;
  };
  const origPause = pass.pause.bind(pass);
  proxy.pause = () => {
    source.pause();
    origPause();
    return proxy;
  };

  return proxy;
}
