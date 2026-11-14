import { useCallback, useEffect, useRef, useState } from "react";
import {
  MarkdownStreamParser,
  type MarkdownHealState,
  type StreamHealOptions,
} from "../markdown/index.js";

export interface UseStreamHealOptions extends StreamHealOptions {
  /**
   * Coalesce `push` calls onto the next animation frame.
   * Tests pass `false` to flush synchronously.
   */
  batch?: boolean;
}

export interface UseStreamHeal {
  state: MarkdownHealState;
  push: (chunk: string) => void;
  flush: () => void;
  reset: () => void;
  consumeReadableStream: (stream: ReadableStream<string>) => Promise<void>;
}

const EMPTY: MarkdownHealState = { healed: "", ast: [], pendingBuffer: "" };

export function useStreamHeal(options: UseStreamHealOptions = {}): UseStreamHeal {
  const batch = options.batch !== false;
  const parserRef = useRef<MarkdownStreamParser | null>(null);
  if (parserRef.current === null) {
    parserRef.current = new MarkdownStreamParser(options);
  }
  const [state, setState] = useState<MarkdownHealState>(EMPTY);
  const frame = useRef<number | null>(null);
  const dirty = useRef(false);

  const publish = useCallback(() => {
    const parser = parserRef.current;
    if (!parser) return;
    setState(parser.getState());
    dirty.current = false;
  }, []);

  const schedule = useCallback(() => {
    dirty.current = true;
    if (!batch) {
      publish();
      return;
    }
    if (frame.current !== null) return;
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf !== "function") {
      publish();
      return;
    }
    frame.current = raf(() => {
      frame.current = null;
      publish();
    });
  }, [batch, publish]);

  const push = useCallback(
    (chunk: string) => {
      parserRef.current?.push(chunk);
      schedule();
    },
    [schedule],
  );

  const flush = useCallback(() => {
    parserRef.current?.flush();
    if (frame.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    publish();
  }, [publish]);

  const reset = useCallback(() => {
    parserRef.current?.reset();
    if (frame.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    setState(EMPTY);
  }, []);

  const consumeReadableStream = useCallback(
    async (stream: ReadableStream<string>) => {
      const reader = stream.getReader();
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          push(next.value);
        }
        flush();
      } finally {
        reader.releaseLock();
      }
    },
    [flush, push],
  );

  useEffect(() => {
    return () => {
      if (frame.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(frame.current);
      }
    };
  }, []);

  return { state, push, flush, reset, consumeReadableStream };
}
