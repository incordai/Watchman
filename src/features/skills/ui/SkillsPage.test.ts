// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SkillsPage } from "./SkillsPage";
import { SettingsView } from "../../settings/ui/SettingsView";
import type { CatalogSkill, ManagedSkill, SkillStore } from "../model/skillStore";

const store = vi.hoisted(() => ({
  fetch: vi.fn(),
  enable: vi.fn(),
  add: vi.fn(),
  category: vi.fn(),
  project: vi.fn(),
}));
// The engine's one skill store (skills/model/skillStore.ts); SKILL.md files are
// still read from disk through `invoke`.
vi.mock("../model/skillStore", async (actual) => ({
  ...(await actual<typeof import("../model/skillStore")>()),
  fetchSkillStore: store.fetch,
  setSkillEnabled: store.enable,
  addSkill: store.add,
  setSkillCategory: store.category,
  setProjectCategories: store.project,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
  }),
}));

const skills: CatalogSkill[] = [
  {
    name: "Project guide",
    description: "Project instructions",
    path: "D:/repo/.agents/skills/guide/SKILL.md",
    scope: "project",
    source: "agents",
    enabled: true,
    category: "writing",
    categoryFrom: "guess",
  },
  {
    name: "Personal guide",
    description: "Personal instructions",
    path: "C:/Users/test/.agents/skills/guide/SKILL.md",
    scope: "user",
    source: "agents",
    enabled: true,
    category: "writing",
    categoryFrom: "guess",
  },
  {
    name: "Other guide",
    description: "Harness instructions",
    path: "C:/Users/test/.claude/skills/guide/SKILL.md",
    scope: "user",
    source: "claude",
    enabled: true,
    category: "coding",
    categoryFrom: "guess",
  },
];
const CATEGORIES = ["design", "coding", "engineering", "testing", "writing", "research", "data", "other"];
const answer = (catalog: CatalogSkill[], managed: ManagedSkill[] = [], projectCategories: string[] = []): SkillStore => ({
  catalog,
  managed,
  categories: CATEGORIES,
  projectCategories,
});
const markdown =
  "---\nname: guide\n---\n\n# Full instructions\n\nRead **everything**.\n\nLast paragraph.\n";
let container: HTMLDivElement;
let root: Root;

function button(
  label: string,
  scope: ParentNode = document,
): HTMLButtonElement {
  const found = Array.from(
    scope.querySelectorAll<HTMLButtonElement>("button"),
  ).find(
    (item) =>
      item.getAttribute("aria-label") === label || item.textContent === label,
  );
  expect(found, `Button: ${label}`).toBeDefined();
  return found!;
}

async function click(label: string) {
  const target = button(label);
  await act(async () => {
    target.focus();
    target.click();
  });
  return target;
}

