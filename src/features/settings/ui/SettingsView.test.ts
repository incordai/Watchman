// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { SettingsView } from "./SettingsView";
import { markWebClient, resetWebMode } from "../../../platform/web/mode";
import { loadErrorNotices, resetErrorNoticesForTests } from "../../notifications/model/errorNotices";
import { rememberNotificationProjects } from "../../notifications/model/notificationProjects";
import {
  SETTINGS_INDEX,
  SETTINGS_SECTIONS,
  type SettingsSectionId,
} from "../model/settings";
import {
  providerAccounts,
  saveProviderAccount,
} from "../../providers/model/providerAccounts";
import {
  clearCachedRateLimits,
  setCachedRateLimits,
} from "../../providers/model/rateLimitsCache";
import {
  HARNESSES,
  HARNESS_TITLE,
} from "../../sessions/model/session";
import { saveMaskEmails, saveShowRemainingUsage } from "../model/displayPrefs";
import { fetchProviders, setProviderHooks, type ProviderHooks } from "../../memory/model/providerHooks";
import { fetchClaudeMod } from "../../memory/model/claudeMod";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => undefined),
  convertFileSrc: (path: string) => path,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(async () => true) }));
// The Incord engine is not running under test: the agent list and Claude Code's
// connection answer what each test sets (Settings › Providers, "How agents reach Incord").
vi.mock("../../memory/model/providerHooks", async (actual) => ({
  ...(await actual<typeof import("../../memory/model/providerHooks")>()),
  fetchProviders: vi.fn(async () => []),
  setProviderHooks: vi.fn(),
}));
vi.mock("../../memory/model/claudeMod", async (actual) => ({
  ...(await actual<typeof import("../../memory/model/claudeMod")>()),
  fetchClaudeMod: vi.fn(async () => {
    throw new Error("memory engine not running");
  }),
  setClaudeDelivery: vi.fn(),
}));
vi.mock("../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: (id: string) => id === "claude" || id === "cursor",
  hasProbedHarnessAvailability: () => true,
  getHarnessAvailabilitySnapshot: () => 0,
  subscribeHarnessAvailability: () => () => {},
  probeHarnessAvailability: async () => {},
  harnessUnavailableHint: () => "",
}));

let container: HTMLDivElement;
let root: Root;
let onSelectSection: ReturnType<typeof vi.fn>;

function mockLocalStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
    clear: () => data.clear(),
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  });
}

async function render(
  section: SettingsSectionId,
  options: Partial<ComponentProps<typeof SettingsView>> = {},
) {
  await act(async () =>
    root.render(
      createElement(SettingsView, {
        section,
        cwd: "/repo",
        sessions: [],
        onClose: vi.fn(),
        onSelectSection,
        onOpenSession: vi.fn(),
        onArchiveSession: vi.fn(),
        onDeleteSession: vi.fn(),
        onOpenWhatsNew: vi.fn(),
        ...options,
      }),
    ),
  );
}

function renderedSettingIds(): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>("[data-setting-id]"),
    (node) => node.dataset.settingId!,
  );
}

async function clickTab(label: string) {
  const tab = Array.from(
    container.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
  ).find((node) => node.textContent?.trim() === label);
  expect(tab, `expected tab "${label}"`).toBeDefined();
  await act(async () => tab!.click());
}

