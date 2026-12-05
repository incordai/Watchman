// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MASK_EMAILS_KEY, saveMaskEmails } from "../../features/settings/model/displayPrefs";
import { PrivateEmail } from "./PrivateEmail";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function revealButton() {
  return container.querySelector<HTMLButtonElement>(
    '[aria-label="Reveal email"]',
  );
}

it("masks a revealed email again when masking is turned off and back on", async () => {
  saveMaskEmails(true);
  await act(async () =>
    root.render(createElement(PrivateEmail, { email: "user@example.com" })),
  );
  await act(async () => revealButton()!.click());
  expect(container.querySelector('[aria-label="Hide email"]')).not.toBeNull();

  await act(async () => saveMaskEmails(false));
  expect(container.querySelector("button")).toBeNull();
  expect(container.textContent).toBe("user@example.com");

  await act(async () => saveMaskEmails(true));
  expect(container.querySelector('[aria-label="Hide email"]')).toBeNull();
  expect(revealButton()?.querySelector("span")?.className).toContain(
    "blur-[5px]",
  );
});

it("masks an email by default and follows another window toggling masking", async () => {
  saveMaskEmails(false);
  await act(async () =>
    root.render(createElement(PrivateEmail, { email: "user@example.com" })),
  );
  expect(revealButton()).toBeNull();

  await act(async () => {
    localStorage.setItem(MASK_EMAILS_KEY, "1");
    window.dispatchEvent(
      new StorageEvent("storage", { key: MASK_EMAILS_KEY }),
    );
  });

  expect(revealButton()?.querySelector("span")?.className).toContain(
    "blur-[5px]",
  );
});
