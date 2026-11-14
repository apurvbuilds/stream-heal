import { describe, expect, it } from "vitest";
import { createJsonTransformStream, healJson, JsonStreamParser } from "../src/json/index.js";

function assertParses(healed: string): unknown {
  expect(() => JSON.parse(healed)).not.toThrow();
  return JSON.parse(healed);
}

describe("healJson", () => {
  it("returns an empty result for an empty buffer", () => {
    expect(healJson("")).toEqual({ healed: "", value: undefined, isComplete: true });
  });

  it("parses complete documents without repairs", () => {
    const samples = ['{"a":1}', "[1,2,3]", '"hi"', "true", "false", "null", "0", "-12.5", "1e-2"];
    for (const sample of samples) {
      const result = healJson(sample);
      expect(result.isComplete).toBe(true);
      expect(result.healed).toBe(sample);
      expect(result.value).toEqual(JSON.parse(sample));
    }
  });

  it("closes open strings", () => {
    const result = healJson('"hello');
    expect(result.healed).toBe('"hello"');
    expect(result.value).toBe("hello");
    expect(result.isComplete).toBe(false);
  });

  it("drops a dangling escape before closing the string", () => {
    const result = healJson('"hello \\');
    expect(() => JSON.parse(result.healed)).not.toThrow();
    expect(result.value).toBe("hello ");
  });

  it("keeps a completed escape and closes the string", () => {
    const result = healJson('"hello \\n');
    expect(result.value).toBe("hello \n");
    expect(result.healed).toBe('"hello \\n"');
  });

  it("preserves escaped quotes inside an open string", () => {
    const result = healJson('{"a":"say \\"hi');
    expect(result.value).toEqual({ a: 'say "hi' });
  });

  it("completes unambiguous literals", () => {
    expect(healJson("t").value).toBe(true);
    expect(healJson("tr").value).toBe(true);
    expect(healJson("tru").value).toBe(true);
    expect(healJson("true").value).toBe(true);
    expect(healJson("true").isComplete).toBe(true);

    expect(healJson("f").value).toBe(false);
    expect(healJson("fa").value).toBe(false);
    expect(healJson("fal").value).toBe(false);
    expect(healJson("fals").value).toBe(false);

    expect(healJson("n").value).toBe(null);
    expect(healJson("nu").value).toBe(null);
    expect(healJson("nul").value).toBe(null);
    expect(healJson("null").isComplete).toBe(true);
  });

  it("heals trailing decimals and a lone minus", () => {
    expect(healJson("12.").value).toBe(12);
    expect(healJson("12.").healed).toBe("12.0");
    expect(healJson("-").value).toBe(0);
    expect(healJson("-12").value).toBe(-12);
    expect(healJson("-12").isComplete).toBe(true);
  });

  it("strips trailing commas", () => {
    expect(healJson("[1, 2,")).toMatchObject({ value: [1, 2] });
    expect(healJson('{"a": 1,')).toMatchObject({ value: { a: 1 } });
    expect(assertParses(healJson("[1, 2,]").healed)).toEqual([1, 2]);
  });

  it("drops dangling keys whose values have not started", () => {
    expect(healJson('{"a": 1, "b').value).toEqual({ a: 1 });
    expect(healJson('{"a": 1, "b"').value).toEqual({ a: 1 });
    expect(healJson('{"a": 1, "b":').value).toEqual({ a: 1 });
    expect(healJson('{"a": 1, "b": ').value).toEqual({ a: 1 });
  });

  it("keeps a key once its value has started", () => {
    expect(healJson('{"a": 1, "b": "he').value).toEqual({ a: 1, b: "he" });
    expect(healJson('{"a": 1, "b": [').value).toEqual({ a: 1, b: [] });
    expect(healJson('{"a": 1, "b": {').value).toEqual({ a: 1, b: {} });
    expect(healJson('{"a": 1, "b": t').value).toEqual({ a: 1, b: true });
    expect(healJson('{"a": 1, "b": -').value).toEqual({ a: 1, b: 0 });
  });

  it("closes nested containers in reverse order", () => {
    const result = healJson('{"a":[{"b":[1');
    expect(result.value).toEqual({ a: [{ b: [1] }] });
    expect(result.healed.endsWith("]}]}")).toBe(true);
  });

  it("never throws on adversarial fragments", () => {
    const fragments = [
      "",
      " ",
      "{",
      "[",
      '"',
      "\\",
      "-",
      ".",
      "1e",
      "1e+",
      "1e-",
      '{"',
      '{"}',
      '{"a"',
      '{"a":',
      '{"a":}',
      "[,",
      "[1,,2",
      '"\\u12',
      '"\\u0041',
      "tru",
      "falsey",
      '{"k":"a\\"b',
      '{"nested":{"x":[1,2,{"y":"z"',
    ];
    for (const fragment of fragments) {
      const result = healJson(fragment);
      if (result.healed.length === 0) {
        expect(result.value).toBeUndefined();
        continue;
      }
      expect(() => JSON.parse(result.healed)).not.toThrow();
      expect(result.value).toEqual(JSON.parse(result.healed));
    }
  });
});

describe("JsonStreamParser", () => {
  it("heals across chunks and resets", () => {
    const parser = new JsonStreamParser<{ a: number; b?: string }>();
    expect(parser.push('{"a":').value).toEqual({});
    expect(parser.push(" 1, ").value).toEqual({ a: 1 });
    expect(parser.push('"b": "h').value).toEqual({ a: 1, b: "h" });
    expect(parser.push('i"}').isComplete).toBe(true);
    expect(parser.getState().value).toEqual({ a: 1, b: "hi" });
    parser.reset();
    expect(parser.getState()).toEqual({ healed: "", value: undefined, isComplete: true });
  });

  it("survives single-character fuzzing of a nested document", () => {
    const doc = '{"user":"ada","ok":true,"tags":["a","b"],"n":12.5,"nest":{"k":null}}';
    const parser = new JsonStreamParser();
    for (const ch of doc) {
      const result = parser.push(ch);
      if (result.healed.length > 0) {
        expect(() => JSON.parse(result.healed)).not.toThrow();
        expect(result.value).toEqual(JSON.parse(result.healed));
      }
    }
    expect(parser.flush().isComplete).toBe(true);
    expect(parser.getState().value).toEqual(JSON.parse(doc));
  });

  it("exposes a transform stream", async () => {
    const stream = createJsonTransformStream();
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    const chunks = ['{"a":', "1", "}"];
    const writes = (async () => {
      for (const chunk of chunks) await writer.write(chunk);
      await writer.close();
    })();
    const values: unknown[] = [];
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      if (next.value.healed.length > 0) {
        expect(() => JSON.parse(next.value.healed)).not.toThrow();
      }
      values.push(next.value.value);
    }
    await writes;
    expect(values.at(-1)).toEqual({ a: 1 });
  });
});
