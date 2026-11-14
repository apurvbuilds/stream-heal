import type { InlineNode, NodeStatus } from "./types.js";

/** Parse one line of inline Markdown. The block layer holds ambiguous tails. */
export function parseInlines(input: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let i = 0;
  let text = "";
  const flush = (): void => {
    if (text) nodes.push({ type: "text", value: text });
    text = "";
  };
  while (i < input.length) {
    const ch = input[i]!;
    const marker = ch === "*" || ch === "_" || ch === "~" ? markerAt(input, i) : null;
    const link = ch === "[" || (ch === "!" && input[i + 1] === "[") ? readLink(input, ch === "!" ? i + 1 : i, ch === "!") : null;
    if (ch === "`") {
      const close = input.indexOf("`", i + 1);
      if (close < 0) {
        text += input.slice(i);
        break;
      }
      flush();
      nodes.push({ type: "inlineCode", value: input.slice(i + 1, close), status: "complete" });
      i = close + 1;
    } else if (link) {
      flush();
      nodes.push(link.node);
      i = link.index;
    } else if (marker) {
      const close = findCloser(input, i + marker.length, marker);
      if (close < 0) {
        text += ch;
        i++;
        continue;
      }
      flush();
      const children = parseInlines(input.slice(i + marker.length, close));
      const status: NodeStatus = "complete";
      const type = marker === "~~" ? "strikethrough" : marker === "*" || marker === "_" ? "emphasis" : "strong";
      nodes.push({ type, children, status });
      i = close + marker.length;
    } else {
      text += ch;
      i++;
    }
  }
  flush();
  return nodes;
}

function markerAt(input: string, i: number): "***" | "**" | "~~" | "*" | "_" | null {
  if (input.startsWith("***", i)) return "***";
  if (input.startsWith("**", i)) return "**";
  if (input.startsWith("~~", i)) return "~~";
  if (input[i] === "*") return "*";
  if (input[i] === "_") return "_";
  return null;
}

function findCloser(input: string, from: number, marker: string): number {
  for (let j = from; j < input.length; j++) {
    if (input[j] === "`") {
      const end = input.indexOf("`", j + 1);
      if (end < 0) return -1;
      j = end;
      continue;
    }
    if (input.startsWith(marker, j)) return j;
  }
  return -1;
}

function readLink(
  input: string,
  open: number,
  image: boolean,
): { node: InlineNode; index: number } | null {
  const close = input.indexOf("]", open + 1);
  if (close < 0 || input[close + 1] !== "(") return null;
  const end = input.indexOf(")", close + 2);
  if (end < 0) return null;
  const label = input.slice(open + 1, close);
  const dest = input.slice(close + 2, end).trim();
  return image
    ? { node: { type: "image", alt: label, src: dest, status: "complete" }, index: end + 1 }
    : { node: { type: "link", text: label, href: dest, status: "complete" }, index: end + 1 };
}

const WRAP: Record<string, [string, string]> = {
  strong: ["**", "**"],
  emphasis: ["*", "*"],
  strikethrough: ["~~", "~~"],
};

export function renderInline(nodes: InlineNode[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.type === "text") out += node.value;
    else if (node.type === "inlineCode") out += "`" + node.value + "`";
    else if (node.type === "link") out += "[" + node.text + "](" + node.href + ")";
    else if (node.type === "image") out += "![" + node.alt + "](" + node.src + ")";
    else if (node.type === "softbreak") out += "\n";
    else {
      const wrap = WRAP[node.type] ?? ["", ""];
      out += wrap[0] + renderInline(node.children) + wrap[1];
    }
  }
  return out;
}
