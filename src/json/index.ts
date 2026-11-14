export { healJson, type JsonHealResult } from "./heal.js";

import { healJson, type JsonHealResult } from "./heal.js";

export class JsonStreamParser<T = unknown> {
  #buffer = "";
  #state: JsonHealResult<T> = { healed: "", value: undefined, isComplete: true };

  push(chunk: string): JsonHealResult<T> {
    if (chunk.length > 0) this.#buffer += chunk;
    this.#state = healJson<T>(this.#buffer);
    return this.#state;
  }

  flush(): JsonHealResult<T> {
    return this.push("");
  }

  reset(): void {
    this.#buffer = "";
    this.#state = { healed: "", value: undefined, isComplete: true };
  }

  getState(): JsonHealResult<T> {
    return this.#state;
  }

  get buffer(): string {
    return this.#buffer;
  }
}

export function createJsonTransformStream<T = unknown>(): TransformStream<string, JsonHealResult<T>> {
  const parser = new JsonStreamParser<T>();
  return new TransformStream({
    transform: (chunk, controller) => controller.enqueue(parser.push(chunk)),
    flush: (controller) => controller.enqueue(parser.flush()),
  });
}
