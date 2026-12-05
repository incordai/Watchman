// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PermissionEntry } from "../model/permissions";
import { PermissionRows, RelaunchNotice } from "./PermissionRows";

const noop = () => undefined;

function markup(entries: PermissionEntry[], busy = new Set<PermissionEntry["kind"]>()) {
  return renderToStaticMarkup(createElement(PermissionRows, { entries, busy, onAllow: noop }));
}

describe("the permission rows", () => {
  it("shows an Allow button on a permission never asked, and On on one that is granted", () => {
    const html = markup([
      { kind: "microphone", state: "not_determined", next: "prompt", note: null },
      { kind: "accessibility", state: "granted", next: "none", note: null },
    ]);
    expect(html).toContain('aria-label="Allow: Microphone"');
    expect(html).toContain(">Allow<");
    expect(html).not.toContain('aria-label="Allow: Accessibility"');
    expect(html).toContain("On");
  });

  it("names the page a refused permission opens, and says it is blocked", () => {
    const html = markup([{ kind: "automation", state: "denied", next: "open_settings", note: null }]);
    expect(html).toContain("Open Settings");
    expect(html).toContain("Blocked");
  });

  it("says a permission this system has no switch for is not needed, with no button", () => {
    const html = markup([
      {
        kind: "accessibility",
        state: "not_needed",
        next: "none",
        note: "Windows needs no permission for this. Windows of programs run as administrator stay out of reach unless Watchman itself runs as administrator.",
      },
    ]);
    expect(html).toContain("Not needed here");
    expect(html).toContain("run as administrator");
    expect(html).not.toContain("<button");
  });

  it("disables a button while its ask is up", () => {
    const html = markup(
      [{ kind: "microphone", state: "not_determined", next: "prompt", note: null }],
      new Set(["microphone"]),
    );
    expect(html).toContain("disabled");
    expect(html).toContain("Asking…");
  });

  it("says so when there is nothing to allow on this system", () => {
    expect(markup([])).toContain("Nothing on this system needs your permission.");
  });

  it("offers the relaunch with its own button", () => {
    const html = renderToStaticMarkup(createElement(RelaunchNotice, { onRelaunch: noop }));
    expect(html).toContain("Relaunch Watchman");
  });

  it("shows Required and Optional tags and renders Required permissions first", () => {
    const html = markup([
      { kind: "location", state: "not_determined", next: "prompt", note: null },
      { kind: "documents", state: "not_determined", next: "prompt", note: null },
      { kind: "screen_recording", state: "not_determined", next: "prompt", note: null },
      { kind: "microphone", state: "granted", next: "none", note: null },
    ]);
    expect(html).toContain(">Required<");
    expect(html).toContain(">Optional<");
    expect(html.indexOf('data-permission="documents"')).toBeLessThan(html.indexOf('data-permission="location"'));
    expect(html.indexOf('data-permission="microphone"')).toBeLessThan(
      html.indexOf('data-permission="screen_recording"'),
    );
  });
});
