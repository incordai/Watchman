// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { markWebClient, resetWebMode } from "../../../platform/web/mode";
import { SettingsView } from "./SettingsView";
import { settingsSectionsByGroup } from "../model/settings";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => undefined),
  convertFileSrc: (path: string) => path,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
    label: "main",
  }),
}));

describe("mobile Settings smoke", () => {
  afterEach(() => {
    resetWebMode();
    vi.unstubAllGlobals();
  });

  it("renders every phone-visible Settings section when iOS Safari APIs are missing/undefined", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    markWebClient();
    Object.defineProperty(window, "speechSynthesis", { value: undefined, configurable: true });
    vi.mocked(invoke).mockImplementation(async () => undefined);

    const sections = settingsSectionsByGroup("phone").flatMap((g) => g.sections.map((s) => s.id));
    const failures: string[] = [];

    for (const section of sections) {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () => {
          root.render(
            createElement(SettingsView, {
              section,
              cwd: "/repo",
              sessions: [],
              onClose: vi.fn(),
              onSelectSection: vi.fn(),
              onOpenSession: vi.fn(),
              onArchiveSession: vi.fn(),
              onDeleteSession: vi.fn(),
              onOpenWhatsNew: vi.fn(),
            }),
          );
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 20));
        });
      } catch (err) {
        failures.push(`${section}: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    }

    expect(failures).toEqual([]);
  });
});