async function collectAllTabSettingIds(): Promise<string[]> {
  const ids = new Set(renderedSettingIds());
  const firstList = container.querySelector('[role="tablist"]');
  if (!firstList) return [...ids];
  const labels = Array.from(
    firstList.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    (tab) => tab.textContent?.trim() ?? "",
  ).filter(Boolean);
  for (const label of labels) {
    await clickTab(label);
    for (const id of renderedSettingIds()) ids.add(id);
  }
  return [...ids];
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockLocalStorage();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  onSelectSection = vi.fn();
  vi.mocked(invoke).mockReset().mockResolvedValue(undefined);
  vi.mocked(fetchProviders).mockReset().mockResolvedValue([]);
  vi.mocked(setProviderHooks).mockReset();
  vi.mocked(fetchClaudeMod).mockReset().mockRejectedValue(new Error("memory engine not running"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  clearCachedRateLimits();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("settings pages", () => {
  it("keeps account emails blurred until clicked and hides them when settings reopen", async () => {
    saveMaskEmails(true);
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "provider_account_identity") {
        const { provider } = args as { provider: string };
        return { email: `${provider}@example.com`, plan: "Pro" };
      }
      return undefined;
    });
    await render("providers");

    const emails = container.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Reveal email"]',
    );
    expect(emails).toHaveLength(3);
    expect(
      [...emails].every((email) =>
        email.querySelector("span")?.className.includes("blur-[5px]"),
      ),
    ).toBe(true);
    expect(container.textContent).toContain("Pro");
    await act(async () => emails[0].click());
    expect(emails[0].getAttribute("aria-label")).toBe("Hide email");
    expect(emails[0].querySelector("span")?.className).not.toContain("blur");
    expect(emails[1].getAttribute("aria-label")).toBe("Reveal email");
    await act(async () => emails[0].click());
    expect(emails[0].getAttribute("aria-label")).toBe("Reveal email");

    await act(async () => emails[0].click());
    await render("general");
    await render("providers");
    expect(container.querySelector('[aria-label="Hide email"]')).toBeNull();
    expect(
      container.querySelectorAll('[aria-label="Reveal email"]'),
    ).toHaveLength(3);
  });

  it("shows used usage and plain emails until the options are turned on", async () => {
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "provider_account_identity"
        ? { email: "user@example.com", plan: "Pro" }
        : undefined,
    );
    setCachedRateLimits("claude", "default", {
      provider: "claude",
      session: {
        usedPercent: 23,
        windowMinutes: 300,
        resetsAt: Date.now() + 3_600_000,
      },
      weekly: null,
      monthly: null,
      resetCredits: null,
      updatedAt: Date.now(),
      error: null,
      status: "ok",
    });

    await render("providers");

    const used = container.querySelector('[aria-label="5h limit used"]');
    expect(used?.getAttribute("aria-valuenow")).toBe("23");
    expect(used?.querySelector("span")?.getAttribute("style")).toBe(
      "width: 23%;",
    );
    expect(container.textContent).toContain("user@example.com");
    expect(
      container.querySelectorAll('[aria-label="Reveal email"]').length,
    ).toBeGreaterThan(0);

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Show remaining usage"]',
        )!
        .click(),
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Mask personal data & emails"]',
        )!
        .click(),
    );

    const remaining = container.querySelector(
      '[aria-label="5h limit remaining"]',
    );
    expect(remaining?.getAttribute("aria-valuenow")).toBe("77");
    expect(container.querySelector('[aria-label="Reveal email"]')).toBeNull();
  });

  it("shows account usage bars as remaining capacity", async () => {
    saveShowRemainingUsage(true);
    setCachedRateLimits("claude", "default", {
      provider: "claude",
      session: {
        usedPercent: 23,
        windowMinutes: 300,
        resetsAt: Date.now() + 3_600_000,
      },
      weekly: null,
      monthly: null,
      resetCredits: null,
      updatedAt: Date.now(),
      error: null,
      status: "ok",
    });

    await render("providers");

    const bar = container.querySelector('[aria-label="5h limit remaining"]');
    expect(bar?.getAttribute("aria-valuenow")).toBe("77");
    expect(bar?.querySelector("span")?.getAttribute("style")).toBe(
      "width: 77%;",
    );
    expect(bar?.parentElement?.textContent).toContain("77% left");
  });

  it("shows background effect choices above scope when artwork is available", async () => {
    localStorage.setItem(
      "watchman.chatBackgroundPath",
      "/app-data/backgrounds/chat-background.png",
    );
    await render("appearance");
    await clickTab("Background");

    const effect = container.querySelector(
      "#new-thread-background-effect-dither",
    )!;
    const effectRow = effect.closest(".settings-row")!;
    const scopeRow = container
      .querySelector('[aria-label="Show background on"]')!
      .closest(".settings-row")!;
    expect(effect).not.toBeNull();
    expect(
      effectRow.compareDocumentPosition(scopeRow) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false })),
    );
    await act(async () => (effect as HTMLButtonElement).click());
    expect(localStorage.getItem("watchman.newThreadBackgroundEffect")).toBe(
      "dither",
    );
    expect(effect.getAttribute("aria-checked")).toBe("true");
    expect(effectRow.querySelector("[title]")?.getAttribute("title")).toContain(
      "Rebuilds the artwork with a dithered color palette.",
    );
  });

  it("previews and restores Haze with the existing empty-chat visibility", async () => {
    localStorage.setItem("watchman.chatBackgroundPath", "/background.png");
    localStorage.setItem("watchman.chatBackgroundEmptyOpacity", "0.4");
    await render("appearance");
    await clickTab("Background");

    const option = container.querySelector<HTMLButtonElement>(
      "#new-thread-background-effect-gradient-blur",
    )!;
    expect(option.textContent).toBe("Haze");
    await act(async () => option.click());

    const preview = container.querySelector<HTMLElement>(
      ".gradient-blur-background",
    )!;
    expect(option.getAttribute("aria-checked")).toBe("true");
    expect(preview.style.opacity).toBe("0.4");
    expect(preview.querySelectorAll("span")).toHaveLength(2);
    expect(localStorage.getItem("watchman.newThreadBackgroundEffect")).toBe(
      "gradient-blur",
    );

    await render("providers");
    await render("appearance");
    await clickTab("Background");
    expect(
      container
        .querySelector("#new-thread-background-effect-gradient-blur")
        ?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(container.querySelector(".gradient-blur-background")).not.toBeNull();
  });

  it("manages named accounts independently for each supported provider", async () => {
    saveProviderAccount({
      id: "account-work",
      provider: "codex",
      label: "Wrk",
    });
    await render("providers");

    expect(container.textContent).toContain("Claude");
    expect(container.textContent).toContain("Codex");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Rename Default account"]',
        )!
        .click(),
    );
    const defaultInput = container.querySelector<HTMLInputElement>(
      '[aria-label="Rename Claude account"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(defaultInput, "Primary");
      defaultInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[type="submit"]')!
        .click(),
    );
    expect(providerAccounts("claude")[0]?.label).toBe("Primary");

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Rename Wrk"]')!
        .click(),
    );
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Rename Codex account"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "Work");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[type="submit"]')!
        .click(),
    );
    expect(providerAccounts("codex")[1]?.label).toBe("Work");

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Remove Work"]')!
        .click(),
    );
    expect(ask).toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("provider_account_remove", {
      provider: "codex",
      accountId: "account-work",
    });
    expect(providerAccounts("codex")).toHaveLength(1);
  });

  it("adds an API key account, and leaves nothing behind when the key is refused", async () => {
    const typeInto = async (label: string, value: string) => {
      const field = container.querySelector<HTMLInputElement>(
        `[aria-label="${label}"]`,
      )!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const submit = () =>
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    let refuse = true;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "provider_account_key_set" && refuse) {
        throw new Error("Key rejected");
      }
      return undefined;
    });
    await render("providers");

    const addButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button"),
    ).filter((button) => button.textContent === "Add account");
    expect(addButtons).toHaveLength(3);
    await act(async () => addButtons[0]!.click());
    expect(submit().textContent).toBe("Sign in and add");
    expect(container.textContent).toContain(
      "Signs in through Claude in your browser",
    );
    const methods = container.querySelector(
      '[role="radiogroup"][aria-label="Claude sign-in method"]',
    )!;
    await act(async () =>
      Array.from(methods.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
        .find((radio) => radio.textContent === "API key")!
        .click(),
    );
    const key = container.querySelector<HTMLInputElement>(
      '[aria-label="Claude API key"]',
    )!;
    expect(key.type).toBe("password");
    expect(key.placeholder).toBe("Anthropic API key");
    expect(submit().textContent).toBe("Add with key");
    await typeInto("New Claude account", "Team");
    expect(submit().disabled).toBe(true);
    await typeInto("Claude API key", "sk-test");
    expect(submit().disabled).toBe(false);

    await act(async () => submit().click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    const keyNotice = loadErrorNotices().find((n) => n.key === "providers:accounts");
    expect(keyNotice?.detail || keyNotice?.say).toContain("Key rejected");
    expect(invoke).toHaveBeenCalledWith(
      "provider_account_remove",
      expect.objectContaining({ provider: "claude" }),
    );
    expect(providerAccounts("claude").map((account) => account.label)).not.toContain("Team");

    refuse = false;
    await act(async () => submit().click());
    expect(invoke).toHaveBeenCalledWith(
      "provider_account_key_set",
      expect.objectContaining({ provider: "claude", key: "sk-test" }),
    );
    const added = providerAccounts("claude").find(
      (account) => account.label === "Team",
    );
    expect(added?.auth).toBe("apiKey");
    expect(container.querySelector('button[type="submit"]')).toBeNull();
    expect(container.querySelector('[aria-label="Rename Team"]')).not.toBeNull();
  });

  it("validates and stores Codex and OpenCode binary overrides", async () => {
    let failAutoCodex = false;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      const payload = args as { binaryPath?: string } | undefined;
      if (command === "harness_resolve_configured") {
        return { path: payload?.binaryPath };
      }
      if (command === "harness_resolve_codex") {
        if (failAutoCodex && payload?.binaryPath == null) {
          throw new Error("Codex auto-detection failed");
        }
        return { path: payload?.binaryPath ?? "/auto/codex" };
      }
      if (command === "harness_resolve_opencode") {
        return { path: payload?.binaryPath ?? "/auto/opencode" };
      }
      if (command === "harness_exec") {
        if (payload?.binaryPath === "/bad/codex") {
          throw new Error("Codex failed to start");
        }
        return payload?.binaryPath?.includes("opencode")
          ? "opencode 1.18.32"
          : "codex-cli 0.156.1";
      }
      return undefined;
    });
    await render("providers");
    await clickTab("CLIs");

    const details = container.querySelector<HTMLButtonElement>(
      '[aria-label="Show Codex CLI details"]',
    )!;
    await act(async () => details.click());
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          '[aria-label="Open Codex CLI location"]',
        )!
        .click(),
    );
    expect(invoke).toHaveBeenCalledWith("reveal_path", {
      path: "/auto/codex",
    });

    const save = async (provider: "Codex" | "OpenCode", path: string) => {
      const id = `${provider.toLowerCase()}-binary-path`;
      if (!document.querySelector(`#${id}`)) {
        if (!document.querySelector(`[aria-label="Edit ${provider} CLI path"]`)) {
          await act(async () =>
            container
              .querySelector<HTMLButtonElement>(
                `[aria-label^="Show ${provider} CLI details"]`,
              )!
              .click(),
          );
        }
        await act(async () =>
          document
            .querySelector<HTMLButtonElement>(
              `[aria-label="Edit ${provider} CLI path"]`,
            )!
            .click(),
        );
      }
      const input = document.querySelector<HTMLInputElement>(`#${id}`)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(input, path);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => input.closest("form")!.requestSubmit());
    };

    await save("Codex", "/opt/codex/bin/codex");
    await save("OpenCode", "/opt/opencode/bin/opencode");
    expect(
      JSON.parse(
        localStorage.getItem("watchman.providerBinaryPaths.v1") ?? "{}",
      ),
    ).toEqual({
      codex: "/opt/codex/bin/codex",
      opencode: "/opt/opencode/bin/opencode",
    });
    await act(async () => details.click());
    expect(
      document.querySelector('[title="/opt/codex/bin/codex"]'),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("codex-cli 0.156.1");
    expect(document.body.textContent).toContain("Restart required");
    await act(async () => details.click());
    const openCodeDetails = container.querySelector<HTMLButtonElement>(
      '[aria-label^="Show OpenCode CLI details"]',
    )!;
    await act(async () => openCodeDetails.click());
    expect(
      document.querySelector('[title="/opt/opencode/bin/opencode"]'),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("opencode 1.18.32");
    await act(async () => openCodeDetails.click());

    await save("Codex", "/bad/codex");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Codex failed to start",
    );
    expect(container.textContent).not.toContain("/opt/codex/bin/codex");
    expect(
      JSON.parse(
        localStorage.getItem("watchman.providerBinaryPaths.v1") ?? "{}",
      ).codex,
    ).toBe("/opt/codex/bin/codex");
    await act(async () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
        (button) => button.textContent === "Cancel",
      )!.click(),
    );
    expect(document.querySelector('[aria-label="Retry Codex configured path"]')).not.toBeNull();

    failAutoCodex = true;
    await save("Codex", "");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Codex auto-detection failed",
    );
    expect(
      JSON.parse(
        localStorage.getItem("watchman.providerBinaryPaths.v1") ?? "{}",
      ).codex,
    ).toBe("/opt/codex/bin/codex");

    failAutoCodex = false;
    await save("Codex", "");
    expect(
      JSON.parse(
        localStorage.getItem("watchman.providerBinaryPaths.v1") ?? "{}",
      ).codex,
    ).toBeUndefined();
    await act(async () => details.click());
    expect(document.querySelector('[title="/auto/codex"]')).not.toBeNull();
    expect(document.body.textContent).toContain("Auto-detected");
  });

  it("offers manual auto-detect retry when a CLI is missing", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "harness_resolve_codex") {
        throw new Error("Codex CLI not found");
      }
      return undefined;
    });
    await render("providers");
    await clickTab("CLIs");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Show Codex CLI details"]',
        )!
        .click(),
    );
    const retry = document.querySelector<HTMLButtonElement>(
      '[aria-label="Retry Codex auto-detect"]',
    )!;
    expect(retry).not.toBeNull();
    await act(async () => retry.click());
    expect(invoke).toHaveBeenCalledWith("harness_resolve_codex");
  });

  it("reopens, scrolls to, focuses and highlights the same project on a repeated notification settings request", async () => {
    vi.useFakeTimers();
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    rememberNotificationProjects([
      {
        id: "repository:github.com/work/app",
        name: "work/app",
        detail: "github.com",
        kind: "repository",
        paths: ["/repo"],
      },
    ]);
    const shortcut = {
      anchor: "project-notifications" as const,
      notificationProjectPath: "/repo",
      notificationSettingsRequest: 1,
    };
    await render("inbox", shortcut);
    const project = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Notification categories for work/app"]',
    )!;
    const card = project.closest("fieldset")!;
    const section = container.querySelector(
      '[data-setting-id="project-notifications"]',
    )!;
    const highlight = () => section.querySelector(".border-accent\\/60");
    expect(highlight()).not.toBeNull();
    expect(project.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(card);

    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(highlight()).toBeNull();
    await act(async () => project.click());
    expect(project.getAttribute("aria-expanded")).toBe("false");
    const search = container.querySelector<HTMLInputElement>(
      '[aria-label="Search settings"]',
    )!;
    search.focus();
    expect(document.activeElement).toBe(search);
    scroll.mockClear();

    await render("inbox", { ...shortcut, notificationSettingsRequest: 2 });

    expect.soft(project.getAttribute("aria-expanded")).toBe("true");
    expect.soft(scroll).toHaveBeenCalledWith({ block: "nearest" });
    expect.soft(scroll.mock.contexts).toContain(card);
    expect.soft(document.activeElement === card).toBe(true);
    expect.soft(highlight()).not.toBeNull();

    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(highlight()).toBeNull();
    expect(project.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(card);
  });

  it("clears the project shortcut highlight after 1.8 seconds while keeping its project open and focused", async () => {
    vi.useFakeTimers();
    rememberNotificationProjects([
      {
        id: "repository:github.com/work/app",
        name: "work/app",
        detail: "github.com",
        kind: "repository",
        paths: ["/repo"],
      },
    ]);
    await render("inbox", {
      anchor: "project-notifications",
      notificationProjectPath: "/repo",
    });
    const section = container.querySelector(
      '[data-setting-id="project-notifications"]',
    )!;
    const project = section.querySelector(
      'button[aria-label="Notification categories for work/app"]',
    )!;
    expect(section.querySelector(".border-accent\\/60")).not.toBeNull();
    expect(project.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(project.closest("fieldset"));

    await act(async () => vi.advanceTimersByTimeAsync(1800));

    expect(section.querySelector(".border-accent\\/60")).toBeNull();
    expect(project.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(project.closest("fieldset"));
  });

  it("gives every section a rail group", () => {
    const groups = new Set(SETTINGS_SECTIONS.map((section) => section.group));
    expect([...groups]).toEqual(["app", "agents", "workspace"]);
  });

  it("indexes each setting once", () => {
    const ids = SETTINGS_INDEX.map((entry) => entry.id);
    expect(ids).toEqual([...new Set(ids)]);
  });

  it("lets files open as normal top-bar tabs", async () => {
    await render("general");
    await clickTab("Workspace");
    const control = container.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="File tabs"]',
    )!;
    const [besideChat, topBar] = Array.from(
      control.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    );

    expect(besideChat?.getAttribute("aria-checked")).toBe("true");
    expect(topBar?.getAttribute("aria-checked")).toBe("false");

    await act(async () => topBar?.click());

    expect(topBar?.getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("watchman.fileTabMode")).toBe("workspace");
  });

  it("enables tab animations by default and lets users turn them off", async () => {
    await render("general");
    await clickTab("Workspace");
    const control = container.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Tab animations"]',
    )!;

    expect(control.getAttribute("aria-checked")).toBe("true");
    await act(async () => control.click());
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(localStorage.getItem("watchman.tabAnimationsEnabled")).toBe("0");
  });

  it("defaults to the icon rail and lets users hide it", async () => {
    await render("appearance");
    await clickTab("Layout");
    let control = container.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Collapsed project rail"]',
    )!;
    let [iconRail, hidden] = Array.from(
      control.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    );

    expect(iconRail?.getAttribute("aria-checked")).toBe("true");
    expect(hidden?.getAttribute("aria-checked")).toBe("false");

    await act(async () => hidden?.click());

    expect(hidden?.getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("watchman.collapsedProjectRailMode")).toBe(
      "hidden",
    );

    await act(async () => root.unmount());
    root = createRoot(container);
    await render("appearance");
    await clickTab("Layout");

    control = container.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Collapsed project rail"]',
    )!;
    [iconRail, hidden] = Array.from(
      control.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    );
    expect(iconRail?.getAttribute("aria-checked")).toBe("false");
    expect(hidden?.getAttribute("aria-checked")).toBe("true");
  });

  it("sets interface scale from a menu instead of a live slider", async () => {
    await render("appearance");
    await clickTab("Layout");
    const row = container.querySelector('[data-setting-id="interface-scale"]')!;
    expect(row.querySelector('input[type="range"]')).toBeNull();
    const trigger = row.querySelector<HTMLButtonElement>(
      '[aria-haspopup="listbox"]',
    )!;
    expect(trigger.getAttribute("aria-label")).toBe("Interface scale: 100%");

    await act(async () => trigger.click());
    const option = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ).find((node) => node.textContent?.includes("150%"));
    expect(option).toBeTruthy();
    await act(async () => option!.click());

    expect(localStorage.getItem("watchman.uiScale")).toBe("1.5");
    expect(trigger.getAttribute("aria-label")).toBe("Interface scale: 150%");
    document.documentElement.style.removeProperty("zoom");
  });

  it("reports collapsed project rail changes to the app shell", async () => {
    const onCollapsedProjectRailModeChange = vi.fn();
    await render("appearance", {
      collapsedProjectRailMode: "compact",
      onCollapsedProjectRailModeChange,
    });
    await clickTab("Layout");
    const control = container.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-label="Collapsed project rail"]',
    )!;
    const hidden =
      control.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1];

    await act(async () => hidden?.click());

    expect(onCollapsedProjectRailModeChange).toHaveBeenCalledWith("hidden");
  });

  // The search index is hand-maintained; this is what keeps it honest.
  it.each(
    [...new Set(SETTINGS_INDEX.map((entry) => entry.section))].map(
      (section) => ({ section }),
    ),
  )(
    "renders every indexed setting on the $section page",
    async ({ section }) => {
      await render(section);
      const expected = SETTINGS_INDEX.filter(
        (entry) => entry.section === section,
      ).map((entry) => entry.id);
      const found = await collectAllTabSettingIds();
      expect(found.sort()).toEqual(expected.sort());
    },
  );

  it("shows path details for every Agent CLI", async () => {
    await render("providers");
    await clickTab("CLIs");
    expect(
      vi.mocked(invoke).mock.calls.some(([command]) => command === "harness_exec"),
    ).toBe(false);
    for (const harness of HARNESSES) {
      expect(
        container.querySelector(
          `[aria-label="Show ${HARNESS_TITLE[harness]} CLI details"]`,
        ),
      ).not.toBeNull();
    }
  });

  it("returns focus to the CLI trigger when the details popover closes", async () => {
    await render("providers");
    await clickTab("CLIs");
    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-label="Show Codex CLI details"]',
    )!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps location failures separate from CLI check failures", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "harness_resolve_codex") return { path: "/auto/codex" };
      if (command === "harness_exec") return "codex-cli 0.156.1";
      if (command === "reveal_path") throw new Error("File manager unavailable");
      return undefined;
    });
    await render("providers");
    await clickTab("CLIs");
    await clickTab("CLIs");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Show Codex CLI details"]',
        )!
        .click(),
    );
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          '[aria-label="Open Codex CLI location"]',
        )!
        .click(),
    );
    const revealNotice = loadErrorNotices().find(
      (n) => n.key === "provider-binary-reveal:codex",
    );
    expect(revealNotice?.detail || revealNotice?.say).toContain(
      "File manager unavailable",
    );
    expect(
      loadErrorNotices().find((n) => n.key === "provider-binary:codex"),
    ).toBeUndefined();
    resetErrorNoticesForTests();
  });

  it("only tags rows that search can find", async () => {
    for (const section of SETTINGS_SECTIONS.map((item) => item.id)) {
      if (section === "skills") continue;
      await render(section);
      for (const id of renderedSettingIds()) {
        expect(
          SETTINGS_INDEX.some((entry) => entry.id === id),
          `${section}: ${id}`,
        ).toBe(true);
      }
    }
  });
});

