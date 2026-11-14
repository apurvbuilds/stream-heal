import { createElement, memo, useMemo, type ReactNode } from "react";
import { healMarkdown, MarkdownStreamParser } from "../markdown/index.js";
import type { BlockNode, InlineNode, StreamHealOptions } from "../markdown/types.js";

export interface StreamMarkdownComponents {
  paragraph?: (props: { node: BlockNode; children: ReactNode }) => ReactNode;
  heading?: (props: { node: Extract<BlockNode, { type: "heading" }>; children: ReactNode }) => ReactNode;
  code?: (props: { node: Extract<BlockNode, { type: "code" }> }) => ReactNode;
  customTag?: (props: { node: Extract<BlockNode, { type: "customTag" }>; children: ReactNode }) => ReactNode;
  table?: (props: { node: Extract<BlockNode, { type: "table" }> }) => ReactNode;
  blockquote?: (props: { node: Extract<BlockNode, { type: "blockquote" }>; children: ReactNode }) => ReactNode;
  list?: (props: { node: Extract<BlockNode, { type: "list" }> }) => ReactNode;
  thematicBreak?: (props: { node: Extract<BlockNode, { type: "thematicBreak" }> }) => ReactNode;
}

export interface StreamMarkdownProps extends StreamHealOptions {
  /** Full Markdown text. Incremental appends are diffed by a hidden parser. */
  content?: string;
  /** Pre-built AST. Wins over `content` when both are set. */
  ast?: BlockNode[];
  components?: StreamMarkdownComponents;
}

interface BlockProps {
  node: BlockNode;
  components?: StreamMarkdownComponents;
}

function sameBlock(prev: BlockProps, next: BlockProps): boolean {
  return prev.node === next.node || (prev.node.id === next.node.id && prev.node.version === next.node.version);
}

const BlockView = memo(function BlockView({ node, components }: BlockProps): ReactNode {
  switch (node.type) {
    case "paragraph":
      return components?.paragraph
        ? components.paragraph({ node, children: renderInline(node.children) })
        : createElement("p", { "data-block-id": node.id }, renderInline(node.children));
    case "heading": {
      const tag = `h${node.depth}` as "h1";
      return components?.heading
        ? components.heading({ node, children: renderInline(node.children) })
        : createElement(tag, { "data-block-id": node.id }, renderInline(node.children));
    }
    case "code":
      return components?.code
        ? components.code({ node })
        : createElement(
            "pre",
            { "data-block-id": node.id },
            createElement("code", { "data-lang": node.lang }, node.healedJson ?? node.code),
          );
    case "customTag":
      return components?.customTag
        ? components.customTag({
            node,
            children: node.children.map((child) =>
              createElement(BlockView, { key: child.id, node: child, components }),
            ),
          })
        : createElement(
            "section",
            { "data-tag": node.tagName, "data-block-id": node.id },
            node.children.map((child) => createElement(BlockView, { key: child.id, node: child, components })),
          );
    case "table":
      return components?.table ? components.table({ node }) : renderTable(node);
    case "blockquote":
      return components?.blockquote
        ? components.blockquote({
            node,
            children: node.children.map((child) =>
              createElement(BlockView, { key: child.id, node: child, components }),
            ),
          })
        : createElement(
            "blockquote",
            { "data-block-id": node.id },
            node.children.map((child) => createElement(BlockView, { key: child.id, node: child, components })),
          );
    case "list": {
      if (components?.list) return components.list({ node });
      const tag = node.ordered ? "ol" : "ul";
      return createElement(
        tag,
        { "data-block-id": node.id },
        node.items.map((item) => createElement("li", { key: item.id }, renderInline(item.children))),
      );
    }
    case "thematicBreak":
      return components?.thematicBreak
        ? components.thematicBreak({ node })
        : createElement("hr", { "data-block-id": node.id });
    default: {
      const _never: never = node;
      void _never;
      return null;
    }
  }
}, sameBlock);

function renderInline(nodes: InlineNode[]): ReactNode[] {
  return nodes.map((node, index) => renderInlineNode(node, index));
}

function renderInlineNode(node: InlineNode, key: number): ReactNode {
  switch (node.type) {
    case "text":
      return node.value;
    case "softbreak":
      return createElement("br", { key });
    case "strong":
      return createElement("strong", { key }, renderInline(node.children));
    case "emphasis":
      return createElement("em", { key }, renderInline(node.children));
    case "strikethrough":
      return createElement("del", { key }, renderInline(node.children));
    case "inlineCode":
      return createElement("code", { key }, node.value);
    case "link":
      return createElement("a", { key, href: node.href }, node.text);
    case "image":
      return createElement("img", { key, alt: node.alt, src: node.src });
    default: {
      const _never: never = node;
      void _never;
      return null;
    }
  }
}

function renderTable(node: Extract<BlockNode, { type: "table" }>): ReactNode {
  return createElement(
    "table",
    { "data-block-id": node.id, "data-columns": node.columnCount },
    createElement(
      "thead",
      null,
      createElement(
        "tr",
        null,
        node.headers.map((cell, index) => createElement("th", { key: index }, renderInline(cell))),
      ),
    ),
    createElement(
      "tbody",
      null,
      node.rows.map((row, rowIndex) =>
        createElement(
          "tr",
          { key: rowIndex },
          row.map((cell, cellIndex) => createElement("td", { key: cellIndex }, renderInline(cell))),
        ),
      ),
    ),
  );
}

/**
 * Memoized streaming Markdown view.
 *
 * Pass `ast` from `useStreamHeal` so completed blocks stay reference-equal and
 * `React.memo` skips them. Pass `content` when you only have the raw string;
 * the component diffs appends with its own parser.
 */
export function StreamMarkdown(props: StreamMarkdownProps): ReactNode {
  const { content, ast, components, customTags, parseEmbeddedJson, autoPadTables } = props;
  const parserRef = useMemo(() => ({ current: null as MarkdownStreamParser | null, prev: "" }), []);

  const resolved = useMemo(() => {
    if (ast) return ast;
    if (content === undefined) return [];
    if (
      parserRef.current &&
      content.startsWith(parserRef.prev) &&
      content.length >= parserRef.prev.length
    ) {
      parserRef.current.push(content.slice(parserRef.prev.length));
    } else {
      parserRef.current = new MarkdownStreamParser({ customTags, parseEmbeddedJson, autoPadTables });
      parserRef.current.push(content);
    }
    parserRef.prev = content;
    return parserRef.current.getState().ast;
  }, [ast, content, customTags, parseEmbeddedJson, autoPadTables, parserRef]);

  // `healMarkdown` keeps a one-shot path available for callers that render a
  // finished string without retaining a parser. The memoized path above is
  // what streaming UIs should hit.
  void healMarkdown;

  return createElement(
    "div",
    { "data-stream-heal": "markdown" },
    resolved.map((node) => createElement(BlockView, { key: node.id, node, components })),
  );
}

export { sameBlock };