async function render() {
  await act(async () =>
    root.render(createElement(SkillsPage, { cwd: "D:/repo" })),
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  store.fetch.mockReset().mockResolvedValue(answer(skills));
  store.enable.mockReset().mockResolvedValue(undefined);
  store.add.mockReset().mockResolvedValue("guide");
  store.category.mockReset().mockResolvedValue(undefined);
  store.project.mockReset().mockResolvedValue({ categories: [], nameOnly: 0, settings: "" });
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "read_text_file") return markdown;
    throw new Error(`Unexpected command: ${command}`);
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("Settings skill preview", () => {
  it.each(["document", "error"])(
    "never shows the previous %s under a newly selected skill while its read is pending",
    async (previousState) => {
      const pending = deferred<string>();
      const frames: string[] = [];
      await act(async () =>
        root.render(
          createElement(
            Profiler,
            {
              id: "skill-preview",
              // Observe committed DOM before passive effects clear stale state.
              onRender: () => {
                const panel = container.querySelector(
                  '[aria-label="Skill preview"]',
                );
                if (panel?.querySelector("h2")?.textContent === "Other guide") {
                  frames.push(panel.textContent ?? "");
                }
              },
            },
            createElement(SkillsPage, { cwd: "D:/repo" }),
          ),
        ),
      );
      if (previousState === "document") {
        vi.mocked(invoke).mockResolvedValueOnce("# Previous document");
      } else {
        vi.mocked(invoke).mockRejectedValueOnce(
          new Error("Previous read failed"),
        );
      }
      await click("Project guide");
      const previousText =
        previousState === "document"
          ? "Previous document"
          : "Previous read failed";
      expect(
        container.querySelector('[aria-label="Skill preview"]')?.textContent,
      ).toContain(previousText);
      vi.mocked(invoke).mockImplementationOnce(() => pending.promise);
      await click("Other guide");
      expect(frames.length).toBeGreaterThan(0);
      for (const frame of frames) {
        expect(frame).not.toContain(previousText);
        expect(frame).toContain("Loading skill");
      }
      await act(async () => pending.resolve("# Selected document"));
      expect(
        container.querySelector('[aria-label="Skill preview"] h1')?.textContent,
      ).toBe("Selected document");
    },
  );

  it.each(["Project guide", "Preview skill Project guide"])(
    "restores focus to %s after refreshing the list",
    async (label) => {
      await render();
      await click(label);
      const reload = deferred<SkillStore>();
      store.fetch.mockImplementationOnce(() => reload.promise);
      await click("Refresh skills");
      await act(async () => reload.resolve(answer(skills)));
      const current = button(label);
      await click("Close skill preview");
      expect(document.activeElement === current).toBe(true);
    },
  );

  it("returns focus to the filter if the preview opener disappears after refresh", async () => {
    await render();
    await click("Project guide");
    store.fetch.mockResolvedValueOnce(answer([skills[2]]));
    await click("Refresh skills");
    await click("Close skill preview");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Filter skills",
    );
  });

  it.each([
    { control: "Skill name", preview: true },
    ...["Project", "Personal", "Cancel", "Create"].flatMap((control) =>
      [true, false].map((preview) => ({ control, preview })),
    ),
  ])(
    "lets Escape cancel Add skill from $control before closing Settings (preview: $preview)",
    async ({ control, preview }) => {
      const closeSettings = vi.fn();
      await act(async () =>
        root.render(
          createElement(SettingsView, {
            section: "skills",
            cwd: "D:/repo",
            sessions: [],
            onClose: closeSettings,
            onOpenSession: vi.fn(),
            onArchiveSession: vi.fn(),
            onDeleteSession: vi.fn(),
            onOpenWhatsNew: vi.fn(),
          }),
        ),
      );
      if (preview) await click("Project guide");
      const previewPanel = container.querySelector(
        '[aria-label="Skill preview"]',
      );
      await click("Add skill");
      expect(document.activeElement?.getAttribute("aria-label")).toBe(
        "Skill name",
      );
      if (control !== "Skill name") {
        const input = container.querySelector<HTMLInputElement>(
          '[aria-label="Skill name"]',
        )!;
        act(() => {
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          )!.set!.call(input, "escape-test");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        const target = Array.from(
          container.querySelectorAll<HTMLButtonElement>("form button"),
        ).find((item) => item.textContent?.startsWith(control));
        expect(target, `Form control: ${control}`).toBeDefined();
        expect(target!.disabled).toBe(false);
        act(() => target!.focus());
        expect(document.activeElement).toBe(target);
      }
      const escape = () =>
        act(() =>
          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Escape",
              bubbles: true,
              cancelable: true,
            }),
          ),
        );
      escape();
      expect(container.querySelector("form")).toBeNull();
      expect(container.querySelector('[aria-label="Skill preview"]')).toBe(
        previewPanel,
      );
      expect(document.activeElement === button("Add skill")).toBe(true);
      expect(closeSettings).not.toHaveBeenCalled();
      if (preview) {
        escape();
        expect(
          container.querySelector('[aria-label="Skill preview"]'),
        ).toBeNull();
        expect(document.activeElement === button("Project guide")).toBe(true);
        expect(closeSettings).not.toHaveBeenCalled();
      }
      escape();
      expect(closeSettings).toHaveBeenCalledOnce();
    },
  );

  it("separates YAML metadata from Markdown headings, renders tables, and preserves the original source", async () => {
    const source =
      "---\nname: guide\ndescription: |\n  Review the change.\n  Keep all metadata.\nallowed-tools:\n  - Read\n---\n\n# Instructions\n\n| Check | Result |\n| --- | --- |\n| Tests | Passed |\n";
    await render();
    vi.mocked(invoke).mockResolvedValueOnce(source);
    await click("Project guide");
    const panel = container.querySelector('[aria-label="Skill preview"]')!;
    const metadata = panel.querySelector("details");
    expect(metadata).not.toBeNull();
    expect(metadata?.querySelector("summary")?.textContent).toBe(
      "Skill metadata",
    );
    expect(metadata?.textContent).toContain("allowed-tools:\n  - Read");
    expect(
      Array.from(
        panel.querySelectorAll("h1, h2, h3"),
        (heading) => heading.textContent,
      ),
    ).toEqual(["Project guide", "Instructions"]);
    expect(
      Array.from(panel.querySelectorAll("th"), (cell) => cell.textContent),
    ).toEqual(["Check", "Result"]);
    expect(
      Array.from(panel.querySelectorAll("td"), (cell) => cell.textContent),
    ).toEqual(["Tests", "Passed"]);
    await click("Source");
    expect(panel.querySelector("pre")?.textContent).toBe(source);
    await click("Preview");
  });

  it("opens an inline panel from an eye icon and switches skills without closing it", async () => {
    await render();
    const opener = button("Preview skill Project guide");
    expect(opener.textContent).toBe("");
    expect(opener.querySelector("svg")).not.toBeNull();
    await click("Preview skill Project guide");
    const panel = container.querySelector('[aria-label="Skill preview"]');
    expect(panel).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(opener.getAttribute("aria-expanded")).toBe("true");
    await click("Other guide");
    expect(container.querySelector('[aria-label="Skill preview"]')).toBe(panel);
    expect(panel?.querySelector(`[title="${skills[2].path}"]`)).not.toBeNull();
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button("Other guide"));
  });

  it.each(["preview", "page background"])(
    "Escape closes the preview before Settings from %s",
    async (focus) => {
      const closeSettings = vi.fn();
      await act(async () =>
        root.render(
          createElement(SettingsView, {
            section: "skills",
            cwd: "D:/repo",
            sessions: [],
            onClose: closeSettings,
            onOpenSession: vi.fn(),
            onArchiveSession: vi.fn(),
            onDeleteSession: vi.fn(),
            onOpenWhatsNew: vi.fn(),
          }),
        ),
      );
      await click("Project guide");
      if (focus === "page background") {
        act(() => (document.activeElement as HTMLElement).blur());
        expect(document.activeElement).toBe(document.body);
      }
      act(() =>
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      expect(document.querySelector('[aria-label="Skill preview"]')).toBeNull();
      expect(closeSettings).not.toHaveBeenCalled();
      expect(container.querySelector('[aria-label="Settings"]')).not.toBeNull();
      act(() =>
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      expect(closeSettings).toHaveBeenCalledOnce();
    },
  );

  it("allows Tab to leave the preview and keeps the document keyboard-scrollable", async () => {
    await render();
    await click("Project guide");
    const close = button("Close skill preview");
    const preview = document.querySelector<HTMLElement>(
      '[aria-label="Markdown preview"]',
    );
    expect(preview?.tabIndex).toBe(0);
    const tab = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => close.dispatchEvent(tab));
    expect(tab.defaultPrevented).toBe(false);
    await click("Other guide");
    expect(document.activeElement).toBe(button("Other guide"));
    await click("Source");
    expect(
      document.querySelector<HTMLElement>('[aria-label="Markdown source"]')
        ?.tabIndex,
    ).toBe(0);
    await click("Preview");
  });

  it.each(["Close skill preview", "Escape"])(
    "closes with %s, restores opener focus and preserves the filter",
    async (action) => {
      await render();
      const filter = container.querySelector<HTMLInputElement>(
        '[aria-label="Filter skills"]',
      )!;
      act(() => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(filter, "project");
        filter.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const opener = await click("Project guide");
      expect(document.activeElement).toBe(button("Close skill preview"));
      if (action === "Close skill preview") await click("Close skill preview");
      else
        act(() =>
          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Escape",
              bubbles: true,
              cancelable: true,
            }),
          ),
        );
      expect(document.querySelector('[aria-label="Skill preview"]')).toBeNull();
      expect(document.activeElement).toBe(opener);
      expect(filter.value).toBe("project");
      expect(container.querySelectorAll('[role="switch"]')).toHaveLength(1);
    },
  );

  it.each([new Error("File not found"), "Permission denied"])(
    "shows a readable error and can open another skill after %s",
    async (error) => {
      await render();
      vi.mocked(invoke).mockRejectedValueOnce(error);
      await click("Project guide");
      const alert = document.querySelector(
        '[aria-label="Skill preview"] [role="alert"]',
      );
      expect(alert?.textContent).toContain("Could not read SKILL.md");
      expect(alert?.textContent).toContain(
        error instanceof Error ? error.message : error,
      );
      expect(document.querySelector('[role="status"]')).toBeNull();
      await click("Close skill preview");
      await click("Other guide");
      expect(
        document.querySelector('[aria-label="Skill preview"] [role="alert"]'),
      ).toBeNull();
      expect(
        document.querySelector('[aria-label="Skill preview"] h1')?.textContent,
      ).toBe("Full instructions");
    },
  );

  it.each(["resolves", "rejects"])(
    "keeps the current skill when a previous read %s after switching",
    async (outcome) => {
      const previous = deferred<string>();
      const current = deferred<string>();
      await render();
      vi.mocked(invoke).mockImplementationOnce(() => previous.promise);
      await click("Project guide");
      expect(document.querySelector('[role="status"]')?.textContent).toContain(
        "Loading skill",
      );
      vi.mocked(invoke).mockImplementationOnce(() => current.promise);
      await click("Other guide");
      await act(async () => current.resolve("# Current instructions"));
      expect(
        document.querySelector('[aria-label="Skill preview"] h1')?.textContent,
      ).toBe("Current instructions");
      await act(async () => {
        if (outcome === "resolves") previous.resolve("# Old instructions");
        else previous.reject(new Error("Old read failed"));
      });
      expect(
        document.querySelector('[aria-label="Skill preview"] h1')?.textContent,
      ).toBe("Current instructions");
      expect(
        document.querySelector('[aria-label="Skill preview"]')?.textContent,
      ).not.toContain("Old instructions");
      expect(
        document.querySelector('[aria-label="Skill preview"] [role="alert"]'),
      ).toBeNull();
    },
  );

  it("opens project and harness skills using Preview skill", async () => {
    await render();
    for (const skill of [skills[0], skills[2]]) {
      await click(`Preview skill ${skill.name}`);
      expect(
        document.querySelector(`[aria-label="Skill preview"] [title="${skill.path}"]`),
      ).not.toBeNull();
      expect(invoke).toHaveBeenCalledWith("read_text_file", {
        path: skill.path,
      });
      await click("Close skill preview");
    }
  });

  it("opens a hidden personal skill by name and shows the full Markdown and source without changing it", async () => {
    store.fetch.mockResolvedValue(answer([skills[0], { ...skills[1], enabled: false }, skills[2]]));
    await render();
    await click("Personal guide");

    const dialog = document.querySelector('[aria-label="Skill preview"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.querySelector(`[title="${skills[1].path}"]`)).not.toBeNull();
    expect(dialog.querySelector("h1")?.textContent).toBe("Full instructions");
    expect(dialog.textContent).toContain("Read everything.");
    expect(dialog.textContent).toContain("Last paragraph.");
    expect(invoke).toHaveBeenCalledWith("read_text_file", {
      path: skills[1].path,
    });
    await click("Source");
    expect(dialog.querySelector("pre")?.textContent).toBe(markdown);
    expect(button("Source").getAttribute("aria-selected")).toBe("true");
    expect(store.enable).not.toHaveBeenCalled();
    expect(
      container
        .querySelector('[aria-label="Use Personal guide"]')
        ?.getAttribute("aria-checked"),
    ).toBe("false");
    expect(button("Copy path of Personal guide")).toBeDefined();
    expect(button("Reveal Personal guide in file explorer")).toBeDefined();
  });
});