describe("how agents reach Incord", () => {
  const agent = (id: string, label: string, extra: Partial<ProviderHooks> = {}): ProviderHooks => ({
    id,
    label,
    installed: true,
    on: true,
    wired: [`C:/h/.${id}/hooks.json`],
    delivery: null,
    ...extra,
  });
  const claudeStatus = {
    delivery: "hooks" as const,
    files: { dir: "C:/h/.incord/claude-plugin", version: "0.1.0", current: true },
    profiles: [],
  };
  const rowOf = (label: string) =>
    [...container.querySelectorAll<HTMLElement>(".settings-row")].find(
      (row) => row.querySelector(".font-medium")?.textContent === label,
    );
  const deliveryButtons = () =>
    [...container.querySelectorAll<HTMLButtonElement>('[aria-label="How Claude Code reaches Incord"] button')];

  it("lists every agent the engine names and asks before turning one off", async () => {
    vi.mocked(fetchClaudeMod).mockResolvedValue(claudeStatus);
    vi.mocked(fetchProviders).mockResolvedValue([
      agent("claude", "Claude Code hooks", { delivery: "hooks" }),
      agent("codex", "Codex hooks"),
      agent("windsurf", "Windsurf hooks", { installed: false, wired: [] }),
    ]);
    vi.mocked(setProviderHooks).mockResolvedValue({
      ok: true,
      provider: agent("codex", "Codex hooks", { on: false, wired: [] }),
      steps: [{ id: "unwire", label: "Hooks removed", status: "ok", detail: "backed up" }],
    });
    await render("providers");
    await clickTab("Hooks");

    expect(rowOf("Codex hooks")?.textContent).toContain("C:/h/.codex/hooks.json");
    expect(rowOf("Windsurf hooks")?.textContent).toContain("Not on this computer");
    expect(deliveryButtons().every((button) => !button.disabled)).toBe(true);

    const codex = rowOf("Codex hooks")!.querySelector<HTMLButtonElement>('[role="switch"]')!;
    await act(async () => codex.click());
    expect(setProviderHooks).not.toHaveBeenCalled();
    const confirm = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Turn off");
    expect(confirm).toBeDefined();
    await act(async () => confirm!.click());

    expect(setProviderHooks).toHaveBeenCalledWith("codex", false);
    expect(codex.getAttribute("aria-checked")).toBe("false");
    expect(container.textContent).toContain("Hooks removed: backed up");
  });

  it("greys out the hooks-or-mod choice while Claude Code is off, and turns it on without asking", async () => {
    vi.mocked(fetchClaudeMod).mockResolvedValue(claudeStatus);
    vi.mocked(fetchProviders).mockResolvedValue([agent("claude", "Claude Code hooks", { on: false, wired: [], delivery: "hooks" })]);
    vi.mocked(setProviderHooks).mockResolvedValue({
      ok: true,
      provider: agent("claude", "Claude Code hooks", { delivery: "hooks" }),
      steps: [],
    });
    await render("providers");
    await clickTab("Hooks");

    expect(deliveryButtons()).toHaveLength(2);
    expect(deliveryButtons().every((button) => button.disabled)).toBe(true);

    const claude = rowOf("Claude Code hooks")!.querySelector<HTMLButtonElement>('[role="switch"]')!;
    await act(async () => claude.click());
    expect(setProviderHooks).toHaveBeenCalledWith("claude", true);
    expect(deliveryButtons().every((button) => !button.disabled)).toBe(true);
    // The mod comes back with Claude Code, so its status is read again.
    expect(fetchClaudeMod).toHaveBeenCalledTimes(2);
  });
});

