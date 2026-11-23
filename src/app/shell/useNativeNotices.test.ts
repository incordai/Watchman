// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: vi.fn() }));

import { showsField } from "./useNativeNotices";

// THE OWNER'S MAC, 2026-11-22: a decision card moved the web page aside every time. Every card floats over the Browser now;
// only a card showing a field to type in stays in the window. Fails if a card with buttons alone keeps the stack in the
// window, or one that shows a field does not.
describe("showsField", () => {
  const stack = (html: string) => {
    const div = document.createElement("div");
    div.innerHTML = html;
    return div;
  };

  it("lets a card of buttons float, the yes and no of a decision included", () => {
    expect(showsField(stack('<div data-notice><button>Yes</button><button>No</button></div>'))).toBe(false);
    expect(showsField(stack('<div data-notice><input type="hidden" value="x"><button>Allow</button></div>'))).toBe(false);
    expect(showsField(stack('<div data-notice><div hidden><input aria-label="answer"></div><button>Yes</button></div>'))).toBe(false);
  });

  it("keeps a card that shows a field to type in where typing works", () => {
    expect(showsField(stack('<div data-notice><input aria-label="Your answer to the proxy"></div>'))).toBe(true);
    expect(showsField(stack('<div data-notice><input type="password" aria-label="Your PIN"></div>'))).toBe(true);
    expect(showsField(stack("<div data-notice><textarea></textarea></div>"))).toBe(true);
  });
});
