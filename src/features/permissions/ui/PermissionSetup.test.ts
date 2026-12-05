// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PermissionEntry } from "../model/permissions";
import { PermissionSetupDialog } from "./PermissionSetup";

const noop = () => undefined;

function renderDialog(entries: PermissionEntry[] | null) {
  return renderToStaticMarkup(
    createElement(PermissionSetupDialog, {
      entries,
      error: null,
      busy: new Set(),
      relaunchOffered: false,
      onAllow: noop,
      onEnableRequired: noop,
      onEnableAll: noop,
      onRelaunch: noop,
      onClose: noop,
    }),
  );
}

describe("PermissionSetupDialog", () => {
  it("blocks closing and requires approval while any Required permission is missing", () => {
    const html = renderDialog([
      { kind: "documents", state: "not_determined", next: "prompt", note: null },
      { kind: "microphone", state: "denied", next: "open_settings", note: null },
      { kind: "location", state: "not_determined", next: "prompt", note: null },
      { kind: "screen_recording", state: "not_determined", next: "prompt", note: null },
    ]);
    expect(html).toContain('data-required-blocked="true"');
    expect(html).not.toContain('aria-label="Close"');
    expect(html).not.toContain("Skip for now");
    expect(html).toContain("Approve required");
    expect(html).toContain("Enable all");
    expect(html).toContain("Approve all Required permissions to continue");
    expect(html).toContain("2 Required permissions still need approval");
  });

  it("unlocks Continue to Watchman once all Required permissions are granted, leaving Optional items optional", () => {
    const html = renderDialog([
      { kind: "documents", state: "granted", next: "none", note: null },
      { kind: "microphone", state: "granted", next: "none", note: null },
      { kind: "location", state: "not_determined", next: "prompt", note: null },
      { kind: "screen_recording", state: "not_determined", next: "prompt", note: null },
    ]);
    expect(html).toContain('data-required-blocked="false"');
    expect(html).toContain('aria-label="Close"');
    expect(html).toContain("Continue to Watchman");
    expect(html).toContain("Enable optional");
    expect(html).not.toContain("Approve all Required permissions to continue");
  });
});
