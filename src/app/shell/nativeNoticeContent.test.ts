// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { drawNotice, projectNotices } from "./nativeNoticeContent";

it("renders only visible notice text and routes popup buttons to the original stack", () => {
  const stack = document.createElement("div");
  const group = stack.appendChild(document.createElement("div"));
  group.dataset.noticeGroup = "error";
  const visible = group.appendChild(document.createElement("article"));
  const text = visible.appendChild(document.createElement("p"));
  text.textContent = "A <script> string remains text";
  text.setAttribute("onclick", "throw new Error('unexpected')");
  const action = visible.appendChild(document.createElement("button"));
  action.textContent = "Close";
  const older = group.appendChild(document.createElement("article"));
  older.hidden = true;
  older.textContent = "Covered";

  const projection = projectNotices(stack);
  const popup = drawNotice(JSON.parse(projection.markup)) as HTMLElement;
  expect(projection.buttons).toEqual([action]);
  expect(popup.querySelector('[data-notice-group="error"]')).not.toBeNull();
  expect(popup.querySelector("button")?.dataset.noticeAction).toBe("0");
  expect(popup.textContent).toBe("A <script> string remains textClose");
  expect(popup.querySelector("script, [onclick]")).toBeNull();
});