describe("settings search on the phone", () => {
  it("renders a compact search icon button (not an inline input box) alongside Restore defaults", async () => {
    markWebClient();
    try {
      await render("appearance");
      expect(container.querySelector("input[aria-label='Search settings']")).toBeNull();
      expect(container.querySelector("button[data-settings-search-trigger]")).not.toBeNull();
      expect(container.textContent).toContain("Appearance");
      // Restore defaults keeps its icon and its name for a screen reader.
      expect(container.querySelector('[aria-label="Restore defaults"]')).not.toBeNull();
    } finally {
      resetWebMode();
    }
    await render("appearance");
    expect(container.querySelector("input[aria-label='Search settings']")).toBeNull();
    expect(container.querySelector("button[data-settings-search-trigger]")).not.toBeNull();
  });
});

describe("settings search", () => {
  async function type(value: string) {
    let input = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search settings"]',
    );
    if (!input) {
      const trigger = container.querySelector<HTMLButtonElement>(
        "[data-settings-search-trigger]",
      )!;
      await act(async () => trigger.click());
      input = document.querySelector<HTMLInputElement>(
        'input[aria-label="Search settings"]',
      )!;
    }
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input!, value);
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return input!;
  }

  function options(): HTMLButtonElement[] {
    return Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    );
  }

  it("finds a setting that lives on another page", async () => {
    await render("general");
    await type("pacman");
    expect(options().map((item) => item.textContent)).toEqual([
      "Empty session gamesChat",
    ]);

    await act(async () => options()[0]!.click());
    expect(onSelectSection).toHaveBeenCalledWith("chat");
  });

  it("finds and reveals project notifications separately from global notifications", async () => {
    await render("general");
    await type("project notifications");
    expect(options().map((item) => item.textContent)).toEqual([
      "Project notificationsInbox",
    ]);

    await act(async () => options()[0]!.click());
    expect(onSelectSection).toHaveBeenCalledWith("inbox");
    await render("inbox");
    const section = container.querySelector(
      '[data-setting-id="project-notifications"]',
    );
    expect(
      section?.querySelector('[aria-label="Project notifications"]'),
    ).not.toBeNull();
    expect(section?.querySelector(".border-accent\\/60")).not.toBeNull();
  });

  // A page whose name starts with the query beats a setting that merely
  // mentions it; anything weaker loses to the settings themselves.
  it("ranks a page against the settings that mention it", async () => {
    await render("general");
    await type("archive");
    expect(
      options().map((item) => item.querySelector("span")!.textContent),
    ).toEqual(["Archive", "Show archived in the sidebar"]);

    await type("notification");
    expect(
      options().map((item) => item.querySelector("span")!.textContent),
    ).toEqual([
      "Notification voice",
      "Notifications",
      "Project notifications",
      "Spoken notifications",
      "Claude Code hooks",
      "General",
      "Inbox",
    ]);
  });

  it("closes the results without touching the page when cleared", async () => {
    await render("general");
    const input = await type("sounds");
    expect(options().length).toBeGreaterThan(0);
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>(
          '[aria-label="Clear settings search"]',
        )!
        .click();
    });
    expect(options()).toHaveLength(0);
    expect(input.value).toBe("");
    expect(onSelectSection).not.toHaveBeenCalled();
  });

  it("lists Escape stopping a session without a recorder", async () => {
    await render("keybindings");
    const row = [...container.querySelectorAll("span")].find(
      (span) => span.textContent === "Session: Stop",
    )?.parentElement;
    expect(row?.textContent).toContain("Esc");
    expect(
      container.querySelector('[aria-label="Change Session: Stop shortcut"]'),
    ).toBeNull();
  });

  it("records a custom keybinding from the key cell", async () => {
    await render("keybindings");
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;
    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "KeyM",
          key: "m",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );

    expect(localStorage.getItem("watchman.keybindingOverrides")).toBe(
      '{"App: Search":{"shortcut":"Control+Shift+KeyM"}}',
    );
    expect(input.value).toBe("Ctrl+Shift+M");
  });

  it("lets Tab leave the recorder and keeps Cmd+Delete recordable", async () => {
    await render("keybindings");
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;

    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Tab",
          key: "Tab",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(container.textContent).not.toContain("Del disables");

    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Delete",
          key: "Delete",
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(localStorage.getItem("watchman.keybindingOverrides")).toBe(
      '{"App: Search":{"shortcut":"Command+Delete"}}',
    );
  });

  it("surfaces a storage failure instead of silently dropping the change", async () => {
    await render("keybindings");
    (
      localStorage as unknown as {
        setItem: (key: string, value: string) => void;
      }
    ).setItem = () => {
      throw new Error("quota exceeded");
    };
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;
    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "KeyY",
          key: "y",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );

    expect(container.textContent).toContain("Could not save shortcuts");
  });

  it("records an Alt shortcut on a keybinding row", async () => {
    await render("keybindings");
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;
    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "KeyM",
          key: "m",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );

    expect(localStorage.getItem("watchman.keybindingOverrides")).toBe(
      '{"App: Search":{"shortcut":"Option+KeyM"}}',
    );
    expect(input.value).toBe("Alt+M");
  });

  it("disables and restores an individual keybinding", async () => {
    await render("keybindings");
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Change App: Search shortcut"]',
    )!;
    await act(async () => input.click());
    await act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Backspace",
          key: "Backspace",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );

    expect(localStorage.getItem("watchman.keybindingOverrides")).toBe(
      '{"App: Search":{"disabled":true}}',
    );
    expect(input.value).toBe("Disabled");

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Reset App: Search shortcut"]',
        )!
        .click(),
    );
    expect(localStorage.getItem("watchman.keybindingOverrides")).toBeNull();
  });

  it("reveals a setting on the current page", async () => {
    await render("general");
    await type("sounds");
    await act(async () => options()[0]!.click());
    expect(onSelectSection).not.toHaveBeenCalled();
    const row = container.querySelector('[data-setting-id="sounds"]')!;
    expect(row.className).toContain("bg-accent/10");
  });

  it("moves page title and explanation into the header tooltip and renders tabbed sections without section headings", async () => {
    await render("general");
    expect(container.querySelector("h1")).toBeNull();
    const breadcrumb = container.querySelector('[data-app-settings] > div')!;
    expect(breadcrumb.textContent).toContain("Settings/General|");
    const pageTooltip = breadcrumb.querySelector("[title]");
    expect(pageTooltip?.getAttribute("title")).toBeTruthy();

    expect(container.querySelector("h2")).toBeNull();
    const fontRow = container.querySelector('[data-setting-id="font-size"]')!;
    expect(fontRow.querySelector("p")).toBeNull();
    expect(fontRow.querySelector("[title]")?.getAttribute("title")).toContain("0%");
  });

  it("disconnects coding agents and shows the uninstall step report from General > About", async () => {
    vi.mocked(ask).mockResolvedValueOnce(true);
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "watchman_disconnect_and_uninstall") {
        return {
          ok: true,
          dryRun: false,
          restoreOriginals: true,
          removeData: true,
          steps: [
            {
              id: "inmem_unsetup",
              label: "Disconnect coding agents & git hooks",
              status: "ok",
              detail: "Completed agent & git hook cleanup: 2 item(s) updated, 0 error(s).",
            },
          ],
          nextStep:
            "All coding agents and background services are disconnected. You can now remove Watchman.",
        };
      }
      return undefined;
    });

    await render("general");
    await clickTab("About");

    const row = container.querySelector('[data-setting-id="uninstall"]');
    expect(row).not.toBeNull();

    const removeDataBox = container.querySelector<HTMLInputElement>(
      'input[aria-label="Also delete local memory database (~/.incord/data)"]',
    )!;
    expect(removeDataBox.checked).toBe(false);
    await act(async () => removeDataBox.click());
    expect(removeDataBox.checked).toBe(true);

    const disconnectBtn = Array.from(row!.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.includes("Disconnect agents"),
    )!;
    await act(async () => disconnectBtn.click());

    expect(ask).toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("watchman_disconnect_and_uninstall", {
      restoreOriginals: true,
      removeData: true,
      dryRun: false,
    });
    const report = container.querySelector("[data-uninstall-report]");
    expect(report?.textContent).toContain("Cleanup completed");
    expect(report?.textContent).toContain("2 item(s) updated");
    expect(report?.textContent).toContain("All coding agents and background services are disconnected");
  });
});

