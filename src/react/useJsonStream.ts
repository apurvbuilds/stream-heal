import { useCallback, useEffect, useRef, useState } from "react";
import { JsonStreamParser, type JsonHealResult } from "../json/index.js";

export interface UseJsonStreamOptions {
  /** Coalesce pushes onto the next animation frame. Default true. */
  batch?: boolean;
}

export interface UseJsonStream<T> {
  state: JsonHealResult<T>;
  push: (chunk: string) => void;
  flush: () => void;
  reset: () => void;
  consumeReadableStream: (stream: ReadableStream<string>) => Promise<void>;
}

const EMPTY: JsonHealResult<unknown> = { healed: "", value: undefined, isComplete: true };

export function useJsonStream<T = unknown>(options: UseJsonStreamOptions = {}): UseJsonStream<T> {
  const batch = options.batch !== false;
  const parserRef = useRef<JsonStreamParser<T> | null>(null);
  if (parserRef.current === null) parserRef.current = new JsonStreamParser<T>();
  const [state, setState] = useState<JsonHealResult<T>>(EMPTY as JsonHealResult<T>);
  const frame = useRef<number | null>(null);

  const publish = useCallback(() => {
    const parser = parserRef.current;
    if (!parser) return;
    setState(parser.getState());
  }, []);

  const schedule = useCallback(() => {
    if (!batch || typeof requestAnimationFrame !== "function") {
      publish();
      return;
    }
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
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
    setState(EMPTY as JsonHealResult<T>);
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
