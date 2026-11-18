// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  ADD_TO_CHAT_EVENT,
  acknowledgeQuoteRequest,
  appendSelectionQuote,
  composerSeedForAddToChat,
  consumeQuoteRequest,
  imagePathsToAttach,
  isMarkdownBlockquotePosition,
  requestAddToChat,
  textWithImagePaths,
  type AddToChatRequest,
  type QuoteRequest,
} from "./quoteDraft";

describe("appendSelectionQuote", () => {
  it("formats a multiline selection and leaves room for a reply", () => {
    expect(appendSelectionQuote("", " line one\r\nline two ")).toBe(
      "> line one\n> line two\n\n",
    );
  });

  it("preserves intentional blank lines inside a quote", () => {
    expect(appendSelectionQuote("", "one\n\ntwo")).toBe("> one\n>\n> two\n\n");
  });

  it.each([
    ["draft", "draft\n\n> quote\n\n"],
    ["draft\n", "draft\n\n> quote\n\n"],
    ["draft\n\n", "draft\n\n> quote\n\n"],
  ])("separates an existing draft %#", (draft, expected) => {
    expect(appendSelectionQuote(draft, "quote")).toBe(expected);
  });

  it("ignores whitespace-only selections", () => {
    expect(appendSelectionQuote("draft", "  \n ")).toBe("draft");
  });
});

describe("composerSeedForAddToChat", () => {
  it("preserves the requested insertion mode for a new composer", () => {
    expect(composerSeedForAddToChat("selected")).toBe("> selected\n\n");
    expect(composerSeedForAddToChat("Comment", "plain")).toBe("Comment\n\n");
  });
});

describe("isMarkdownBlockquotePosition", () => {
  it("recognizes tokens after nested quote markers", () => {
    const text = "plain /one\n> /two\n  >> @file";
    expect(isMarkdownBlockquotePosition(text, text.indexOf("/one"))).toBe(
      false,
    );
    expect(isMarkdownBlockquotePosition(text, text.indexOf("/two"))).toBe(true);
    expect(isMarkdownBlockquotePosition(text, text.indexOf("@file"))).toBe(
      true,
    );
  });
});

describe("consumeQuoteRequest", () => {
  const request: QuoteRequest = { id: 1, text: "selected" };

  it("consumes a request once", () => {
    expect(consumeQuoteRequest("draft", null, request)).toEqual({
      draft: "draft\n\n> selected\n\n",
      consumedId: 1,
      changed: true,
    });
    expect(consumeQuoteRequest("draft", 1, request)).toEqual({
      draft: "draft",
      consumedId: 1,
      changed: false,
    });
  });

  it("accepts a new id even when the text is identical", () => {
    expect(
      consumeQuoteRequest("", 1, { id: 2, text: "selected" }),
    ).toMatchObject({ consumedId: 2, changed: true });
  });

  it("inserts plain text without quoting", () => {
    expect(
      consumeQuoteRequest("draft", null, {
        id: 3,
        text: "Note: Auth\n\nUse a cookie.",
        mode: "plain",
      }),
    ).toEqual({
      draft: "draft\n\nNote: Auth\n\nUse a cookie.\n\n",
      consumedId: 3,
      changed: true,
    });
  });
});

describe("acknowledgeQuoteRequest", () => {
  it("clears only the request that was acknowledged", () => {
    const current: QuoteRequest = { id: 2, text: "newer" };
    expect(acknowledgeQuoteRequest(current, 2)).toBeUndefined();
    expect(acknowledgeQuoteRequest(current, 1)).toBe(current);
  });
});

/*
 * The owner's pick in Watchman Browser goes to the chat with a picture of the
 * element, attached beside the text (the owner, 2026-11-12).
 */
describe("a picture that goes with an add-to-chat request", () => {
  it("rides the event beside the text, and is left off when there is none", () => {
    const heard: AddToChatRequest[] = [];
    const listen = (event: Event) => heard.push((event as CustomEvent<AddToChatRequest>).detail);
    window.addEventListener(ADD_TO_CHAT_EVENT, listen);
    try {
      requestAddToChat("the pick", "plain", ["/cache/pick-0.png"]);
      requestAddToChat("text only", "plain");
    } finally {
      window.removeEventListener(ADD_TO_CHAT_EVENT, listen);
    }
    expect(heard).toEqual([
      { text: "the pick", mode: "plain", imagePaths: ["/cache/pick-0.png"] },
      { text: "text only", mode: "plain" },
    ]);
  });

  it("is attached once, by the composer that takes the request", () => {
    const request: QuoteRequest = { id: 4, text: "the pick", mode: "plain", imagePaths: ["/cache/pick-0.png", " ", "/cache/pick-0.png"] };
    expect(imagePathsToAttach(null, request)).toEqual(["/cache/pick-0.png"]);
    expect(imagePathsToAttach(3, request)).toEqual(["/cache/pick-0.png"]);
    // Its effect runs again when its inputs change: the same request attaches nothing more.
    expect(imagePathsToAttach(4, request)).toEqual([]);
    expect(imagePathsToAttach(null, { id: 5, text: "no picture" })).toEqual([]);
    expect(imagePathsToAttach(null, undefined)).toEqual([]);
  });

  it("is named by its path in the text of a new chat, which cannot hold an attachment yet", () => {
    expect(textWithImagePaths("the pick", ["/cache/pick-0.png"])).toBe(
      "the pick\n\nPicture of it, to open: /cache/pick-0.png",
    );
    expect(textWithImagePaths("the pick", [])).toBe("the pick");
    expect(textWithImagePaths("the pick", undefined)).toBe("the pick");
  });
});
