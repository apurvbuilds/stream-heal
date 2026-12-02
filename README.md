# stream-heal

Progressive Markdown and JSON parser for LLM and agentic UIs. It heals a token stream as it arrives, so a renderer never flashes broken syntax, never re-parses a finished block, and never shifts table columns mid-row.

Zero runtime dependencies. React 18 is an optional peer.

![stream-heal demo: raw Markdown on the left, healed heading, link, and a stable four-column table on the right](demo/preview.png)

The frame above is a real mid-stream render. The raw buffer still contains `**stream-heal**` and `[docs](https://example.com/guide)`. The healed side has already closed the strong text and the link, and the table header is locked at four columns before any data row arrives. Open `demo/index.html` against `dist/` and press Replay to watch the same document stream one character at a time. `?at=150` freezes the frame in the screenshot.

```ts
import { MarkdownStreamParser } from "stream-heal";
import { healJson } from "stream-heal/json";

const md = new MarkdownStreamParser({ customTags: ["thinking"] });
for (const chunk of sseChunks) {
  const { healed, ast, pendingBuffer } = md.push(chunk);
  render(ast); // completed blocks keep the same object identity
}

const partial = healJson('{"a":1,"b":"hel');
JSON.parse(partial.healed); // {"a":1,"b":"hel"}
```

## Why a stream needs a healer

Token streams arrive faster than a frame and stop in the middle of a token. A naive `markdown(buffer)` on every chunk does four expensive things:

| Failure | What the user sees | What stream-heal does |
| --- | --- | --- |
| Broken syntax flash | `` **bol ``, `[docs](https://exa` | Holds the ambiguous tail until it can close, or until `flush()` |
| Cumulative layout shift | A 4-column table row renders as 2 cells, then 4 | Pads streaming rows to the header column count |
| O(n²) re-parse | Every chunk re-tokenizes the whole document | Freezes a block when it closes. Later chunks return the same object |
| Partial JSON throws | `JSON.parse` throws on `{"a":` | Closes strings, completes `t`/`f`/`n`, drops dangling keys, closes containers |

Completed blocks stay reference-equal:

```ts
const before = parser.getState().ast;
parser.push(" more tokens");
parser.getState().ast[0] === before[0]; // true once that block is complete
```

React consumers wrap each block in `memo` and compare `node === node` or `id` + `version`, so a finished paragraph does not re-render while the tail streams.

## Install

```bash
pnpm install stream-heal
```

React is optional. Install it only if you import `stream-heal/react`.

```bash
pnpm install react
```

## Package entries

| Import | What it contains |
| --- | --- |
| `stream-heal` | `MarkdownStreamParser`, `healMarkdown`, `StreamHealParser`, `heal`, plus the JSON exports |
| `stream-heal/markdown` | Markdown parser, `healMarkdown`, `createMarkdownTransformStream` |
| `stream-heal/json` | `healJson`, `JsonStreamParser`, `createJsonTransformStream` |
| `stream-heal/react` | `useStreamHeal`, `useJsonStream`, `<StreamMarkdown />` |

Each entry is dual ESM (`.mjs`) and CJS (`.cjs`) with `.d.ts` declarations. `dependencies` is empty.

## JSON

`healJson` walks the buffer once and returns a string `JSON.parse` accepts.

```ts
import { healJson, JsonStreamParser } from "stream-heal/json";

healJson('"hello').value;          // "hello"
healJson('"hello \\').value;       // "hello "  — dangling escape is dropped
healJson("tru").value;             // true
healJson("12.").healed;            // "12.0"
healJson('{"a":1,"b":').value;     // { a: 1 }  — key dropped, value never started
healJson('{"a":1,"b":"he').value;  // { a: 1, b: "he" }
healJson('{"a":[{"b":[1').value;   // { a: [{ b: [1] }] }

const parser = new JsonStreamParser();
parser.push('{"a":');
parser.push("1}");
parser.flush().isComplete; // true
```

Healing rules:

1. Close an open string. A trailing `\` or a short `\u` sequence is dropped before the closer.
2. Complete an unambiguous literal prefix: `t`/`tr`/`tru` → `true`, `f`…`fals` → `false`, `n`…`nul` → `null`.
3. `12.` becomes `12.0`. A lone `-` becomes `0`.
4. Strip a trailing comma. Drop an object key whose value has not started (`"b"`, `"b":`, `"b": `). Keep the key once the value has started, including `"`, `{`, `[`, a digit, or a literal.
5. Close open `{` and `[` in reverse order.

`isComplete` is true only when the input needed no synthetic characters.

```ts
const stream = createJsonTransformStream();
// Writable side accepts string chunks. Readable side emits JsonHealResult.
```

## Markdown

```ts
import { MarkdownStreamParser, healMarkdown } from "stream-heal/markdown";

const parser = new MarkdownStreamParser({
  customTags: ["thinking", "artifact"],
  parseEmbeddedJson: true, // default
  autoPadTables: true,     // default
});

parser.push("# Title\n\nHello **wor");
parser.getState().pendingBuffer; // "**" is held, so the UI does not flash a raw marker

parser.push("ld**\n\n");
parser.flush();
```

`healMarkdown(input, options)` is the one-shot form: push, then flush.

### Pending tail

