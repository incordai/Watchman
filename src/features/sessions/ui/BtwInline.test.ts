// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { BtwThread } from "../model/session";
import { BtwInline } from "./BtwInline";

const thread = (over: Partial<BtwThread> = {}): BtwThread => ({
  id: "t1",
  sourceEndBlockId: "b9",
  createdAt: 1,
  updatedAt: 2,
  status: "ready",
  messages: [
    { id: "m1", role: "user", text: "what are you changing in the router", createdAt: 1 },
    { id: "m2", role: "assistant", text: "Only **the retry path**.", createdAt: 2 },
  ],
  ...over,
});

// The owner, 2026-10-25: side questions vanished when the hands-free sheet
// closed. They are saved on the turn; the chat now shows them under it.
it("shows a turn's side question and its answer in the chat", () => {
  const html = renderToStaticMarkup(createElement(BtwInline, { threads: [thread()] }));
  expect(html).toContain("data-btw-inline");
  expect(html).toContain("By the way");
  expect(html).toContain("what are you changing in the router");
  expect(html).toContain("the retry path");
});

it("says a side question is still being answered, and shows nothing for an empty one", () => {
  const running = renderToStaticMarkup(
    createElement(BtwInline, { threads: [thread({ status: "running", messages: [thread().messages[0]] })] }),
  );
  expect(running).toContain("Answering…");
  expect(renderToStaticMarkup(createElement(BtwInline, { threads: [thread({ messages: [] })] }))).toBe("");
});
