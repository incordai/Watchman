// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  generateLogoParticles,
  resolveParticleLogoKind,
  type ParticleLogoKind,
} from "./modelParticleShapes";
import { WatchmanEmptyStage } from "./WatchmanEmptyStage";

describe("resolveParticleLogoKind", () => {
  it("maps every major AI provider and harness to its dedicated particle logo", () => {
    expect(resolveParticleLogoKind({ harness: "claude", model: "claude-opus-4-6" })).toBe("claude");
    expect(resolveParticleLogoKind({ harness: "codex", model: "gpt-5.4" })).toBe("openai");
    expect(resolveParticleLogoKind({ harness: "antigravity", model: "gemini-4-neon-high" })).toBe("gemini");
    expect(resolveParticleLogoKind({ harness: "manthan", model: "xai/grok-4" })).toBe("grok");
    expect(resolveParticleLogoKind({ harness: "copilot", model: "github-copilot" })).toBe("copilot");
    expect(resolveParticleLogoKind({ harness: "incode", model: "auto" })).toBe("cube");
    expect(resolveParticleLogoKind({ harness: "local", model: "incord-mini" })).toBe("watchman");
    expect(resolveParticleLogoKind({ model: "veo-3", provider: "google" })).toBe("gemini");
    expect(resolveParticleLogoKind({ model: "sora-2", provider: "openai" })).toBe("openai");
  });
});

describe("generateLogoParticles", () => {
  const kinds: readonly ParticleLogoKind[] = [
    "claude",
    "openai",
    "gemini",
    "grok",
    "copilot",
    "cube",
    "watchman",
  ];

  it("generates finite normalized particles for every logo shape in dark and light themes", () => {
    for (const kind of kinds) {
      for (const light of [false, true]) {
        const pts = generateLogoParticles(kind, 120, 1.25, light);
        expect(pts).toHaveLength(120);
        for (const p of pts) {
          expect(Number.isFinite(p.x)).toBe(true);
          expect(Number.isFinite(p.y)).toBe(true);
          expect(p.alpha).toBeGreaterThanOrEqual(0);
          expect(p.alpha).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});

describe("WatchmanEmptyStage", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("renders the dotted Watchman wordmark and model particle logo without brand-name text", async () => {
    await act(async () =>
      root.render(
        createElement(WatchmanEmptyStage, {
          harness: "claude",
          model: "claude-opus-4-6",
          compact: true,
        }),
      ),
    );
    const stage = host.querySelector("[data-watchman-empty-stage]");
    expect(stage).not.toBeNull();
    expect(stage?.getAttribute("data-particle-logo-kind")).toBe("claude");
    expect(host.querySelector("[data-watchman-dotted-wordmark]")).not.toBeNull();
    expect(host.querySelector('[data-model-particle-logo="claude"]')).not.toBeNull();
    // Never renders brand-name text beside the animated logo
    expect(stage?.textContent?.trim()).toBe("");
  });
});
