// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { shortcutRecorderActive } from "./shortcutRecorder";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function recorder(active: boolean) {
  const input = document.createElement("input");
  if (active) input.setAttribute("data-shortcut-recorder-active", "true");
  document.body.append(input);
  return input;
}

it("reports the recorder while it is focused and recording", () => {
  recorder(true).focus();
  expect(shortcutRecorderActive()).toBe(true);
});

it("ignores a recorder that does not have focus", () => {
  recorder(true);
  recorder(false).focus();
  expect(shortcutRecorderActive()).toBe(false);
});

it("answers from the focused element without querying the page", () => {
  const query = vi.spyOn(document, "querySelector");
  recorder(true).focus();
  for (let i = 0; i < 50; i++) shortcutRecorderActive();
  expect(query).not.toHaveBeenCalled();
});
