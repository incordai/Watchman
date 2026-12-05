// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { revealPathMock } = vi.hoisted(() => ({
  revealPathMock: vi.fn(async () => {}),
}));

vi.mock("../../platform/tauri/fs", () => ({
  revealPath: revealPathMock,
}));

import { saveMaskEmails } from "../../features/settings/model/displayPrefs";
import { FolderIconButton } from "./FolderIconButton";
import { PrivateText, SecretInput } from "./PrivateText";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  revealPathMock.mockClear();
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

describe("PrivateText", () => {
  it("masks text by default and toggles reveal/hide on click", async () => {
    await act(async () =>
      root.render(
        createElement(PrivateText, {
          value: "Shinee",
          label: "account name",
          showEye: true,
        }),
      ),
    );
    const btn = container.querySelector<HTMLButtonElement>(
      '[aria-label="Reveal account name"]',
    );
    expect(btn).not.toBeNull();
    expect(btn?.querySelector("span")?.className).toContain("blur-[5px]");

    await act(async () => btn!.click());
    const hideBtn = container.querySelector<HTMLButtonElement>(
      '[aria-label="Hide account name"]',
    );
    expect(hideBtn).not.toBeNull();
    expect(hideBtn?.querySelector("span")?.className).not.toContain("blur-[5px]");
  });

  it("hides secrets behind dots when mode is dots even if global mask is off", async () => {
    await act(async () => {
      saveMaskEmails(false);
    });
    await act(async () =>
      root.render(
        createElement(PrivateText, {
          value: "sk-live-secret-1234",
          label: "API key",
          mode: "dots",
          alwaysMask: true,
          showEye: true,
        }),
      ),
    );
    expect(container.textContent).not.toContain("sk-live-secret-1234");
    const btn = container.querySelector<HTMLButtonElement>(
      '[aria-label="Reveal API key"]',
    );
    expect(btn).not.toBeNull();

    await act(async () => btn!.click());
    expect(container.textContent).toContain("sk-live-secret-1234");
  });

  it("wraps long multi-line text inside boxes when wrap is true instead of forcing single-line truncate", async () => {
    const longValue =
      "My Queen of Heart (aka Marjorie · Wife · whatsapp · media OK), Mom (Mother · whatsapp), Dad (Father)";
    await act(async () =>
      root.render(
        createElement(PrivateText, {
          value: longValue,
          label: "Family",
          showEye: true,
          wrap: true,
        }),
      ),
    );
    const maskedSpan = container.querySelector<HTMLSpanElement>("button span");
    expect(maskedSpan?.className).toContain("whitespace-pre-wrap");
    expect(maskedSpan?.className).toContain("break-words");
    expect(maskedSpan?.className).not.toContain("truncate");

    await act(async () => {
      saveMaskEmails(false);
    });
    await act(async () =>
      root.render(
        createElement(PrivateText, {
          value: longValue,
          label: "Family",
          showEye: true,
          wrap: true,
        }),
      ),
    );
    const unmaskedSpan = container.querySelector<HTMLSpanElement>("span");
    expect(unmaskedSpan?.className).toContain("whitespace-pre-wrap");
    expect(unmaskedSpan?.className).toContain("break-words");
    expect(unmaskedSpan?.className).not.toContain("truncate");
  });
});

describe("SecretInput", () => {
  it("starts masked as password input and toggles view/hide via eye button", async () => {
    await act(async () =>
      root.render(
        createElement(SecretInput, {
          value: "secret-key",
          onChange: () => {},
          revealLabel: "API key",
        }),
      ),
    );
    const input = container.querySelector<HTMLInputElement>("input");
    const eyeBtn = container.querySelector<HTMLButtonElement>(
      '[aria-label="View API key"]',
    );
    expect(input?.type).toBe("password");
    expect(eyeBtn).not.toBeNull();

    await act(async () => eyeBtn!.click());
    expect(input?.type).toBe("text");
    expect(
      container.querySelector<HTMLButtonElement>('[aria-label="Hide API key"]'),
    ).not.toBeNull();
  });
});

describe("FolderIconButton", () => {
  it("renders only a clickable folder icon with path in tooltip and opens folder on click", async () => {
    const folder = "/Users/ravikash/Desktop/Projects/inveda";
    await act(async () =>
      root.render(createElement(FolderIconButton, { path: folder })),
    );
    expect(container.textContent?.trim()).toBe("");
    const btn = container.querySelector<HTMLButtonElement>("button");
    expect(btn?.getAttribute("title")).toBe(folder);

    await act(async () => btn!.click());
    expect(revealPathMock).toHaveBeenCalledWith(folder);
  });
});
