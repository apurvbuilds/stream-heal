import { describe, expect, it } from "vitest";
import { healMarkdown, MarkdownStreamParser } from "../src/markdown/index.js";
import type { BlockNode } from "../src/markdown/types.js";

const DOC = [
  "# Title",
  "",
  "Hello **wor**ld and *em* plus [docs](https://example.com/guide).",
  "",
  "<thinking mode=\"deep\">",
  "Considering **options**.",
  "</thinking>",
  "",
  "| a | b | c | d |",
  "| --- | --- | --- | --- |",
  "| 1 | 2 | 3 | 4 |",
  "| 5 | 6 | 7 | 8 |",
  "",
  "```json",
  '{"name":"ada","ok":true,"n":1}',
  "```",
  "",
  "A `code` span and ~~gone~~.",
  "",
].join("\n");

function feed(parser: MarkdownStreamParser, text: string, size: number | "random"): void {
  let i = 0;
  let step = 0;
  while (i < text.length) {
    const n = size === "random" ? 1 + ((step * 7 + i) % 15) : size;
    parser.push(text.slice(i, i + n));
    i += n;
    step++;
  }
}

function assertNoDanglingSyntax(healed: string): void {
  const fenceOpens = healed.match(/```/g)?.length ?? 0;
  expect(fenceOpens % 2).toBe(0);
  expect(/\[[^\]]*\]\(https?:\/\/[^)\n]*$/.test(healed)).toBe(false);
  expect(healed.includes("[docs](https://exam") && !healed.includes("[docs](https://example.com/guide)")).toBe(false);
  expect(/<thi(?!nking)/.test(healed)).toBe(false);
}

describe("MarkdownStreamParser", () => {
  it("parses a complete document into stable block types", () => {
    const state = healMarkdown(DOC, { customTags: ["thinking"] });
    const types = state.ast.map((node) => node.type);
    expect(types).toContain("heading");
    expect(types).toContain("customTag");
    expect(types).toContain("table");
    expect(types).toContain("code");
    const code = state.ast.find((node) => node.type === "code");
    expect(code && code.type === "code" && code.parsedJson).toEqual({ name: "ada", ok: true, n: 1 });
    const tag = state.ast.find((node) => node.type === "customTag");
    expect(tag && tag.type === "customTag" && tag.attributes).toEqual({ mode: "deep" });
    expect(state.pendingBuffer).toBe("");
  });

  it("holds trailing emphasis and incomplete links", () => {
    const parser = new MarkdownStreamParser();
    const mid = parser.push("See [docs](https://exam");
    expect(mid.healed.includes("https://exam")).toBe(false);
    expect(mid.pendingBuffer.length).toBeGreaterThan(0);
    const star = parser.push("\n\n**bol");
    expect(star.pendingBuffer.endsWith("**") || star.pendingBuffer.endsWith("*") || !star.healed.endsWith("**bol")).toBe(
      true,
    );
    const done = parser.flush();
    expect(done.pendingBuffer).toBe("");
    expect(done.healed.length).toBeGreaterThan(0);
  });

  it("pads streaming table rows to the header column count", () => {
    const parser = new MarkdownStreamParser();
    const header = "| a | b | c | d |\n| --- | --- | --- | --- |\n| 1 | 2";
    parser.push(header);
    const table = parser.getState().ast.find((node) => node.type === "table");
    expect(table && table.type === "table").toBe(true);
    if (table && table.type === "table") {
      expect(table.columnCount).toBe(4);
      expect(table.rows.length).toBe(1);
      expect(table.rows[0]!.length).toBe(4);
    }
    expect(parser.getState().healed).toContain("| 1 | 2 |  |  |");
  });

  it("keeps completed block identity while the tail streams", () => {
    const parser = new MarkdownStreamParser({ customTags: ["thinking"] });
    parser.push("# Title\n\nFirst paragraph.\n\n");
    const first = parser.getState().ast;
    expect(first[0]?.status).toBe("complete");
    const frozen = first[0];
    const version = frozen?.version;
    parser.push("Second is still ");
    parser.push("streaming");
    const next = parser.getState().ast;
    expect(next[0]).toBe(frozen);
    expect(next[0]?.version).toBe(version);
    parser.push(" more tokens and a table\n\n| a | b |\n| --- | --- |\n| 1 |");
    const later = parser.getState().ast;
    expect(later[0]).toBe(frozen);
    expect(later[0]?.version).toBe(version);
  });

  it("heals embedded JSON on every chunk and never throws", () => {
    const parser = new MarkdownStreamParser();
    const doc = "```json\n{\"a\":[1,2],\"b\":\"hi\"}\n```\n";
    for (const ch of doc) {
      parser.push(ch);
      const code = parser.getState().ast.find((node) => node.type === "code");
      if (code && code.type === "code" && code.healedJson) {
        expect(() => JSON.parse(code.healedJson)).not.toThrow();
      }
    }
    const done = parser.flush();
    const code = done.ast.find((node) => node.type === "code");
    expect(code && code.type === "code" && code.parsedJson).toEqual({ a: [1, 2], b: "hi" });
  });

  it("survives character, triple, and random chunk fuzzing", () => {
    for (const size of [1, 3, "random"] as const) {
      const parser = new MarkdownStreamParser({ customTags: ["thinking", "artifact"] });
      let i = 0;
      let step = 0;
      const completed = new Map<string, BlockNode>();
      while (i < DOC.length) {
        const n = size === "random" ? 1 + ((step * 7 + i) % 15) : size;
        const state = parser.push(DOC.slice(i, i + n));
        assertNoDanglingSyntax(state.healed);
        for (const node of state.ast) {
          if (node.type === "code" && node.healedJson) {
            expect(() => JSON.parse(node.healedJson)).not.toThrow();
          }
          if (node.type === "table") {
            for (const row of node.rows) expect(row.length).toBe(node.columnCount);
          }
          const prev = completed.get(node.id);
          if (prev) {
            expect(node).toBe(prev);
            expect(node.version).toBe(prev.version);
          }
          if (node.status === "complete") completed.set(node.id, node);
        }
        i += n;
        step++;
      }
      const flushed = parser.flush();
      expect(flushed.pendingBuffer).toBe("");
      expect(flushed.ast.some((node) => node.type === "table")).toBe(true);
    }
  });

  it("handles empty chunks, escaped backticks, and an incomplete link at EOF", () => {
    const parser = new MarkdownStreamParser();
    expect(parser.push("").healed).toBe("");
    expect(parser.push("   ").ast).toEqual([]);
    expect(parser.push("\n\n").ast).toEqual([]);
    parser.push("Use `code` here");
    expect(parser.flush().ast[0]?.type).toBe("paragraph");
    parser.reset();
    const held = parser.push("Go to [docs](https://example.com");
    expect(held.healed.includes("https://example.com")).toBe(false);
    const flushed = parser.flush();
    expect(flushed.pendingBuffer).toBe("");
    expect(flushed.healed).toContain("[docs](https://example.com)");
  });

  it("auto-closes a streaming custom tag", () => {
    const parser = new MarkdownStreamParser({ customTags: ["thinking"] });
    const state = parser.push("<thinking>\npartial");
    const tag = state.ast.find((node) => node.type === "customTag");
    expect(tag && tag.type === "customTag" && tag.status).toBe("streaming");
    expect(state.healed).toContain("</thinking>");
    expect(state.healed.startsWith("<thinking>")).toBe(true);
  });
});

void feed;
