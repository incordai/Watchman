// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AppErrorBoundary } from "./AppErrorBoundary";

it("shows the error and recovers on Try again instead of leaving a blank window", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let broken = true;
  const Child = () => {
    if (broken) throw new Error("transcript row exploded");
    return createElement("p", null, "app is back");
  };
  try {
    act(() => root.render(createElement(AppErrorBoundary, null, createElement(Child))));
    expect(container.querySelector("[role=alert]")?.textContent).toContain(
      "transcript row exploded",
    );

    broken = false;
    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    )!;
    act(() => retry.click());
    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(container.textContent).toBe("app is back");
  } finally {
    act(() => root.unmount());
    container.remove();
    quiet.mockRestore();
    vi.unstubAllGlobals();
  }
});
