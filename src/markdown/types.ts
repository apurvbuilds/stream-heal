export type NodeStatus = "streaming" | "complete";

export interface BaseNode {
  /** Deterministic id, stable for the lifetime of the block (`block-0`). */
  id: string;
  status: NodeStatus;
  /** Increments only when this node object is replaced. */
  version: number;
}

export type InlineNode =
  | { type: "text"; value: string }
  | { type: "strong" | "emphasis" | "strikethrough"; children: InlineNode[]; status: NodeStatus }
  | { type: "inlineCode"; value: string; status: NodeStatus }
  | { type: "link"; text: string; href: string; status: NodeStatus }
  | { type: "image"; alt: string; src: string; status: NodeStatus }
  | { type: "softbreak" };

export interface ListItem {
  id: string;
  status: NodeStatus;
  children: InlineNode[];
}

export type BlockNode = BaseNode &
  (
    | { type: "paragraph"; children: InlineNode[]; raw: string }
    | { type: "heading"; depth: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[]; raw: string }
    | {
        type: "code";
        lang: string;
        code: string;
        healedJson?: string;
        parsedJson?: unknown;
      }
    | { type: "blockquote"; children: BlockNode[]; raw: string }
    | { type: "list"; ordered: boolean; items: ListItem[] }
    | {
        type: "table";
        columnCount: number;
        headers: InlineNode[][];
        rows: InlineNode[][][];
      }
    | {
        type: "customTag";
        tagName: string;
        attributes: Record<string, string>;
        content: string;
        children: BlockNode[];
      }
    | { type: "thematicBreak" }
  );

export interface StreamHealOptions {
  /** XML-like agent tags treated as first-class blocks, e.g. `thinking`. */
  customTags?: string[];
  /** Parse ```json / ```jsonc fences with the JSON healer. Default true. */
  parseEmbeddedJson?: boolean;
  /** Pad streaming table rows to the header column count. Default true. */
  autoPadTables?: boolean;
}

export interface MarkdownHealState {
  /** Auto-closed, flicker-free Markdown string. */
  healed: string;
  /** Reference-stable incremental AST. Completed nodes keep their identity. */
  ast: BlockNode[];
  /** Ambiguous trailing syntax held back from the visible stream. */
  pendingBuffer: string;
}

export const DEFAULT_OPTIONS: Required<Pick<StreamHealOptions, "parseEmbeddedJson" | "autoPadTables">> &
  StreamHealOptions = {
  customTags: [],
  parseEmbeddedJson: true,
  autoPadTables: true,
};
