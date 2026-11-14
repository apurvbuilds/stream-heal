export interface JsonHealResult<T = unknown> {
  healed: string;
  value: T | undefined;
  isComplete: boolean;
}

const WS = new Set([" ", "\n", "\r", "\t"]);
const ESC: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "b", f: "f", n: "n", r: "r", t: "t" };

/** Repair a partial JSON document so `JSON.parse` accepts it. */
export function healJson<T = unknown>(input: string): JsonHealResult<T> {
  const src = input.trim();
  if (src.length === 0) return { healed: "", value: undefined, isComplete: input.trim().length === 0 };
  const out: string[] = [];
  const stack: string[] = [];
  let i = 0;
  let repaired = false;
  const n = src.length;

  const value = (): boolean => {
    while (i < n && WS.has(src[i]!)) {
      out.push(src[i]!);
      i++;
    }
    if (i >= n) {
      trimWs(out);
      return false;
    }
    const ch = src[i]!;
    if (ch === "{") return container("{", "}");
    if (ch === "[") return container("[", "]");
    if (ch === '"') return string();
    if (ch === "-" || digit(ch)) return number();
    if (ch === "t" || ch === "f" || ch === "n") return literal();
    return false;
  };

  const container = (open: string, close: string): boolean => {
    out.push(open);
    stack.push(open);
    i++;
    let expect: "k" | ":" | "v" | "," = open === "{" ? "k" : "v";
    let mark = -1;
    const drop = (): void => {
      if (mark >= 0) {
        out.length = mark;
        trimComma(out);
      }
      repaired = true;
      mark = -1;
    };
    while (i < n) {
      const ch = src[i]!;
      if (WS.has(ch)) {
        out.push(ch);
        i++;
        continue;
      }
      if (ch === close) {
        if (expect !== ",") drop();
        trimComma(out);
        out.push(close);
        stack.pop();
        i++;
        return true;
      }
      if (expect === "k") {
        if (ch !== '"' || (string(), src[i - 1] !== '"')) {
          drop();
          break;
        }
        expect = ":";
        continue;
      }
      if (expect === ":") {
        if (ch !== ":") {
          drop();
          break;
        }
        out.push(":");
        i++;
        expect = "v";
        continue;
      }
      if (expect === "v") {
        const before = out.length;
        if (!value() || out.length === before) {
          drop();
          break;
        }
        expect = ",";
        mark = -1;
        continue;
      }
      if (ch !== ",") {
        repaired = true;
        break;
      }
      out.push(",");
      mark = out.length;
      i++;
      expect = open === "{" ? "k" : "v";
    }
    if (expect !== ",") drop();
    trimComma(out);
    return true;
  };

  const string = (): boolean => {
    i++;
    let body = "";
    while (i < n) {
      const ch = src[i]!;
      if (ch === "\\") {
        const next = src[i + 1];
        if (next === undefined) {
          repaired = true;
          break;
        }
        if (next === "u") {
          const hex = src.slice(i + 2, i + 6);
          if (hex.length < 4 || !hexOk(hex)) {
            repaired = true;
            break;
          }
          body += "\\u" + hex;
          i += 6;
          continue;
        }
        body += ESC[next] !== undefined ? "\\" + next : next;
        if (ESC[next] === undefined) repaired = true;
        i += 2;
        continue;
      }
      if (ch === '"') {
        out.push(`"${body}"`);
        i++;
        return true;
      }
      if (ch === "\n" || ch === "\r" || ch.charCodeAt(0) < 32) {
        body += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
        repaired = true;
        i++;
        continue;
      }
      body += ch;
      i++;
    }
    out.push(`"${body}"`);
    repaired = true;
    return true;
  };

  const number = (): boolean => {
    const start = i;
    if (src[i] === "+") {
      repaired = true;
      i++;
    }
    if (src[i] === "-") i++;
    const digitsAt = i;
    while (i < n && digit(src[i]!)) i++;
    if (i === digitsAt) {
      out.push("0");
      repaired = true;
      return true;
    }
    if (src[i] === ".") {
      i++;
      const frac = i;
      while (i < n && digit(src[i]!)) i++;
      if (i === frac) repaired = true;
    }
    if (src[i] === "e" || src[i] === "E") {
      const mark = i;
      i++;
      if (src[i] === "+" || src[i] === "-") i++;
      const exp = i;
      while (i < n && digit(src[i]!)) i++;
      if (i === exp) {
        i = mark;
        repaired = true;
      }
    }
    let text = src.slice(start, i).replace("+", "");
    if (text.endsWith(".")) text += "0";
    out.push(text || "0");
    return true;
  };

  const literal = (): boolean => {
    const word = src[i] === "t" ? "true" : src[i] === "f" ? "false" : "null";
    let len = 0;
    while (len < word.length && src[i + len] === word[len]) len++;
    out.push(word);
    i += len;
    if (len !== word.length) repaired = true;
    return true;
  };

  if (!value()) return { healed: "", value: undefined, isComplete: false };
  trimWs(out);
  let healed = out.join("");
  for (let s = stack.length - 1; s >= 0; s--) {
    healed += stack[s] === "{" ? "}" : "]";
    repaired = true;
  }
  let parsed: T;
  try {
    parsed = JSON.parse(healed) as T;
  } catch {
    healed = src[0] === "[" ? "[]" : src[0] === "{" ? "{}" : src[0] === '"' ? '""' : "null";
    parsed = JSON.parse(healed) as T;
    repaired = true;
  }
  return { healed, value: parsed, isComplete: !repaired && src === healed };
}

function hexOk(hex: string): boolean {
  for (const ch of hex) if (!((ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F"))) return false;
  return true;
}

function digit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function trimWs(out: string[]): void {
  while (out.length > 0 && WS.has(out[out.length - 1]!)) out.pop();
}

function trimComma(out: string[]): void {
  trimWs(out);
  if (out[out.length - 1] === ",") out.pop();
  trimWs(out);
}
