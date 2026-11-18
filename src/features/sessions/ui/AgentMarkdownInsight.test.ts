// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentMarkdown } from "./AgentMarkdown";
import { parseInsightBlocks, readInsightBlock } from "./insightBlocks";

// The rulers exactly as Claude Code writes them.
const OPEN = "`★ Insight ─────────────────────────────────────`";
const CLOSE = "`─────────────────────────────────────────────────`";

function render(text: string, streaming?: boolean) {
  return renderToStaticMarkup(createElement(AgentMarkdown, { text, streaming }));
}

function cards(markup: string) {
  return markup.match(/<aside class="insight-card"[^>]*>/g) ?? [];
}

/** The card's body markup, between the header and the end of the card. */
function cardBody(markup: string) {
  return markup.match(/<div class="insight-card-body">([\s\S]*)<\/div><\/aside>/)?.[1] ?? "";
}

function plainText(markup: string) {
  return markup.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}

describe("AgentMarkdown insight card", () => {
  it("renders a complete insight block as a closed card with its body as Markdown", () => {
    const markup = render(
      [OPEN, "- **Old calls** behave the same.", "- Removing too many removes the line.", CLOSE].join("\n"),
    );

    expect(cards(markup)).toHaveLength(1);
    expect(markup).toContain('data-insight="closed"');
    expect(markup).toMatch(/class="insight-card-header"[^>]*>[\s\S]*<span>Insight<\/span>/);
    const body = cardBody(markup);
    expect(body).toContain('data-streamdown="unordered-list"');
    expect(body).toContain('data-streamdown="strong">Old calls</span>');
    expect(plainText(body)).toBe("Old calls behave the same. Removing too many removes the line.");
    expect(markup).not.toContain("─");
    expect(markup).not.toContain("★");
  });

  it("renders a streaming block with no closing line as an open card, without dashes", () => {
    for (const text of [
      `${OPEN}\n- point one\n- poi`,
      `${OPEN}\n- point one\n- point two\n\``,
      `${OPEN}\n- point one\n- point two\n\`──────`,
      "`★ Insight ──────────",
      OPEN,
    ]) {
      const markup = render(text, true);
      expect(cards(markup), text).toHaveLength(1);
      expect(markup, text).not.toContain("─");
      expect(markup, text).not.toContain("★");
    }

    const open = render(`Before.\n\n${OPEN}\n- point one\n- poi`, true);
    expect(open).toContain('data-insight="open"');
    expect(open).toContain("data-filling");
    expect(plainText(cardBody(open))).toBe("point one poi");
    expect(open.indexOf("Before.")).toBeLessThan(open.indexOf("<aside"));
  });

  it("leaves the text before and after the block exactly as it renders alone", () => {
    const before = "Here is the **change** and [why](https://example.com):";
    const after = "Next I run `npm test` and check `src/cart.js:25`.";
    const markup = render([before, "", OPEN, "- point one", CLOSE, "", after].join("\n"));
    const beforeAlone = render(before).match(/<p[\s\S]*<\/p>/)![0];
    const afterAlone = render(after).match(/<p[\s\S]*<\/p>/)![0];

    expect(cards(markup)).toHaveLength(1);
    expect(plainText(cardBody(markup))).toBe("point one");
    expect(markup).not.toContain("─");
    expect(markup).toContain(beforeAlone);
    expect(markup).toContain(afterAlone);
    expect(markup.indexOf(beforeAlone)).toBeLessThan(markup.indexOf("<aside"));
    expect(markup.indexOf(afterAlone)).toBeGreaterThan(markup.indexOf("</aside>"));
  });

  it("ends the card at its closing line even when that line is glued to the next paragraph", () => {
    const markup = render([OPEN, "A thought.", "", "- point", "", CLOSE, "After text."].join("\n"));

    expect(cards(markup)).toHaveLength(1);
    expect(markup.indexOf("After text.")).toBeGreaterThan(markup.indexOf("</aside>"));
    expect(markup).not.toContain("─");
  });

  it("leaves ordinary inline code and code blocks alone", () => {
    const inline = "Run `npm test`, then open `src/cart.js:25`. A `★ Insight ───` chip mid-sentence stays code.";
    const markup = render(inline);
    expect(cards(markup)).toHaveLength(0);
    expect(markup).toContain('<code dir="ltr"');
    expect(markup).toContain("★ Insight ───</code>");

    const fenced = ["```text", OPEN, "- quoted, not an aside", CLOSE, "```"].join("\n");
    const fencedMarkup = render(fenced);
    expect(cards(fencedMarkup)).toHaveLength(0);
    expect(fencedMarkup).toContain('class="markdown-code-shell"');
  });
});

describe("parseInsightBlocks", () => {
  it("joins the aside into one block and loses no text", () => {
    const text = ["Intro.", "", OPEN, "- one", "- two", CLOSE, "", "After."].join("\n");
    const blocks = parseInsightBlocks(text);

    expect(blocks.join("")).toBe(text);
    const insights = blocks.filter((block) => readInsightBlock(block));
    expect(insights).toEqual([`${OPEN}\n- one\n- two\n${CLOSE}`]);
    expect(readInsightBlock(insights[0])).toEqual({ body: "- one\n- two", closed: true });
  });

  it("keeps a fence inside the aside whole, and a ruler inside it from closing the card", () => {
    const text = [OPEN, "```text", CLOSE, "```", "- point", CLOSE, "After."].join("\n");
    const blocks = parseInsightBlocks(text);

    expect(blocks.join("")).toBe(text);
    expect(readInsightBlock(blocks[0])).toEqual({
      body: ["```text", CLOSE, "```", "- point"].join("\n"),
      closed: true,
    });
    expect(blocks.slice(1).join("")).toBe("After.");
  });
});