describe("Settings skills from the engine's store", () => {
  it("hides a skill in the engine and reads the list again", async () => {
    await render();
    expect(store.fetch).toHaveBeenCalledWith("D:/repo");
    store.fetch.mockResolvedValue(answer([{ ...skills[0], enabled: false }, skills[1], skills[2]]));
    await click("Use Project guide");
    expect(store.enable).toHaveBeenCalledWith(skills[0].path, false);
    expect(store.fetch).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[aria-label="Use Project guide"]')?.getAttribute("aria-checked")).toBe("false");

    await click("Use Project guide");
    expect(store.enable).toHaveBeenLastCalledWith(skills[0].path, true);
  });

  it("says when the engine refuses, and keeps the switch as it was", async () => {
    await render();
    store.enable.mockRejectedValueOnce(new Error("memory engine answered 500"));
    await click("Use Project guide");
    expect(container.textContent).toContain("Could not hide Project guide. memory engine answered 500");
    expect(container.querySelector('[aria-label="Use Project guide"]')?.getAttribute("aria-checked")).toBe("true");
  });

  it("shows a built-in skill's text from the engine, with no file to read or reveal", async () => {
    store.fetch.mockResolvedValue(
      answer([
        {
          name: "create-skill",
          description: "Create a skill",
          path: "builtin:create-skill",
          scope: "builtin",
          source: "incord",
          enabled: true,
          category: "writing",
          categoryFrom: "guess",
          body: "# Create a Watchman skill\n",
        },
      ]),
    );
    await render();
    expect(container.textContent).toContain("Built-in");
    await click("create-skill");
    expect(document.querySelector('[aria-label="Skill preview"] h1')?.textContent).toBe("Create a Watchman skill");
    expect(invoke).not.toHaveBeenCalled();
    expect(container.querySelector('[aria-label="Reveal create-skill in file explorer"]')).toBeNull();
  });

  it("edits one of Incord's own skills and saves it back to the engine", async () => {
    const managed: ManagedSkill = { slug: "ship-it", name: "ship-it", description: "Ship it", body: "Old steps", enabled: true };
    store.fetch.mockResolvedValue(
      answer([{ name: "ship-it", description: "Ship it", path: "C:/Users/test/.claude/skills/ship-it/SKILL.md", scope: "user", source: "claude", enabled: true, category: "engineering", categoryFrom: "guess" }], [managed]),
    );
    await render();
    expect(container.textContent).toContain("Incord");
    await click("ship-it");
    await click("Edit");
    const body = container.querySelector<HTMLTextAreaElement>('form[aria-label="Edit ship-it"] textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(body, "New steps");
      body.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Save");
    expect(store.add).toHaveBeenCalledWith({ name: "ship-it", description: "Ship it", body: "New steps" });
  });

  it("offers no Edit for a skill the engine does not keep", async () => {
    await render();
    await click("Personal guide");
    expect(Array.from(container.querySelectorAll("button")).some((b) => b.textContent === "Edit")).toBe(false);
  });
});

describe("Settings skills by kind of work", () => {
  const sections = () =>
    Array.from(container.querySelectorAll("section"), (s) => s.getAttribute("aria-label"));

  it("groups the skills by kind of work, this project's first", async () => {
    await render();
    expect(sections()).toEqual(["Coding skills", "Writing skills"]);
    expect(container.querySelector('section[aria-label="Writing skills"] h3')?.textContent).toBe("Writing · 2");

    store.fetch.mockResolvedValue(answer(skills, [], ["writing"]));
    await click("Refresh skills");
    expect(sections()).toEqual(["Writing skills", "Coding skills"]);
    expect(container.querySelector('section[aria-label="Writing skills"] h3')?.textContent).toBe("Writing · 2 · this project");
  });

  it("moves a skill to another kind of work in the engine", async () => {
    await render();
    await click("Kind of work for Other guide: Coding");
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((o) => o.textContent === "Testing");
    expect(option, "the menu offers every kind of work").toBeDefined();
    await act(async () => option!.click());
    expect(store.category).toHaveBeenCalledWith("Other guide", "testing");
  });

  it("saves this project's kinds of work and says what it did to Claude Code", async () => {
    store.project.mockResolvedValue({ categories: ["coding"], nameOnly: 3, settings: "D:/repo/.claude/settings.local.json" });
    await render();
    // What the engine answers once it has saved them.
    store.fetch.mockResolvedValue(answer(skills, [], ["coding"]));
    const coding = container.querySelector<HTMLButtonElement>('[aria-label="This project\'s kinds of work"] button:nth-child(2)')!;
    expect(coding.textContent).toBe("Coding");
    expect(coding.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector('[aria-label="This project\'s kinds of work"]')?.textContent).not.toContain("Other");
    await act(async () => coding.click());
    expect(store.project).toHaveBeenCalledWith("D:/repo", ["coding"]);
    expect(coding.getAttribute("aria-pressed")).toBe("true");
    expect(container.textContent).toContain("Claude Code sessions here list 3 other skills by name only (D:/repo/.claude/settings.local.json).");
  });

  it("says when the engine refuses a project's kinds of work", async () => {
    store.project.mockRejectedValue(new Error("memory engine answered 409: settings.local.json could not be read as JSON"));
    await render();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="This project\'s kinds of work"] button')!.click());
    expect(container.textContent).toContain("Could not save this project's kinds of work. memory engine answered 409");
  });
});
