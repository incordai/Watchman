// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { COLD_SESSION_MS, type CloseConfirmation } from "../../features/sessions/model/closeSession";
import { DeleteSessionDialog } from "../../features/sessions/ui/DeleteSessionDialog";
import { SessionCard } from "./SidebarSessionCard";

// The card's X and the popup it opens, rendered for real.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const NOW = 10 * COLD_SESSION_MS;
let counter = 0;
const summary = (over: Partial<SessionSummary> = {}): SessionSummary => {
  counter += 1;
  return {
    id: `card-${counter}`,
    cwd: "/work/app",
    harness: "claude",
    model: "opus",
    runtimeMode: "default",
    title: "Clay orange logo",
    createdAt: 1,
    updatedAt: NOW - 2 * COLD_SESSION_MS,
    ...over,
  };
};

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

async function card(over: Partial<ComponentProps<typeof SessionCard>> = {}) {
  const props: ComponentProps<typeof SessionCard> = {
    session: summary(),
    isActive: false,
    isSelected: false,
    busy: false,
    done: false,
    linkedUpdate: false,
    needsApproval: false,
    now: NOW,
    onSelect: vi.fn(),
    onPrefetch: vi.fn(),
    onClose: vi.fn(),
    canClose: vi.fn(async () => true),
    onDelete: vi.fn(),
    ...over,
  };
  act(() => root.render(createElement(SessionCard, props)));
  await settle();
  return props;
}

const xButton = () => container.querySelector<HTMLButtonElement>("[data-close-session]");

describe("when the X is drawn", () => {
  it("is drawn on a cold chat that memory has saved", async () => {
    await card();
    expect(xButton()?.getAttribute("aria-label")).toBe("Remove Clay orange logo from Watchman");
  });

  it("is not drawn while the chat is working", async () => {
    const props = await card({ busy: true });
    expect(xButton()).toBeNull();
    expect(props.canClose).not.toHaveBeenCalled();
  });

  it("is not drawn while an approval waits, or a close is already running", async () => {
    await card({ needsApproval: true });
    expect(xButton()).toBeNull();
    await card({ session: summary(), closeStage: "closing" });
    expect(xButton()).toBeNull();
  });

  it("is not drawn on a chat active within the last hour", async () => {
    const props = await card({ session: summary({ updatedAt: NOW - COLD_SESSION_MS + 1 }) });
    expect(xButton()).toBeNull();
    expect(props.canClose).not.toHaveBeenCalled();
  });

  it("is not drawn when memory has not saved the chat", async () => {
    await card({ canClose: vi.fn(async () => false) });
    expect(xButton()).toBeNull();
  });

  it("is not drawn when the check fails", async () => {
    await card({
      canClose: vi.fn(async () => {
        throw new Error("engine down");
      }),
    });
    expect(xButton()).toBeNull();
  });

  it("is not drawn while the check is still running, on hover or anywhere else", async () => {
    let finish: (saved: boolean) => void = () => undefined;
    await card({ canClose: vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve))) });
    expect(xButton()).toBeNull();
    // Released, so the checks queued behind it in the next tests go ahead.
    finish(false);
  });

  it("is not drawn when the sidebar has no way to close, or no way to check", async () => {
    await card({ onClose: undefined });
    expect(xButton()).toBeNull();
    await card({ session: summary(), canClose: undefined });
    expect(xButton()).toBeNull();
  });

  it("goes when the chat changes and the new check says no", async () => {
    const id = summary().id;
    const canClose = vi.fn(async () => true);
    await card({ session: summary({ id }), canClose });
    expect(xButton()).not.toBeNull();
    canClose.mockResolvedValue(false);
    await card({ session: summary({ id, updatedAt: NOW - 3 * COLD_SESSION_MS }), canClose });
    expect(xButton()).toBeNull();
  });
});

