// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom

import { act, createRef, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { textSettings } from "../../integrations/harness/providers/claude/claudeText";
import { chatHttpServers } from "../chat/model/chatServers";
import {
  buildStudioParamsPayload,
  defaultStudioParams,
  DESIGN_CATEGORIES,
} from "./model/designCatalog";
import {
  describeStudioError,
  planStudioPrompt,
  pollStudioJob,
  resolveStudioUrl,
  submitStudioGenerate,
} from "./model/studioApi";
import { DesignComposerBar } from "./ui/DesignComposerBar";
import { DesignSidebar } from "./ui/DesignSidebar";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => null),
  isTauri: () => false,
}));

const engineJsonMock = vi.fn();
vi.mock("../memory/model/memoryEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../memory/model/memoryEngine")>();
  return {
    ...actual,
    engineJson: (...args: unknown[]) => engineJsonMock(...args),
  };
});

let mountedRoot: Root | null = null;
let mountedHost: HTMLDivElement | null = null;

function mount(ui: ReactElement): HTMLDivElement {
  mountedHost = document.createElement("div");
  document.body.appendChild(mountedHost);
  mountedRoot = createRoot(mountedHost);
  act(() => {
    mountedRoot!.render(ui);
  });
  return mountedHost;
}

function clickButtonWithText(container: HTMLElement, text: string): void {
  const btn = Array.from(container.querySelectorAll("button")).find((b) =>
    b.textContent?.includes(text),
  );
  if (!btn) throw new Error(`Button containing "${text}" not found`);
  act(() => {
    btn.click();
  });
}

afterEach(() => {
  if (mountedRoot) {
    act(() => {
      mountedRoot!.unmount();
    });
    mountedRoot = null;
  }
  if (mountedHost) {
    mountedHost.remove();
    mountedHost = null;
  }
  vi.clearAllMocks();
  localStorage.clear();
});

describe("Design Studio catalog and MCP harness wiring", () => {
  it("exposes Image, Video, and Other main categories with all 10 studio sub-types", () => {
    expect(DESIGN_CATEGORIES.map((c) => c.id)).toEqual(["image", "video", "other"]);
    expect(DESIGN_CATEGORIES[0]!.subTypes.map((s) => s.id)).toEqual([
      "mascot",
      "create-image",
      "character",
      "influencer",
      "edit-image",
    ]);
    expect(DESIGN_CATEGORIES[1]!.subTypes.map((s) => s.id)).toEqual(["cinematic", "marketing", "viral"]);
    expect(DESIGN_CATEGORIES[2]!.subTypes.map((s) => s.id)).toEqual(["3d", "audio"]);
  });

  it("mounts the dedicated studio MCP server across Chat/Design harness providers", () => {
    expect(chatHttpServers(false, [], false).studio).toBeUndefined();
    expect(chatHttpServers(false, [], true).studio).toContain("/v1/memory/studio/mcp");

    const claudeCfg = textSettings("default", undefined, "plan", false, false, [], false, true, null, true);
    expect(claudeCfg.allowedTools).toContain("mcp__studio__*");
    expect(claudeCfg.mcpServers?.studio).toEqual({
      type: "http",
      url: expect.stringContaining("/v1/memory/studio/mcp"),
    });
    expect(claudeCfg.permissionMode).toBeUndefined();
  });
});

describe("DesignSidebar inline 3-category tree", () => {
  it("expands Image, Video, and Other inline in the same panel and switches sub-types", () => {
    const onSelectSubType = vi.fn();
    const host = mount(
      <DesignSidebar
        ref={createRef()}
        chats={[{ id: "wdesign-1", title: "Fox Mascot Chat", updatedAt: Date.now() }]}
        activeChatId={null}
        onNewChat={vi.fn()}
        onOpenChat={vi.fn()}
        onRenameChat={vi.fn()}
        onDeleteChat={vi.fn()}
        activeSubType="mascot"
        onSelectSubType={onSelectSubType}
        assets={[]}
        activeAssetId={null}
        onSelectAsset={vi.fn()}
        onDeleteAsset={vi.fn()}
        threadSubTypes={{ "wdesign-1": "mascot" }}
      />,
    );

    expect(host.textContent).toContain("Mascot");
    expect(host.textContent).toContain("Create Image");
    expect(host.textContent).toContain("Fox Mascot Chat");

    clickButtonWithText(host, "Video");
    expect(host.textContent).toContain("Cinematic");
    expect(host.textContent).toContain("Marketing Ad");

    clickButtonWithText(host, "Cinematic");
    expect(onSelectSubType).toHaveBeenCalledWith("cinematic");

    clickButtonWithText(host, "Other");
    expect(host.textContent).toContain("3D Model");
    expect(host.textContent).toContain("Audio");
  });
});

