// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { DeleteSessionDialog } from "../../features/sessions/ui/DeleteSessionDialog";
import { SessionCard } from "./SidebarSessionCard";

// The card's X and the popup it can open, rendered for real.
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

const session: SessionSummary = {
  id: "s1",
  cwd: "/work/app",
  harness: "claude",
  model: "opus",
  runtimeMode: "default",
  title: "Clay orange logo",
  createdAt: 1,
  updatedAt: 2,
};

function card(over: Partial<ComponentProps<typeof SessionCard>> = {}) {
  const props: ComponentProps<typeof SessionCard> = {
    session,
    isActive: false,
    isSelected: false,
    busy: false,
    done: false,
    linkedUpdate: false,
    needsApproval: false,
    now: 1_000_000,
    onSelect: vi.fn(),
    onPrefetch: vi.fn(),
    onClose: vi.fn(),
    onDelete: vi.fn(),
    ...over,
  };
  act(() => root.render(createElement(SessionCard, props)));
  return props;
}

const xButton = () => container.querySelector<HTMLButtonElement>("[data-close-session]");

describe("the X on a session card", () => {
  it("is there, labelled with the title, only when the sidebar can close chats", () => {
    card();
    expect(xButton()?.getAttribute("aria-label")).toBe("Close Clay orange logo");
    card({ onClose: undefined });
    expect(xButton()).toBeNull();
  });

  it("asks to close that chat and does nothing else: no open, no drag, no delete", () => {
    const props = card();
    act(() => {
      xButton()?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      xButton()?.click();
    });
    expect(props.onClose).toHaveBeenCalledExactlyOnceWith("s1");
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onPrefetch).not.toHaveBeenCalled();
    expect(props.onDelete).not.toHaveBeenCalled();
  });

  it("does not cover or sit inside the status label or the title", () => {
    card({ busy: true });
    const x = xButton();
    const heading = container.querySelector("[data-session-select]");
    expect(heading?.textContent).toContain("Working...");
    expect(heading?.textContent).toContain("Clay orange logo");
    expect(heading?.contains(x)).toBe(false);
    expect(x?.textContent).toBe("");
  });

  it("is reachable without a hover: shown and larger on a touch screen, shown on hover or focus elsewhere", () => {
    card();
    const classes = xButton()?.className ?? "";
    expect(classes).toContain("[@media(hover:none)]:opacity-100");
    expect(classes).toContain("[@media(hover:none)]:pointer-events-auto");
    expect(classes).toContain("group-hover:opacity-100");
    expect(classes).toContain("group-focus-within:opacity-100");
  });

  it("says Saving to memory… while memory is asked, in place of the status, and cannot start a second close", () => {
    const props = card({ busy: true, closeStage: "saving" });
    const heading = container.querySelector("[data-session-select]");
    expect(heading?.textContent).toContain("Saving to memory…");
    expect(heading?.textContent).not.toContain("Working...");
    expect(xButton()?.disabled).toBe(true);
    act(() => xButton()?.click());
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("says Closing… once memory has confirmed, and the card returns to normal when the stage clears", () => {
    card({ closeStage: "closing" });
    expect(container.querySelector("[data-session-select]")?.textContent).toContain("Closing…");
    card({ busy: true });
    expect(container.querySelector("[data-session-select]")?.textContent).toContain("Working...");
    expect(xButton()?.disabled).toBe(false);
  });

  it("leaves the Delete key as it was: it still deletes at once, with no popup", () => {
    const props = card();
    const row = container.querySelector<HTMLElement>("[data-session-select]");
    act(() => {
      row?.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    expect(props.onDelete).toHaveBeenCalledExactlyOnceWith("s1");
    expect(props.onClose).not.toHaveBeenCalled();
  });
});

describe("the close popup", () => {
  const render = (close: ComponentProps<typeof DeleteSessionDialog>["close"]) => {
    const onClose = vi.fn();
    act(() => root.render(createElement(DeleteSessionDialog, { title: "Clay orange logo", close, onClose })));
    return onClose;
  };
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find((entry) => entry.textContent === label);

  it("says the agent will be stopped first, and offers Keep or Stop and close, with no tick box", () => {
    render({ title: "Clay orange logo", agentWorking: true });
    expect(document.body.textContent).toContain("Its agent is working. It will be stopped first.");
    expect(document.body.textContent).toContain("Memory is not changed");
    expect(document.querySelector("input[type=checkbox]")).toBeNull();
    expect(button("Keep")).toBeDefined();
    expect(button("Stop and close")).toBeDefined();
  });

  it("Keep changes nothing: it answers not confirmed", () => {
    const onClose = render({ title: "Clay orange logo", agentWorking: true });
    act(() => button("Keep")?.click());
    expect(onClose).toHaveBeenCalledExactlyOnceWith({ confirmed: false, deleteWorktree: false });
  });

  it("Stop and close confirms, and never offers to delete a worktree", () => {
    const onClose = render({ title: "Clay orange logo", agentWorking: true });
    act(() => button("Stop and close")?.click());
    expect(onClose).toHaveBeenCalledExactlyOnceWith({ confirmed: true, deleteWorktree: false });
  });

  it("the right-click Delete's dialog is unchanged: its worktree tick box is still there", () => {
    act(() =>
      root.render(
        createElement(DeleteSessionDialog, { title: "Clay", unusedWorktree: "/work/trees/x", onClose: vi.fn() }),
      ),
    );
    expect(document.querySelector("input[type=checkbox]")).not.toBeNull();
    expect(button("Delete session")).toBeDefined();
  });
});
