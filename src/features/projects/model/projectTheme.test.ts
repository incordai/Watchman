// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveAccentColor, saveThemeHue, saveThemeSaturation } from "../../settings/model/appearance";
import { applyProjectTheme, loadProjectTheme, saveProjectTheme } from "./projectTheme";
import { useProjectTheme } from "../hooks/useProjectTheme";
import { ProjectThemeDialog } from "../ui/ProjectThemeDialog";

/*
 * A project's own theme colours: painted on the document while that project
 * is open (the same CSS variables Settings › Appearance sets), the app's
 * colours everywhere else, and set live from the project menu's dialog.
 */

const css = (name: string) => document.documentElement.style.getPropertyValue(name);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  document.documentElement.removeAttribute("style");
  // The app's own colours (Settings › Appearance).
  saveAccentColor("#112233");
  saveThemeHue(30);
  saveThemeSaturation(10);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("a project's theme colours", () => {
  it("paint while the project is open and give way to the app's elsewhere", () => {
    saveProjectTheme("/work/alpha", { accent: "#ff8800", hue: 200, saturation: 60 });
    applyProjectTheme("/work/alpha");
    expect(css("--user-accent-color")).toBe("#ff8800");
    expect(css("--theme-hue")).toBe("200");
    expect(css("--theme-saturation")).toBe("60%");

    applyProjectTheme("/work/beta");
    expect(css("--user-accent-color")).toBe("#112233");
    expect(css("--theme-hue")).toBe("30");
    expect(css("--theme-saturation")).toBe("10%");
  });

  it("are cleared by Use app colours and ignore bad stored values", () => {
    saveProjectTheme("/work/alpha", { accent: "#ff8800", hue: 200, saturation: 60 });
    saveProjectTheme("/work/alpha", null);
    expect(loadProjectTheme("/work/alpha")).toBeNull();
    localStorage.setItem("watchman:project-themes", JSON.stringify({ "/work/gamma": { accent: "red", hue: 999 } }));
    expect(loadProjectTheme("/work/gamma")).toEqual({ accent: null, hue: 360, saturation: 10 });
  });

  it("change live from the dialog while the project is open, and go back with Use app colours", async () => {
    function Open() {
      useProjectTheme("/work/alpha");
      return createElement(ProjectThemeDialog, { project: "/work/alpha", name: "alpha", onClose: () => {} });
    }
    await act(async () => root.render(createElement(Open)));
    expect(css("--theme-hue")).toBe("30");

    const hue = document.querySelector<HTMLInputElement>('input[aria-label="Hue"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(hue, "210");
      hue.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(css("--theme-hue")).toBe("210");
    expect(loadProjectTheme("/work/alpha")?.hue).toBe(210);

    const reset = [...document.querySelectorAll("button")].find((b) => b.textContent === "Use app colours")!;
    await act(async () => reset.click());
    expect(loadProjectTheme("/work/alpha")).toBeNull();
    expect(css("--theme-hue")).toBe("30");
  });
});