These trailing tokens stay in `pendingBuffer` until another chunk resolves them or `flush()` runs:

- `*`, `**`, `***`, `_`, `~`, `~~`, and an unmatched backtick
- `[`, `![`, `[text]`, `[text](url` with no closing `)`
- `<` or a prefix of a configured custom tag (`<thi` when `thinking` is configured)
- A fence opener that has not yet received its newline (` ``` ` or ` ```json `)

An incomplete link is held even after a later newline, so `[docs](https://exam` never becomes visible text. `flush()` closes it as `[docs](https://exam)`.

### Tables

Once a header and a separator row are seen, every streaming row is padded to `columnCount`.

```md
| a | b | c | d |
| --- | --- | --- | --- |
| 1 | 2
```

The AST row has length 4, and the healed string contains `| 1 | 2 |  |  |`. Columns do not jump when the next cells arrive.

### Embedded JSON

A fence whose language is `json` or `jsonc` is piped through the JSON healer. The code node carries `healedJson` and `parsedJson`. `JSON.parse(node.healedJson)` succeeds on every chunk, including the chunk that contains only `{`.

### Custom tags

```ts
const state = parser.push('<thinking mode="deep">\npartial');
// state.ast[0] is { type: "customTag", tagName: "thinking", attributes: { mode: "deep" }, status: "streaming" }
// state.healed ends with </thinking>
```

Inner content is parsed as Markdown. A closed tag is `status: "complete"` and is frozen.

### AST

Every top-level block has a stable `id` (`block-0`), a `status` of `"streaming"` or `"complete"`, and a `version` that increments only when that block's object is replaced.

```ts
type BlockNode =
  | { type: "paragraph"; children: InlineNode[]; raw: string }
  | { type: "heading"; depth: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[]; raw: string }
  | { type: "code"; lang: string; code: string; healedJson?: string; parsedJson?: unknown }
  | { type: "blockquote"; children: BlockNode[]; raw: string }
  | { type: "list"; ordered: boolean; items: { id: string; status: NodeStatus; children: InlineNode[] }[] }
  | { type: "table"; columnCount: number; headers: InlineNode[][]; rows: InlineNode[][][] }
  | { type: "customTag"; tagName: string; attributes: Record<string, string>; content: string; children: BlockNode[] }
  | { type: "thematicBreak" };
```

Inline nodes cover text, emphasis, strong, strikethrough, inline code, links, and images.

Supported block syntax is a GFM subset: ATX headings, paragraphs, fenced code, thematic breaks, lists, blockquotes, pipe tables, and configured XML-like tags. Setext headings, footnotes, and nested lists are outside this subset.

## React

```tsx
import { useStreamHeal, StreamMarkdown } from "stream-heal/react";

function Chat() {
  const { state, push, flush, consumeReadableStream } = useStreamHeal({
    customTags: ["thinking"],
    batch: true, // coalesce pushes onto the next animation frame
  });

  return <StreamMarkdown ast={state.ast} components={{ code: CodeBlock, customTag: TagBlock }} />;
}
```

`useStreamHeal` and `useJsonStream` expose `{ state, push, flush, reset, consumeReadableStream }`. With `batch: true` (the default), twenty SSE chunks in one frame produce one React update. Pass `batch: false` in tests to publish synchronously.

`<StreamMarkdown />` accepts `content` or `ast`. Each top-level block is wrapped in `React.memo` with:

```ts
(prev, next) => prev.node === next.node || (prev.node.id === next.node.id && prev.node.version === next.node.version)
```

`components` can replace `paragraph`, `heading`, `code`, `customTag`, `table`, `blockquote`, `list`, and `thematicBreak`.

## Complexity

| Operation | Cost |
| --- | --- |
| `push(chunk)` Markdown | O(tail). Finished blocks are reused by reference and are not re-lexed |
| `push(chunk)` JSON | O(buffer). One forward scan writes the healed tail. A new character can close a string, so the scan re-walks the buffer rather than storing a second token list |
| Render a finished block in React | O(1) comparator. The block component does not re-render |
| Frame batching | At most one `setState` per animation frame, regardless of chunk rate |

The JSON scan is linear in bytes received so far. It does not nest a parse inside a parse, and it does not copy a validated prefix into a second structure.

## Size

Measured with `pnpm run build && pnpm run size` (tsup, minified, ES2022):

| File | Raw | Gzip |
| --- | ---: | ---: |
| `dist/json.mjs` | 3.1 KB | 1.3 KB |
| `dist/markdown.mjs` | 11.4 KB | 4.6 KB |
| `dist/index.mjs` (markdown + embedded JSON) | 11.9 KB | 4.7 KB |

`dist/json.mjs` is under 2KB gzipped. The unified entry is under 5KB gzipped. A 4KB combined ceiling for both engines does not fit this feature set (GFM subset, table padding, custom tags, embedded JSON, reference-stable AST) without dropping behavior the tests require. The size script enforces a 5KB ceiling on `dist/index.mjs`.

## Develop

```bash
pnpm test
pnpm run build
pnpm run size
pnpm run typecheck
```

TypeScript is `strict` with `noUncheckedIndexedAccess`. The test suite covers JSON healing, single-character and random-chunk fuzzing, table column padding, reference equality of completed blocks, and a server render of `<StreamMarkdown />`.

## License

MIT