describe("DesignComposerBar mode-specific controls", () => {
  it("renders Marketing Ad product URL, Video camera/duration, and 3D PBR controls", () => {
    const onGenerate = vi.fn();
    const host = mount(
      <DesignComposerBar
        subType="marketing"
        params={defaultStudioParams("marketing")}
        models={[]}
        references={[]}
        generating={false}
        planning={false}
        canGenerate={true}
        onChangeParams={vi.fn()}
        onChangeReferences={vi.fn()}
        onAutoDirect={vi.fn()}
        onGenerate={onGenerate}
      />,
    );

    expect(host.querySelector('input[placeholder*="product https:// URL"]')).toBeTruthy();
    expect(host.querySelector('select[aria-label="Camera motion"]')).toBeTruthy();
    expect(host.querySelector('select[aria-label="Duration"]')).toBeTruthy();

    clickButtonWithText(host, "Generate");
    expect(onGenerate).toHaveBeenCalledTimes(1);

    act(() => {
      mountedRoot!.render(
        <DesignComposerBar
          subType="3d"
          params={defaultStudioParams("3d")}
          models={[]}
          references={[]}
          generating={false}
          planning={false}
          canGenerate={true}
          onChangeParams={vi.fn()}
          onChangeReferences={vi.fn()}
          onAutoDirect={vi.fn()}
          onGenerate={onGenerate}
        />,
      );
    });
    expect(host.querySelector('select[aria-label="Polygon density"]')).toBeTruthy();
    expect(host.textContent).toContain("PBR");
  });
});

describe("studioApi wire contract and error guidance", () => {
  beforeEach(() => {
    engineJsonMock.mockReset();
  });

  it("maps 412 missing-key and 404 errors into actionable Settings › Providers guidance", () => {
    const keyGuide = describeStudioError(new Error("the service answered 412: No API key is saved for fal.ai"));
    expect(keyGuide.needsProviderKey).toBe(true);
    expect(keyGuide.message).toContain("Settings › Providers");

    const routeGuide = describeStudioError(new Error("engine answered 404"));
    expect(routeGuide.needsProviderKey).toBe(true);
    expect(resolveStudioUrl("/v1/memory/studio/files/st_1-0.glb")).toMatch(
      /^http.*\/v1\/memory\/studio\/files\/st_1-0\.glb$/,
    );
  });

  it("submits normalized Studio payloads, polls processing -> completed jobs, and reads enhancedPrompt from plan", async () => {
    engineJsonMock.mockResolvedValueOnce({
      enhancedPrompt: "Macro dolly reveal of titanium espresso machine, warm tungsten rim light",
      negativePrompt: "blurry, watermark",
      shots: [{ duration: 5, prompt: "Opening steam shot" }],
    });

    const planned = await planStudioPrompt({
      category: "video",
      subType: "marketing",
      prompt: "Espresso machine",
      params: buildStudioParamsPayload("marketing", defaultStudioParams("marketing")),
    });
    expect(planned.prompt).toContain("Macro dolly reveal");
    expect(planned.notes).toContain("Shot 1");

    engineJsonMock
      .mockResolvedValueOnce({
        jobId: "st_abc",
        status: "queued",
        provider: "fal",
        model: "fal-ai/kling-video/v3/pro/image-to-video",
      })
      .mockResolvedValueOnce({
        jobId: "st_abc",
        status: "processing",
        progress: 45,
        provider: "fal",
        model: "fal-ai/kling-video/v3/pro/image-to-video",
      })
      .mockResolvedValueOnce({
        jobId: "st_abc",
        status: "completed",
        provider: "fal",
        model: "fal-ai/kling-video/v3/pro/image-to-video",
        prompt: "Fox hero shot",
        subType: "cinematic",
        outputs: [{ kind: "video", url: "/v1/memory/studio/files/st_abc-0.mp4", mimeType: "video/mp4" }],
      });

    const sub = await submitStudioGenerate({
      category: "video",
      subType: "cinematic",
      provider: "atlas",
      model: "auto",
      prompt: "Fox hero shot",
      negativePrompt: "",
      params: { duration: "5s", cameraMotion: "push-in" },
      references: [{ slot: "character_ref", label: "Character Lock", dataUrl: "https://cdn.example/fox.png" }],
      workspace: "~",
      chatId: "wdesign-1",
    });
    expect(sub.status).toBe("queued");

    const sentBody = engineJsonMock.mock.calls[1]![1].json;
    expect(sentBody.provider).toBe("atlascloud");
    expect(sentBody.params.duration).toBe(5);
    expect(sentBody.params.camera).toBe("push-in");
    expect(sentBody.references[0]).toEqual({
      kind: "character",
      url: "https://cdn.example/fox.png",
      label: "Character Lock",
    });

    const done = await pollStudioJob("st_abc", { subType: "cinematic", intervalMs: 1 });
    expect(done.status).toBe("succeeded");
    expect(done.outputs?.[0]?.url).toContain("/v1/memory/studio/files/st_abc-0.mp4");
  });
});
