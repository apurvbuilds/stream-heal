import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StreamMarkdown } from "../src/react/StreamMarkdown.js";
import { healMarkdown } from "../src/markdown/index.js";

describe("StreamMarkdown", () => {
  it("renders an AST without a DOM and keeps block ids", () => {
    const state = healMarkdown("# Hi\n\nHello **there**.\n");
    const html = renderToStaticMarkup(
      createElement(StreamMarkdown, { ast: state.ast }),
    );
    expect(html).toContain("<h1");
    expect(html).toContain("<strong>");
    expect(html).toContain("data-block-id");
  });

  it("renders content strings and custom code components", () => {
    const html = renderToStaticMarkup(
      createElement(StreamMarkdown, {
        content: "```json\n{\"a\":1}\n```\n",
        components: {
          code: ({ node }) => createElement("code", { "data-json": node.healedJson ?? "" }, node.code),
        },
      }),
    );
    expect(html).toContain("data-json");
    expect(html).toContain("&quot;a&quot;:1");
  });
});
