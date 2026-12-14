// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { markWebClient, resetWebMode } from "../../../platform/web/mode";
import { Group, Row } from "../ui/settingsControls";
import {
  PHONE_HIDDEN_SETTINGS,
  SETTINGS_INDEX,
  SETTINGS_SECTIONS,
  isSettingShown,
  isSettingsSectionShown,
  loadSettingsSection,
  searchSettings,
  settingsSectionsByGroup,
  settingsSurface,
  shownSettingsSection,
} from "./settings";

// The phone shows only the settings that work there (the owner, 2026-10-27):
// one list in `settings.ts`, read by the menu, search, and `Group`/`Row`.

const DESKTOP_ONLY_SECTIONS = [
  "keybindings",
  "account",
];

const sectionIds = (surface: "desktop" | "phone") =>
  settingsSectionsByGroup(surface).flatMap((group) => group.sections.map((section) => section.id));

afterEach(() => {
  resetWebMode();
  vi.unstubAllGlobals();
});

describe("settings on the phone", () => {
  it("reads the surface from the web client", () => {
    expect(settingsSurface()).toBe("desktop");
    markWebClient();
    expect(settingsSurface()).toBe("phone");
  });

  it("leaves the computer's own pages out of the phone's menu, and keeps them on the desktop", () => {
    const phone = sectionIds("phone");
    for (const id of DESKTOP_ONLY_SECTIONS) expect(phone).not.toContain(id);
    expect(phone).toEqual(
      expect.arrayContaining([
        "general",
        "profile",
        "dna",
        "appearance",
        "phones",
        "permissions",
        "agents",
        "chat",
        "design",
        "research",
        "voice",
        "local-models",
        "providers",
        "skills",
        "plugins",
        "guards",
        "rules",
        "services",
        "project-sites",
        "project-secrets",
        "connectors",
        "inbox",
      ]),
    );
    expect(new Set(sectionIds("desktop"))).toEqual(new Set(SETTINGS_SECTIONS.map((section) => section.id)));
  });

  it("hides desktop-only rows on the phone only", () => {
    for (const id of ["autostart", "close-to-tray", "minimize-to-bar", "sidebar-opacity", "chat-background"]) {
      expect(isSettingShown(id, "phone"), id).toBe(false);
      expect(isSettingShown(id, "desktop"), id).toBe(true);
    }
    expect(isSettingShown("theme", "phone")).toBe(true);
    expect(isSettingShown("pet", "phone")).toBe(true);
    expect(isSettingShown("social", "phone")).toBe(true);
  });

  it("names only real rows and cards, inside pages the phone shows", () => {
    // Rows only one platform draws (quick composer on macOS, the tray and the
    // floating bar on Windows) are indexed only there; their Row is in the page.
    const page = [
      "src/features/settings/ui/SettingsView.tsx",
      "src/features/settings/ui/SettingsGeneralPage.tsx",
      "src/features/settings/ui/SettingsAppearancePage.tsx",
      "src/features/settings/ui/SettingsChatPage.tsx",
    ]
      .map((file) => readFileSync(join(process.cwd(), file), "utf8"))
      .join("\n");
    for (const id of Object.keys(PHONE_HIDDEN_SETTINGS)) {
      expect(page, id).toContain(`id="${id}"`);
      const entry = SETTINGS_INDEX.find((item) => item.id === id);
      if (entry) expect(isSettingsSectionShown(entry.section, "phone"), id).toBe(true);
    }
  });

  it("finds nothing the phone leaves out", () => {
    expect(searchSettings("start with your computer", 8, "desktop")).not.toEqual([]);
    expect(searchSettings("start with your computer", 8, "phone")).toEqual([]);
    expect(searchSettings("keybindings", 8, "phone")).toEqual([]);
    expect(searchSettings("theme", 8, "phone").length).toBeGreaterThan(0);
  });

  it("draws no Row or Group for a hidden id in the web client, and both on the desktop", () => {
    const row = () => renderToStaticMarkup(createElement(Row, { id: "autostart", label: "Start with your computer" }));
    const card = () =>
      renderToStaticMarkup(createElement(Group, { id: "translucency", title: "Translucency" }, "rows"));
    const kept = () => renderToStaticMarkup(createElement(Row, { id: "theme", label: "Theme" }));
    expect(row()).toContain("Start with your computer");
    expect(card()).toContain("Translucency");
    markWebClient();
    expect(row()).toBe("");
    expect(card()).toBe("");
    expect(kept()).toContain("Theme");
  });

  it("opens General for a page the phone leaves out", () => {
    vi.stubGlobal("localStorage", { getItem: () => "keybindings", setItem: () => undefined });
    expect(loadSettingsSection("phone")).toBe("general");
    expect(loadSettingsSection("desktop")).toBe("keybindings");
    expect(shownSettingsSection("account", "phone")).toBe("general");
    expect(shownSettingsSection("plugins", "phone")).toBe("plugins");
    expect(shownSettingsSection("project-sites", "phone")).toBe("project-sites");
    expect(shownSettingsSection("providers", "phone")).toBe("providers");
    expect(shownSettingsSection("appearance", "phone")).toBe("appearance");
  });
});
