// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadErrorNotices, resetErrorNoticesForTests } from "../../notifications/model/errorNotices";
import {
  addNotice,
  announceStart,
  folderKind,
  refusedText,
  resetStartLinesForTests,
  sortPicked,
  startLineDue,
  startNoticeText,
  type FolderKind,
} from "./startNotice";

/*
 * Telling the owner what is happening (the owner, 2026-11-12): when a folder is
 * added as a project, and when a session starts, as a card in the bottom-right
 * notice stack and never a line in the chat. Each case has its own words; none
 * of them is a dialog.
 */

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

beforeEach(() => {
  mocks.invoke.mockReset();
  resetStartLinesForTests();
  resetErrorNoticesForTests();
});

const NEW: FolderKind = { kind: "new" };
const EXISTING: FolderKind = { kind: "existing" };
const DESKTOP: FolderKind = { kind: "refused", why: "your Desktop folder" };

describe("the notice when a session starts", () => {
  // Fails if a new project's start does not say the agent asks first, writes the docs and proposes a layout before code.
  it("says a new project starts here", () => {
    expect(startNoticeText(NEW, "/Users/me/Projects/shop")).toBe(
      "Starting a new project here: the agent will ask you about it, write the docs and propose a folder layout before any code.",
    );
  });

  it("names the existing project", () => {
    expect(startNoticeText(EXISTING, "/Users/me/Projects/shop")).toBe("Working in the existing project shop.");
    expect(startNoticeText(EXISTING, "C:\\Users\\me\\code\\Billing App")).toBe(
      "Working in the existing project Billing App.",
    );
  });

  // Fails if a start in the Desktop, a drive or home does not say the agent confirms where to work first.
  it("says a start in a refused place confirms where to work first", () => {
    expect(startNoticeText(DESKTOP, "/Users/me/Desktop")).toBe(
      "Starting in your Desktop folder: the agent will confirm where to work first.",
    );
    expect(startNoticeText({ kind: "refused", why: "the top of a drive" }, "C:\\")).toBe(
      "Starting in the top of a drive: the agent will confirm where to work first.",
    );
    expect(startNoticeText({ kind: "refused", why: "your home folder" }, "~")).toBe(
      "Starting in your home folder: the agent will confirm where to work first.",
    );
  });

  // Fails if the notice comes more than once for a session, or for a chat the agent already answered.
  it("comes once, before the agent has answered", () => {
    expect(startLineDue("s1", false)).toBe(true);
    expect(startLineDue("s1", false)).toBe(false);
    expect(startLineDue("s2", true)).toBe(false);
    expect(startLineDue("s2", false)).toBe(true);
  });

  // Fails if the start goes anywhere but the notice stack's cards (the chat is not reachable from here), or loses its text.
  it("is one info card in the notice stack, with the same plain text", async () => {
    const shown = await announceStart("s1", "/Users/me/Projects/shop", false, async () => NEW);
    expect(shown).toBe(true);
    const cards = loadErrorNotices();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      key: "session-start:s1",
      tone: "info",
      title: startNoticeText(NEW, "/Users/me/Projects/shop"),
    });
  });

  // Fails if a second turn, an answered chat or a session the owner moved on from still raises a card.
  it("is raised once per session, at the start only, and not for a stale turn", async () => {
    const kindOf = vi.fn(async () => EXISTING);
    expect(await announceStart("s1", "/p/shop", false, kindOf)).toBe(true);
    expect(await announceStart("s1", "/p/shop", false, kindOf)).toBe(false);
    expect(await announceStart("s2", "/p/shop", true, kindOf)).toBe(false);
    expect(await announceStart("s3", "/p/shop", false, kindOf, () => false)).toBe(false);
    expect(loadErrorNotices().map((card) => card.key)).toEqual(["session-start:s1"]);
  });

  // Fails if an unknown kind (the disk side cannot be asked) still raises a card.
  it("says nothing where the kind is unknown", async () => {
    expect(await announceStart("s1", "/p/shop", false, async () => null)).toBe(false);
    expect(loadErrorNotices()).toHaveLength(0);
  });
});

