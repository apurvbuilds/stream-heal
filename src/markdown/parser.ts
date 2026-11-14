import { healJson } from "../json/heal.js";
import { parseInlines, renderInline } from "./inline.js";
import type { BlockNode, InlineNode, ListItem, MarkdownHealState, NodeStatus, StreamHealOptions } from "./types.js";

interface Opts {
  customTags: string[];
  parseEmbeddedJson: boolean;
  autoPadTables: boolean;
}

/** Incremental Markdown parser. Completed blocks keep their object identity. */
export class MarkdownStreamParser {
  readonly #opt: Opts;
  #buf = "";
  #blocks: BlockNode[] = [];
  #pending = "";
  #healed = "";

  constructor(options: StreamHealOptions = {}) {
    this.#opt = {
      customTags: options.customTags ?? [],
      parseEmbeddedJson: options.parseEmbeddedJson ?? true,
      autoPadTables: options.autoPadTables ?? true,
    };
  }

  push(chunk: string): MarkdownHealState {
    if (chunk.length > 0) this.#buf += chunk;
    this.#rebuild();
    return this.getState();
  }

  flush(): MarkdownHealState {
    this.#rebuild(true);
    return this.getState();
  }

  reset(): void {
    this.#buf = "";
    this.#blocks = [];
    this.#pending = "";
    this.#healed = "";
  }

  getState(): MarkdownHealState {
    return { healed: this.#healed, ast: this.#blocks, pendingBuffer: this.#pending };
  }

  get buffer(): string {
    return this.#buf;
  }

  #rebuild(flush = false): void {
    const visible = flush ? this.#buf : holdTail(this.#buf, this.#opt.customTags);
    this.#pending = flush ? "" : this.#buf.slice(visible.length);
    const source = flush ? closeLinks(visible) : visible;
    const lines = source.length === 0 ? [] : source.split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "" && source.endsWith("\n")) lines.pop();

    const built: BlockNode[] = [];
    let i = 0;
    let n = 0;
    const id = (): string => `block-${n++}`;
    const status = (closed: boolean): NodeStatus => (closed || flush ? "complete" : "streaming");

    while (i < lines.length) {
      const line = lines[i] ?? "";
      if (!line.trim()) {
        i++;
        continue;
      }
      const fence = /^(```+|~~~+)([^\s`]*)?\s*$/.exec(line);
      if (fence && (fence[1]?.length ?? 0) >= 3) {
        const mark = fence[1] ?? "```";
        const read = takeUntil(lines, i + 1, (row) => row.trim() === mark);
        const code = read.body.join("\n");
        const lang = fence[2] ?? "";
        const node: BlockNode = { id: id(), type: "code", lang, code, status: status(read.closed), version: 1 };
        if (this.#opt.parseEmbeddedJson && /^(json|jsonc)\b/i.test(lang) && code) {
          const healed = healJson(code);
          if (healed.healed) {
            node.healedJson = healed.healed;
            node.parsedJson = healed.value;
          }
        }
        built.push(node);
        i = read.next;
        continue;
      }
      const tag = openTag(line, this.#opt.customTags);
      if (tag) {
        const closer = "</" + tag.name + ">";
        let content = "";
        let closed = tag.self;
        let j = i + 1;
        const at = tag.rest.indexOf(closer);
        if (!tag.self && at >= 0) {
          content = tag.rest.slice(0, at);
          closed = true;
        } else if (!tag.self) {
          const read = takeUntil(lines, i + 1, (row) => row.includes(closer), tag.rest);
          content = read.body.join("\n").replace(/^\n/, "");
          if (read.closed) content = content.slice(0, content.lastIndexOf(closer));
          closed = read.closed;
          j = read.next;
        }
        const nested = new MarkdownStreamParser(this.#opt);
        nested.push(content);
        if (closed) nested.flush();
        built.push({
          id: id(),
          type: "customTag",
          tagName: tag.name,
          attributes: tag.attrs,
          content,
          children: nested.getState().ast,
          status: status(closed),
          version: 1,
        });
        i = j;
        continue;
      }
      if (/^(?:---|___|\*\*\*)\s*$/.test(line)) {
        built.push({ id: id(), type: "thematicBreak", status: "complete", version: 1 });
        i++;
        continue;
      }
      const heading = /^(#{1,6})(?:\s+(.*))?$/.exec(line);
      if (heading?.[1]) {
        const text = heading[2] ?? "";
        built.push({
          id: id(),
          type: "heading",
          depth: heading[1].length as 1 | 2 | 3 | 4 | 5 | 6,
          children: parseInlines(text),
          raw: text,
          status: i === lines.length - 1 && !source.endsWith("\n") && !flush ? "streaming" : "complete",
          version: 1,
        });
        i++;
        continue;
      }
      if (line.includes("|") && isSep(lines[i + 1] ?? "")) {
        const headers = cells(line);
        const read = takeUntil(lines, i + 2, (row) => !row.trim() || !row.includes("|"));
        const pad = (row: string[]): InlineNode[][] => {
          const parsed = row.map(parseInlines);
          if (this.#opt.autoPadTables) while (parsed.length < headers.length) parsed.push([]);
          return parsed;
        };
        built.push({
          id: id(),
          type: "table",
          columnCount: headers.length,
          headers: headers.map(parseInlines),
          rows: read.body.map(cells).map(pad),
          status: status(read.closed),
          version: 1,
        });
        i = read.next;
        continue;
      }
      if (LIST.test(line)) {
        const ordered = /^\s*\d/.test(line);
        const items: string[] = [];
        let j = i;
        while (j < lines.length && LIST.test(lines[j] ?? "") && ordered === /^\s*\d/.test(lines[j] ?? "")) {
          items.push((lines[j] ?? "").replace(LIST, ""));
          j++;
        }
        const closed = j < lines.length;
        const listItems: ListItem[] = items.map((item, index) => ({
          id: "i" + n + "-" + index,
          status: closed || index < items.length - 1 ? "complete" : "streaming",
          children: parseInlines(item),
        }));
        built.push({ id: id(), type: "list", ordered, items: listItems, status: status(closed), version: 1 });
        i = j;
        continue;
      }
      if (line.startsWith(">")) {
        const read = takeUntil(lines, i, (row) => !row.startsWith(">"));
        const raw = read.body.map((row) => row.replace(/^>\s?/, "")).join("\n");
        built.push({
          id: id(),
          type: "blockquote",
          children: [{ id: id() + "q", type: "paragraph", children: parseInlines(raw), raw, status: "complete", version: 1 }],
          raw,
          status: status(read.closed),
          version: 1,
        });
        i = read.next;
        continue;
      }

      const parts = [line];
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        const row = lines[j] ?? "";
        if (
          row.length === 0 ||
          /^(```+|~~~+)/.test(row) ||
          /^(#{1,6})(?:\s|$)/.test(row) ||
          /^(?:---|\*\*\*|___)\s*$/.test(row) ||
          /^\s*(?:[-*+]|\d+[.)])\s+/.test(row) ||
          /^>\s?/.test(row) ||
          (row.includes("|") && j + 1 < lines.length && isSep(lines[j + 1] ?? ""))
        ) {
          closed = true;
          break;
        }
        parts.push(row);
        j++;
      }
      const text = parts.join("\n");
      built.push({
        id: id(),
        type: "paragraph",
        children: parseInlines(text),
        raw: text,
        status: status(closed),
        version: 1,
      });
      i = j;
    }

    this.#blocks = reuse(this.#blocks, built);
    this.#healed = built
      .map((block) => renderBlock(block, this.#opt))
      .filter((part) => part.length > 0)
      .join("\n\n");
  }
}

const LIST = /^\s*(?:[-*+]|\d+[.)])\s+/;

function takeUntil(
  lines: string[],
  start: number,
  stop: (row: string) => boolean,
  first?: string,
): { body: string[]; next: number; closed: boolean } {
  const body = first === undefined ? [] : [first];
  let j = start;
  while (j < lines.length && !stop(lines[j] ?? "")) body.push(lines[j++] ?? "");
  const closed = j < lines.length;
  if (closed && first === undefined && stop(lines[j] ?? "") && (lines[j] ?? "").trim().startsWith("`")) j++;
  if (closed && first !== undefined && (lines[j] ?? "").includes("</")) j++;
  return { body, next: closed ? j : lines.length, closed };
}

function reuse(prev: BlockNode[], next: BlockNode[]): BlockNode[] {
  const out: BlockNode[] = [];
  for (let i = 0; i < next.length; i++) {
    const fresh = next[i]!;
    const old = prev[i];
    if (old && old.id === fresh.id && old.type === fresh.type && (old.status === "complete" || sig(old) === sig(fresh))) {
      out.push(old);
      continue;
    }
    if (old && old.id === fresh.id) fresh.version = old.version + 1;
    out.push(fresh);
  }
  return out;
}

function sig(node: BlockNode): string {
  if (node.type === "paragraph" || node.type === "heading" || node.type === "blockquote") return node.status + node.raw;
  if (node.type === "code") return node.status + node.lang + node.code + (node.healedJson ?? "");
  if (node.type === "customTag") return node.status + node.tagName + node.content;
  if (node.type === "list") return node.status + String(node.items.length);
  if (node.type === "table") return node.status + node.columnCount + ":" + node.rows.length;
  return node.status;
}

function cells(line: string): string[] {
  let raw = line.trim();
  if (raw.startsWith("|")) raw = raw.slice(1);
  if (raw.endsWith("|")) raw = raw.slice(0, -1);
  return raw.length === 0 ? [] : raw.split("|").map((cell) => cell.trim());
}

function isSep(line: string): boolean {
  const row = cells(line);
  return row.length > 0 && row.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function openTag(
  line: string,
  tags: string[],
): { name: string; attrs: Record<string, string>; self: boolean; rest: string } | null {
  if (tags.length === 0 || line[0] !== "<") return null;
  const m = /^<([A-Za-z][\w-]*)([^>]*)>(.*)$/.exec(line);
  if (!m || !m[1] || !tags.includes(m[1])) return null;
  return { name: m[1], attrs: readAttrs((m[2] ?? "").replace(/\/\s*$/, "")), self: /\/\s*$/.test(m[2] ?? ""), rest: m[3] ?? "" };
}

function readAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) if (m[1]) attrs[m[1]] = m[2] ?? "";
  return attrs;
}

function holdTail(input: string, tags: string[]): string {
  if (!input) return input;
  const linkAt = unclosedLink(input);
  if (linkAt >= 0) return input.slice(0, linkAt);
  const at = input.lastIndexOf("\n") + 1;
  const last = input.slice(at);
  if ((/^`{3,}[\w-]*$/.test(last) || /^`{1,2}$/.test(last)) && !fenceOpen(input.slice(0, at))) return input.slice(0, at);
  const lt = input.lastIndexOf("<");
  if (lt >= 0 && tags.length) {
    const tail = input.slice(lt);
    const name = tail.replace(/^<\/?/, "");
    if (!tail.includes(">") && !tail.includes("\n") && (tail === "<" || tags.some((tag) => tag.startsWith(name) || name.startsWith(tag)))) return input.slice(0, lt);
  }
  for (const mark of ["***", "**", "~~", "*", "_", "~"]) if (last.endsWith(mark)) return input.slice(0, -mark.length);
  if (last.endsWith("`") && !evenTicks(last)) return input.slice(0, -tickRun(last));
  return input;
}

function unclosedLink(input: string): number {
  let code = false;
  let open = -1;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch === "`") {
      code = !code;
      continue;
    }
    if (code) continue;
    if (ch === "[") open = i > 0 && input[i - 1] === "!" ? i - 1 : i;
    else if (ch === "]" && open >= 0) {
      if (input[i + 1] === "(") {
        const end = input.indexOf(")", i + 2);
        if (end < 0) return open;
        open = -1;
        i = end;
      } else if (input[i + 1] === undefined) return open;
      else open = -1;
    }
  }
  return open;
}

function closeLinks(input: string): string {
  const at = unclosedLink(input);
  if (at < 0) return input;
  const rest = input.slice(at);
  const bracket = rest.indexOf("]");
  if (bracket < 0) {
    const bang = rest.startsWith("!");
    const label = rest.slice(bang ? 2 : 1);
    return input.slice(0, at) + (bang ? "!" : "") + `[${label}]()`;
  }
  if (!rest.slice(bracket).includes(")")) return input + ")";
  return input;
}

function fenceOpen(before: string): boolean {
  return (before.match(/^`{3,}.*$/gm)?.length ?? 0) % 2 === 1;
}

function evenTicks(line: string): boolean {
  let n = 0;
  for (const ch of line) if (ch === "`") n++;
  return n > 0 && n % 2 === 0;
}

function tickRun(line: string): number {
  let n = 0;
  for (let i = line.length - 1; i >= 0 && line[i] === "`"; i--) n++;
  return n;
}

function renderBlock(block: BlockNode, opt: Opts): string {
  switch (block.type) {
    case "paragraph":
      return renderInline(block.children);
    case "heading":
      return "#".repeat(block.depth) + " " + renderInline(block.children);
    case "code":
      return "```" + block.lang + "\n" + (block.healedJson ?? block.code) + "\n```";
    case "thematicBreak":
      return "---";
    case "list":
      return block.items.map((item, index) => (block.ordered ? index + 1 + ". " : "- ") + renderInline(item.children)).join("\n");
    case "table": {
      const cell = (nodes: InlineNode[]): string => renderInline(nodes);
      const rows = block.rows.map((row) => {
        const padded = row.slice();
        while (opt.autoPadTables && padded.length < block.columnCount) padded.push([]);
        return "| " + padded.map(cell).join(" | ") + " |";
      });
      return ["| " + block.headers.map(cell).join(" | ") + " |", "| " + "--- | ".repeat(block.columnCount).trimEnd(), ...rows].join("\n");
    }
    case "blockquote":
      return "> " + block.raw.replace(/\n/g, "\n> ");
    case "customTag": {
      const attrs = Object.entries(block.attributes).map(([k, v]) => " " + k + '="' + v + '"').join("");
      const inner = block.children.length > 0 ? block.children.map((child) => renderBlock(child, opt)).join("\n\n") : block.content;
      return "<" + block.tagName + attrs + ">" + inner + "</" + block.tagName + ">";
    }
  }
}

export function healMarkdown(input: string, options: StreamHealOptions = {}): MarkdownHealState {
  const parser = new MarkdownStreamParser(options);
  parser.push(input);
  return parser.flush();
}

export function createMarkdownTransformStream(options: StreamHealOptions = {}): TransformStream<string, MarkdownHealState> {
  const parser = new MarkdownStreamParser(options);
  return new TransformStream({
    transform(chunk, controller) {
      controller.enqueue(parser.push(chunk));
    },
    flush(controller) {
      controller.enqueue(parser.flush());
    },
  });
}
