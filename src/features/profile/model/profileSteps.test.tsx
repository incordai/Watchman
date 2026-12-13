// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanSpokenProfileValue, detectSpokenStepNav, PROFILE_STEPS } from "./profileSteps";

const storeProfileMock = vi.fn(async () => undefined);

vi.mock("./userProfile", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./userProfile")>();
  return {
    ...actual,
    storeProfile: storeProfileMock,
  };
});

const { ProfileCard } = await import("../ui/ProfileForm");

let host: HTMLDivElement;
let root: Root;
const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("step-by-step voice-ready ProfileCard in Chat", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    storeProfileMock.mockClear();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("cleans natural spoken voice replies for each profile step and detects spoken nav cues", () => {
    expect(cleanSpokenProfileValue("name", "Hi Uma, my name is Ravikash.")).toBe("Ravikash");
    expect(cleanSpokenProfileValue("place", "I live in Austin.")).toBe("Austin");
    expect(cleanSpokenProfileValue("country", "I'm in United States.")).toBe("United States");
    expect(cleanSpokenProfileValue("job", "I work as an AI founder.")).toBe("AI founder");
    expect(cleanSpokenProfileValue("interests", "I like chess and robotics.")).toBe("chess, robotics");
    expect(cleanSpokenProfileValue("dob", "1992-05-14")).toBe("1992-05-14");

    expect(detectSpokenStepNav("skip")).toBe("skip");
    expect(detectSpokenStepNav("next step")).toBe("next");
    expect(detectSpokenStepNav("go back")).toBe("back");
    expect(detectSpokenStepNav("done")).toBe("done");
    expect(detectSpokenStepNav("Ravikash")).toBeNull();
  });

  it("walks step-by-step (Name -> City -> Country -> ...) with ghost buttons, inline mic, and zero popup modals", async () => {
    const onSaved = vi.fn();
    const onClose = vi.fn();

    act(() =>
      root.render(createElement(ProfileCard, { onClose, onSaved })),
    );
    await settle();

    // Starts on Step 1 (Name) — compact strip, NOT all 6 fields at once!
    expect(host.querySelector("[data-profile-step-card]")?.getAttribute("data-profile-step")).toBe("name");
    expect(host.querySelectorAll("input")).toHaveLength(1);
    expect(host.textContent).toContain(`Step 1/${PROFILE_STEPS.length}`);
    expect(host.textContent).toContain("What should Uma call you?");
    expect(host.querySelector("[data-profile-step-mic]")?.className).toContain("btn-ghost");

    // Enter name and advance to Step 2 (City)
    act(() => {
      setInputValue(host.querySelector<HTMLInputElement>("[data-profile-step-input]")!, "Ravikash");
    });
    act(() => host.querySelector<HTMLButtonElement>("[data-profile-step-next]")!.click());
    await settle();

    expect(host.querySelector("[data-profile-step-card]")?.getAttribute("data-profile-step")).toBe("place");
    expect(host.querySelectorAll("input")).toHaveLength(1);

    // Enter city and advance to Step 3 (Country)
    act(() => {
      setInputValue(host.querySelector<HTMLInputElement>("[data-profile-step-input]")!, "Austin");
    });
    act(() => host.querySelector<HTMLButtonElement>("[data-profile-step-next]")!.click());
    await settle();

    expect(host.querySelector("[data-profile-step-card]")?.getAttribute("data-profile-step")).toBe("country");

    // Click Finish early once Name + City are entered -> saves cleanly!
    act(() => host.querySelector<HTMLButtonElement>("[data-profile-step-finish]")!.click());
    await settle();

    expect(storeProfileMock).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Ravikash",
        place: "Austin",
      }),
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});
