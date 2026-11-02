// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (..._args: unknown[]): Promise<unknown> => undefined),
  openUrl: vi.fn(async (_url: string) => undefined),
  webClient: false,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mocks.openUrl }));
vi.mock("../../../platform/web/mode", () => ({ isWebClient: () => mocks.webClient }));

import { saveOpenLinksInWatchman } from "../../settings/model/displayPrefs";
import { openLink } from "./openLink";

beforeEach(() => {
  mocks.invoke.mockReset();
  mocks.invoke.mockResolvedValue(undefined);
  mocks.openUrl.mockClear();
  mocks.webClient = false;
  localStorage.clear();
});

const browserOpens = () => mocks.invoke.mock.calls.filter(([command]) => command === "browser_open");

describe("openLink", () => {
  it("opens a web link in Watchman Browser by default", async () => {
    expect(await openLink(" https://example.com/a ")).toBe("watchman-browser");
    expect(browserOpens()).toEqual([["browser_open", { url: "https://example.com/a" }]]);
    expect(mocks.openUrl).not.toHaveBeenCalled();
  });

  it("uses the system browser when the setting is off", async () => {
    saveOpenLinksInWatchman(false);
    expect(await openLink("http://localhost:5173")).toBe("system");
    expect(mocks.openUrl).toHaveBeenCalledWith("http://localhost:5173");
    expect(browserOpens()).toEqual([]);
  });

  it("uses the system browser in the phone/web client, which has no Watchman Browser", async () => {
    mocks.webClient = true;
    expect(await openLink("https://example.com")).toBe("system");
    expect(mocks.openUrl).toHaveBeenCalledWith("https://example.com");
    expect(browserOpens()).toEqual([]);
  });

  it("falls back to the system browser when Watchman Browser refuses or fails", async () => {
    mocks.invoke.mockRejectedValueOnce("could not open the browser");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await openLink("https://example.com")).toBe("system");
    expect(mocks.openUrl).toHaveBeenCalledWith("https://example.com");
    warn.mockRestore();
  });

  it("sends mailto: to the system and opens nothing for other schemes", async () => {
    expect(await openLink("mailto:owner@example.com")).toBe("system");
    expect(mocks.openUrl).toHaveBeenCalledWith("mailto:owner@example.com");
    mocks.openUrl.mockClear();
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "https://", "notes.md"]) {
      expect(await openLink(url)).toBe("none");
    }
    expect(mocks.openUrl).not.toHaveBeenCalled();
    expect(browserOpens()).toEqual([]);
  });
});
