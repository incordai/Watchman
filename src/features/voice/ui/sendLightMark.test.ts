import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SendLightMark } from "./SendLightMark";

const html = (light: "off" | "ready" | "wait" | "queued") => renderToStaticMarkup(createElement(SendLightMark, { light }));

/*
 * The ring laid over the microphone and the hands-free button (VoiceButton.tsx): the app's green
 * and red in each theme (`dark:` is the dark theme), over the button without moving it, and a
 * slow pulse only for an owner who has not asked for reduced motion (`motion-safe:`).
 */
describe("the send light over a voice button", () => {
  it("draws nothing when off", () => {
    expect(html("off")).toBe("");
  });

  it("is a still green ring when a send word sends now", () => {
    const ready = html("ready");
    expect(ready).toContain('data-send-light="ready"');
    expect(ready).toContain("ring-emerald-600");
    expect(ready).toContain("dark:ring-emerald-500");
    expect(ready).not.toContain("red");
    expect(ready).not.toContain("animate");
  });

  it("is a pulsing red ring while the AI speaks, still for reduced motion", () => {
    const wait = html("wait");
    expect(wait).toContain('data-send-light="wait"');
    expect(wait).toContain("ring-red-600");
    expect(wait).toContain("dark:ring-red-500");
    expect(wait).toContain("motion-safe:animate-pulse");
    // Every animation is behind motion-safe: reduced motion leaves the red alone, unmoving.
    expect(wait.replace(/motion-safe:animate-pulse/g, "")).not.toContain("animate");
  });

  it("adds a queued mark when a send word waits to go", () => {
    const queued = html("queued");
    expect(queued).toContain('data-send-light="queued"');
    expect(queued).toContain("ring-red-600");
    expect(queued).toContain("data-send-queued");
    expect(queued.replace(/motion-safe:animate-pulse/g, "")).not.toContain("animate");
  });

  it("lies over its button without changing its size or layout", () => {
    for (const light of ["ready", "wait", "queued"] as const) {
      const mark = html(light);
      expect(mark).toContain("absolute inset-0");
      expect(mark).toContain("pointer-events-none");
      expect(mark).toContain("rounded-[inherit]");
      expect(mark).toContain('aria-hidden="true"');
    }
  });
});
