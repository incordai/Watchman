import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  close: vi.fn(),
  frames: [] as Array<(record: Record<string, unknown>) => void>,
  killChild: vi.fn(),
  request: vi.fn(),
  resolveBinary: vi.fn(),
  setHarnessModels: vi.fn(),
  spawnChild: vi.fn(),
  unwatchChild: vi.fn(),
  watchChild: vi.fn(),
  writeChild: vi.fn(),
}));

vi.mock("../../core/child", () => ({
  killChild: mocks.killChild,
  resolveOmpBinary: mocks.resolveBinary,
  resolvePiBinary: mocks.resolveBinary,
  spawnChild: mocks.spawnChild,
  unwatchChild: mocks.unwatchChild,
  watchChild: mocks.watchChild,
  writeChild: mocks.writeChild,
}));

vi.mock("../../../../platform/tauri/fs", () => ({
  homeDir: vi.fn(async () => "/home/test"),
}));

vi.mock("../../../../features/sessions/model/models", () => ({
  setHarnessModels: mocks.setHarnessModels,
}));

vi.mock("./piClient", () => ({
  PiRpc: class {
    pushLine = vi.fn();
    request = mocks.request;
    close = mocks.close;

    constructor(
      _sessionId: string,
      onFrame: (record: Record<string, unknown>) => void,
    ) {
      mocks.frames.push(onFrame);
    }
  },
}));

import { refreshOmpCatalog, refreshPiCatalog } from "./piCatalog";

describe("Pi model catalog probe", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.frames.length = 0;
    mocks.resolveBinary.mockResolvedValue({ path: "/fake/pi" });
    mocks.spawnChild.mockResolvedValue(undefined);
    mocks.killChild.mockResolvedValue(undefined);
    mocks.writeChild.mockResolvedValue(undefined);
  });

  it("loads extensions, so models from extension-registered providers are listed", async () => {
    mocks.request.mockResolvedValue({ data: { models: [] } });
    await refreshPiCatalog();
    const args = mocks.spawnChild.mock.calls[0]![2] as string[];
    expect(args).toContain("--no-session");
    expect(args).not.toContain("--no-extensions");
    expect(mocks.killChild).toHaveBeenCalledWith("watchman-pi-probe");
  });

  it("loads extensions for omp too, so an extension-provided default model is listed", async () => {
    mocks.request.mockResolvedValue({
      data: { models: [{ provider: "ext", id: "custom", name: "Custom" }] },
    });
    await refreshOmpCatalog();
    expect(mocks.spawnChild).toHaveBeenCalledWith(
      "watchman-omp-probe",
      "/fake/pi",
      ["--mode", "rpc", "--no-session"],
      "/home/test",
      undefined,
      "omp",
    );
    expect(mocks.setHarnessModels).toHaveBeenCalledWith("omp", [
      expect.objectContaining({ id: "omp:ext/custom" }),
    ]);
  });

  it("denies an extension dialog so it cannot hold the probe until the timeout", async () => {
    let answer!: (value: unknown) => void;
    mocks.request.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const run = refreshPiCatalog();
    await vi.waitFor(() => expect(mocks.frames).toHaveLength(1));

    mocks.frames[0]!({ type: "extension_ui_request", id: "ui-1", method: "confirm", title: "Trust?" });
    // A notification needs no answer and gets none.
    mocks.frames[0]!({ type: "extension_ui_request", id: "ui-2", method: "notify", message: "hi" });

    await vi.waitFor(() => expect(mocks.writeChild).toHaveBeenCalledOnce());
    expect(mocks.writeChild).toHaveBeenCalledWith(
      "watchman-pi-probe",
      JSON.stringify({ type: "extension_ui_response", id: "ui-1", cancelled: true }),
    );
    answer({ data: { models: [] } });
    await run;
  });
});