describe("providers scope inheritance", () => {
  async function selectScope(label: string) {
    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-label^="Provider defaults scope"]',
    )!;
    await act(async () => trigger.click());
    const option = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ).find((node) => node.textContent?.trim() === label);
    expect(option).toBeTruthy();
    await act(async () => option!.click());
  }

  it("inherits the global default provider and picker visibility in project scope", async () => {
    localStorage.setItem(
      "watchman.lastModel",
      JSON.stringify({ harness: "claude", model: "claude:opus-5" }),
    );
    localStorage.setItem(
      "watchman.hiddenPickerProviders",
      JSON.stringify(["cursor"]),
    );
    await render("providers");
    await clickTab("CLIs");

    await selectScope("repo");

    // A project with no overrides shows the inherited global default provider.
    const claudeRow = container
      .querySelector('[aria-label^="Claude model"]')!
      .closest(".settings-row")!;
    const claudeDefault = Array.from(
      claudeRow.querySelectorAll<HTMLButtonElement>("button"),
    ).find((node) => node.textContent?.trim() === "Default");
    expect(claudeDefault).toBeTruthy();

    // Picker visibility also inherits the global setting.
    expect(
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Show Claude in the model picker"]',
        )!
        .getAttribute("aria-checked"),
    ).toBe("true");
    const cursorToggle = container.querySelector<HTMLButtonElement>(
      '[aria-label="Show Cursor in the model picker"]',
    )!;
    expect(cursorToggle.getAttribute("aria-checked")).toBe("false");
    // Global precedence: the project toggle cannot turn a globally hidden
    // provider back on, so it is locked and explained.
    expect(cursorToggle.hasAttribute("disabled")).toBe(true);
    expect(cursorToggle.closest(".settings-row")?.textContent).toContain(
      "Hidden globally",
    );
  });
});