describe("the X on a session card", () => {
  it("asks to remove that chat and does nothing else: no open, no drag, no delete", async () => {
    const props = await card();
    act(() => {
      xButton()?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      xButton()?.click();
    });
    expect(props.onClose).toHaveBeenCalledExactlyOnceWith(props.session.id);
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onPrefetch).not.toHaveBeenCalled();
    expect(props.onDelete).not.toHaveBeenCalled();
  });

  it("asks about a chat once, however many times the card draws", async () => {
    const props = await card();
    act(() => root.render(createElement(SessionCard, { ...props, now: NOW + 1 })));
    await settle();
    expect(props.canClose).toHaveBeenCalledOnce();
  });

  it("does not cover or sit inside the status label or the title", async () => {
    await card();
    const heading = container.querySelector("[data-session-select]");
    expect(heading?.textContent).toContain("Clay orange logo");
    expect(heading?.contains(xButton())).toBe(false);
  });

  it("says Closing… in place of the status while a close runs", async () => {
    await card({ closeStage: "closing" });
    expect(container.querySelector("[data-session-select]")?.textContent).toContain("Closing…");
  });

  it("is reachable without a hover: shown and larger on a touch screen, shown on hover or focus elsewhere", async () => {
    await card();
    const classes = xButton()?.className ?? "";
    expect(classes).toContain("[@media(hover:none)]:opacity-100");
    expect(classes).toContain("[@media(hover:none)]:pointer-events-auto");
    expect(classes).toContain("group-hover:opacity-100");
    expect(classes).toContain("group-focus-within:opacity-100");
  });

  it("leaves the Delete key as it was: it still deletes at once, with no popup", async () => {
    const props = await card();
    const row = container.querySelector<HTMLElement>("[data-session-select]");
    act(() => {
      row?.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    expect(props.onDelete).toHaveBeenCalledExactlyOnceWith(props.session.id);
    expect(props.onClose).not.toHaveBeenCalled();
  });
});

describe("the popup", () => {
  const confirmation = (over: Partial<CloseConfirmation> = {}): CloseConfirmation => ({
    title: "Clay orange logo",
    removal: { messages: 24, toolResults: 310, pastedFiles: 2, generatedImages: 1 },
    stays: { messages: 24, toolRecords: 297, claudeFile: "present" },
    worktree: { kind: "none" },
    ...over,
  });
  const render = (close: CloseConfirmation) => {
    const onClose = vi.fn();
    act(() => root.render(createElement(DeleteSessionDialog, { title: close.title, close, onClose })));
    return onClose;
  };
  const text = () => document.body.textContent ?? "";
  const button = (label: string) => [...document.querySelectorAll("button")].find((entry) => entry.textContent === label);

  it("states what leaves Watchman and what stays saved, from real numbers", () => {
    render(confirmation());
    expect(text()).toContain("24 messages, 310 tool results, 2 pasted files and 1 generated image");
    expect(text()).toContain("In Incord memory: 24 messages and 297 tool records.");
    expect(text()).toContain("In Claude: its own file for this chat is kept.");
    expect(text()).toContain("Nothing is removed from Incord memory or from Claude.");
    expect(text()).not.toContain("Memory is not changed");
  });

  it("says Claude's file was already cleaned, or is missing, when it is", () => {
    render(confirmation({ stays: { messages: 1, toolRecords: 1, claudeFile: "cleaned" } }));
    expect(text()).toContain("already cleaned after memory read it");
    render(confirmation({ stays: { messages: 1, toolRecords: 1, claudeFile: "missing" } }));
    expect(text()).toContain("there is no file for this chat");
  });

  it("names the worktree, the real target branch and the changed files, and warns about ignored files", () => {
    render(confirmation({ worktree: { kind: "clear", branch: "mc/feature", target: "release", project: "/p", path: "/t", head: "h", changed: 3 } }));
    expect(text()).toContain("Its worktree (mc/feature) will be merged into release (3 changed files) and cleared");
    expect(text()).toContain("Ignored files in it, such as build output or a .env file, are deleted with it");
  });

  it("says a shared or hand-made worktree stays", () => {
    render(confirmation({ worktree: { kind: "leave", why: "shared" } }));
    expect(text()).toContain("Its worktree stays: another chat uses it.");
    render(confirmation({ worktree: { kind: "leave", why: "hand-made" } }));
    expect(text()).toContain("an agent did not make it");
  });

  it("shows a refusal before the button and cannot be removed", () => {
    const onClose = render(confirmation({ worktree: { kind: "blocked", reason: "This worktree has uncommitted changes (mc/x)." } }));
    expect(text()).toContain("This worktree has uncommitted changes (mc/x).");
    expect(button("Remove from Watchman")?.disabled).toBe(true);
    act(() => button("Remove from Watchman")?.click());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("puts the focus on Keep, and Keep changes nothing", () => {
    const onClose = render(confirmation());
    expect(document.activeElement?.textContent).toBe("Keep");
    act(() => button("Keep")?.click());
    expect(onClose).toHaveBeenCalledExactlyOnceWith({ confirmed: false, deleteWorktree: false });
  });

  it("Remove from Watchman confirms, and never offers to delete a worktree itself", () => {
    const onClose = render(confirmation());
    expect(document.querySelector("input[type=checkbox]")).toBeNull();
    act(() => button("Remove from Watchman")?.click());
    expect(onClose).toHaveBeenCalledExactlyOnceWith({ confirmed: true, deleteWorktree: false });
  });

  it("the right-click Delete's dialog is unchanged: its worktree tick box is still there", () => {
    act(() =>
      root.render(createElement(DeleteSessionDialog, { title: "Clay", unusedWorktree: "/work/trees/x", onClose: vi.fn() })),
    );
    expect(document.querySelector("input[type=checkbox]")).not.toBeNull();
    expect(button("Delete session")).toBeDefined();
  });
});
