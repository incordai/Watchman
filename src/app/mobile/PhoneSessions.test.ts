// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneSessions } from "./PhoneSessions";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

const now = Date.now();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "session_list_projects") {
      return [{ cwd: "/work/app", sessions: 1, updatedAt: now }];
    }
    if (command === "session_list_by_project") {
      expect(args).toEqual({ cwd: "/work/app" });
      return [
        {
          id: "s-1",
          cwd: "/work/app",
          harness: "claude",
          model: "claude:opus",
          runtimeMode: "supervised",
          title: "Fix login",
          createdAt: now,
          updatedAt: now,
        },
      ];
    }
    if (command === "session_get") {
      return {
        id: "s-1",
        cwd: "/work/app",
        harness: "claude",
        model: "claude:opus",
        modelSettings: {},
        runtimeMode: "supervised",
        title: "Fix login",
        // A Claude session with a shell row saved before its command: the
        // desktop's getSession reads Claude's own files to fill it in
        // (sessionStore.ts shellPlaceholderIds), which the bridge can't do.
        providerSessionId: "provider-1",
        blocks: [
          { id: "b1", role: "user", text: "Login fails after the update" },
          {
            id: "b2",
            role: "tool",
            text: "Shell",
            tool: { kind: "execute", callId: "call-1" },
          },
          { id: "b3", role: "assistant", text: "The token check was inverted." },
        ],
        createdAt: now,
        updatedAt: now,
      };
    }
    throw new Error(`not carried by the web bridge: ${command}`);
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function tap(text: string) {
  // By its text, or its label when it is only an icon (Back).
  const button = Array.from(container.querySelectorAll("button")).find(
    (item) =>
      item.getAttribute("aria-label") === text ||
      item.textContent?.includes(text),
  );
  if (!button) throw new Error(`nothing to tap: "${text}"`);
  act(() => button.click());
}

describe("phone sessions", () => {
  it("goes from a project to a session to its conversation, reading only", async () => {
    act(() => root.render(createElement(PhoneSessions)));
    await settle();
    expect(container.textContent).toContain("/work/app");

    tap("/work/app");
    await settle();
    expect(container.textContent).toContain("Fix login");

    tap("Fix login");
    await settle();
    expect(container.textContent).toContain("Login fails after the update");
    expect(container.textContent).toContain("The token check was inverted.");

    // Only what the bridge carries: nothing read from the provider's files,
    // nothing written back.
    expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual([
      "session_list_projects",
      "session_list_by_project",
      "session_get",
    ]);

    tap("Back");
    await settle();
    expect(container.textContent).toContain("Fix login");
  });

  it("says when a project can't be loaded and lets you try again", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("connection lost"));
    act(() => root.render(createElement(PhoneSessions)));
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "connection lost",
    );

    tap("Try again");
    await settle();
    expect(container.textContent).toContain("/work/app");
  });
});