describe("the card when a folder is added", () => {
  it("says a folder with no code starts as a new project", () => {
    const notice = addNotice(NEW, "/Users/me/Projects/shop");
    expect(notice?.title).toBe("shop starts as a new project");
    expect(notice?.detail).toContain("write the docs and propose a folder layout before any code");
  });

  it("says a folder with code is added as an existing project", () => {
    const notice = addNotice(EXISTING, "/Users/me/Projects/shop");
    expect(notice?.title).toBe("shop added");
    expect(notice?.detail).toBe("It already has code, so it is added as an existing project.");
  });

  // A refused folder is added by nothing, so it has no card: it has the dialog.
  it("has no card for a folder that is not added; the dialog says why and offers the way on", () => {
    expect(addNotice(DESKTOP, "/Users/me/Desktop")).toBeNull();
    const text = refusedText("~/Desktop", "your Desktop folder");
    expect(text).toContain("~/Desktop is your Desktop folder");
    expect(text).toContain("won't be added as a project");
    expect(text).toContain("start a new project here");
    expect(text).toContain("open a project that is in a folder inside it");
  });
});

describe("what a folder is", () => {
  // Fails if a Desktop, drive or home path is sent to the disk side instead of being refused at once.
  it("refuses a place by its path without asking the disk", async () => {
    for (const path of ["/Users/me/Desktop", "C:\\", "C:\\Users\\me\\Downloads", "~", "/home/me"]) {
      const kind = await folderKind(path);
      expect(kind?.kind, path).toBe("refused");
    }
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("asks the disk side about any other folder, which says new, existing or a link to a refused place", async () => {
    mocks.invoke.mockResolvedValueOnce(NEW).mockResolvedValueOnce(EXISTING).mockResolvedValueOnce(DESKTOP);
    expect(await folderKind("/Users/me/Projects/a")).toEqual(NEW);
    expect(await folderKind("/Users/me/Projects/b")).toEqual(EXISTING);
    expect(await folderKind("/Users/me/Projects/link-to-desktop")).toEqual(DESKTOP);
    expect(mocks.invoke).toHaveBeenCalledWith("project_folder_kind", { path: "/Users/me/Projects/a" });
  });

  it("says nothing where the disk side can't be asked", async () => {
    mocks.invoke.mockRejectedValue(new Error("not in the app"));
    expect(await folderKind("/Users/me/Projects/a")).toBeNull();
  });
});

describe("the folders the owner picked", () => {
  // Fails if a refused folder is added, or an addable one is held back or lost with its kind.
  it("sorts them into added, with what each is, and refused, with why", async () => {
    const kinds: Record<string, FolderKind | null> = {
      "/Users/me/Desktop": DESKTOP,
      "/Users/me/Projects/new-one": NEW,
      "/Users/me/Projects/old-one": EXISTING,
      "/Users/me/Projects/unknown": null,
    };
    const sorted = await sortPicked(Object.keys(kinds), async (folder) => kinds[folder]);
    expect(sorted.refused).toEqual([{ folder: "/Users/me/Desktop", why: "your Desktop folder" }]);
    expect(sorted.accepted).toEqual([
      { folder: "/Users/me/Projects/new-one", kind: NEW },
      { folder: "/Users/me/Projects/old-one", kind: EXISTING },
      { folder: "/Users/me/Projects/unknown", kind: null },
    ]);
  });

  it("adds nothing when only refused places were picked", async () => {
    mocks.invoke.mockResolvedValue(null);
    const sorted = await sortPicked(["C:\\", "/Users/me/Documents"]);
    expect(sorted.accepted).toEqual([]);
    expect(sorted.refused.map((item) => item.folder)).toEqual(["C:\\", "/Users/me/Documents"]);
  });
});
