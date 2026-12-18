// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { InboxPage } from "./InboxSettings";
import { loadHiddenLinearTeamIds } from "../../inbox/model/linear";
import { loadErrorNotices, resetErrorNoticesForTests } from "../../notifications/model/errorNotices";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => path,
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
/** What each inbox source's backend answers in a test; unset commands resolve to nothing. */
let answers: Record<string, (args: Record<string, string>) => unknown>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetErrorNoticesForTests();
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  answers = {
    gitlab_status: () => ({ connected: false, url: "https://gitlab.com" }),
    azure_devops_status: () => ({ connected: false, url: "" }),
    linear_status: () => ({ connected: false }),
  };
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command, args) =>
    answers[command]?.((args ?? {}) as Record<string, string>),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function renderInbox() {
  await act(async () =>
    root.render(createElement(InboxPage, { cwd: "/repo", recents: [] })),
  );
}

const TAB_LABELS: Record<string, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  azuredevops: "ADO",
  jira: "Jira",
  linear: "Linear",
};

async function openTab(id: string) {
  const label = TAB_LABELS[id];
  if (!label) return;
  const tab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (node) => node.textContent?.trim() === label,
  );
  if (tab && tab.getAttribute("aria-selected") !== "true") {
    await act(async () => tab.click());
  }
}

/** The settings card for one inbox source, by its group id. */
function card(id: string): HTMLElement {
  const node = container.querySelector<HTMLElement>(`[data-setting-id="${id}"]`);
  expect(node).not.toBeNull();
  return node!;
}

function field(label: string): HTMLInputElement {
  const node = container.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`,
  );
  expect(node).not.toBeNull();
  return node!;
}

function buttonIn(scope: HTMLElement, text: string): HTMLButtonElement {
  const node = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === text,
  );
  expect(node).toBeDefined();
  return node!;
}

async function type(label: string, value: string) {
  const input = field(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("GitLab", () => {
  it("connects with a token, shows the instance, and disconnects", async () => {
    answers.gitlab_set_config = ({ url, token }) => ({
      connected: Boolean(token),
      url,
    });
    await renderInbox();
    await openTab("gitlab");
    const gitlab = card("gitlab");
    expect(field("GitLab URL").value).toBe("https://gitlab.com");
    expect(field("GitLab access token").placeholder).toBe("glpat-…");
    expect(buttonIn(gitlab, "Connect").disabled).toBe(true);

    await type("GitLab URL", "https://gitlab.example.com");
    await type("GitLab access token", "glpat-secret");
    await act(async () => buttonIn(gitlab, "Connect").click());
    expect(invoke).toHaveBeenCalledWith("gitlab_set_config", {
      url: "https://gitlab.example.com",
      token: "glpat-secret",
    });
    expect(gitlab.textContent).toContain("https://gitlab.example.com");
    expect(container.querySelector('input[aria-label="GitLab access token"]')).toBeNull();

    await act(async () => buttonIn(gitlab, "Disconnect").click());
    expect(invoke).toHaveBeenCalledWith("gitlab_set_config", {
      url: "https://gitlab.example.com",
      token: "",
    });
    expect(field("GitLab access token").value).toBe("");
  });

  it("shows a rejected token without claiming a connection", async () => {
    answers.gitlab_set_config = () => {
      throw new Error("GitLab token rejected");
    };
    await renderInbox();
    await openTab("gitlab");
    const gitlab = card("gitlab");
    await type("GitLab access token", "glpat-bad");
    await act(async () => buttonIn(gitlab, "Connect").click());
    expect(loadErrorNotices().some((n) => n.say.includes("GitLab token rejected") || n.detail.includes("GitLab token rejected"))).toBe(true);
    expect(gitlab.textContent).not.toContain("GitLab token rejected");
    expect(field("GitLab access token").value).toBe("glpat-bad");
  });

  it("connects with Enter in the token field", async () => {
    answers.gitlab_set_config = ({ url }) => ({ connected: true, url });
    await renderInbox();
    await openTab("gitlab");
    await type("GitLab access token", "glpat-enter");
    await act(async () =>
      field("GitLab access token").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    expect(invoke).toHaveBeenCalledWith("gitlab_set_config", {
      url: "https://gitlab.com",
      token: "glpat-enter",
    });
    expect(buttonIn(card("gitlab"), "Disconnect")).toBeDefined();
  });

  it("reports a status check that fails", async () => {
    answers.gitlab_status = () => {
      throw new Error("credential store locked");
    };
    await renderInbox();
    await openTab("gitlab");
    expect(loadErrorNotices().some((n) => n.say.includes("credential store locked") || n.detail.includes("credential store locked"))).toBe(true);
    expect(card("gitlab").textContent).not.toContain("credential store locked");
  });
});

describe("ADO", () => {
  it("keeps the organization URL when the backend reports none", async () => {
    answers.azure_devops_status = () => ({ connected: true, url: "" });
    answers.azure_devops_set_config = () => ({ connected: false, url: "" });
    await renderInbox();
    await openTab("azuredevops");
    const ado = card("azuredevops");
    expect(ado.textContent).toContain("https://dev.azure.com/myorg");

    await act(async () => buttonIn(ado, "Disconnect").click());
    expect(invoke).toHaveBeenCalledWith("azure_devops_set_config", {
      url: "https://dev.azure.com/myorg",
      token: "",
    });
    expect(field("Azure DevOps organization URL").value).toBe(
      "https://dev.azure.com/myorg",
    );
    expect(field("Azure DevOps personal access token").placeholder).toBe("PAT…");
  });

  it("shows the organization the backend reports and connects with a token", async () => {
    answers.azure_devops_status = () => ({
      connected: false,
      url: "https://dev.azure.com/acme",
    });
    answers.azure_devops_set_config = ({ url }) => ({ connected: true, url });
    await renderInbox();
    await openTab("azuredevops");
    const ado = card("azuredevops");
    expect(field("Azure DevOps organization URL").value).toBe(
      "https://dev.azure.com/acme",
    );
    await type("Azure DevOps personal access token", "pat-secret");
    await act(async () => buttonIn(ado, "Connect").click());
    expect(invoke).toHaveBeenCalledWith("azure_devops_set_config", {
      url: "https://dev.azure.com/acme",
      token: "pat-secret",
    });
    expect(buttonIn(ado, "Disconnect")).toBeDefined();
  });
});

describe("Linear", () => {
  const teams = [
    { id: "t1", key: "ENG", name: "Engineering" },
    { id: "t2", key: "", name: "Design" },
  ];

  it("lists teams once connected and keeps unchecked ones out of the inbox", async () => {
    answers.linear_status = () => ({ connected: true });
    answers.linear_list_teams = () => teams;
    answers.linear_set_token = () => ({ connected: false });
    await renderInbox();
    await openTab("linear");
    const linear = card("linear");
    expect(linear.textContent).toContain("Unchecked teams stay out of the inbox.");
    const engineering = buttonIn(linear, "EngineeringENG");
    expect(engineering.querySelector("svg")).not.toBeNull();
    expect(buttonIn(linear, "Design")).toBeDefined();

    await act(async () => engineering.click());
    expect(loadHiddenLinearTeamIds()).toEqual(["t1"]);
    expect(buttonIn(linear, "EngineeringENG").querySelector("svg")).toBeNull();
    await act(async () => buttonIn(linear, "EngineeringENG").click());
    expect(loadHiddenLinearTeamIds()).toEqual([]);

    await act(async () => buttonIn(linear, "Disconnect").click());
    expect(invoke).toHaveBeenCalledWith("linear_set_token", { token: "" });
    expect(linear.textContent).not.toContain("Teams");
    expect(field("Linear API key").placeholder).toBe("lin_api_…");
  });

  it("connects with an API key, then loads the teams", async () => {
    answers.linear_set_token = () => ({ connected: true });
    answers.linear_list_teams = () => teams;
    await renderInbox();
    await openTab("linear");
    const linear = card("linear");
    expect(linear.textContent).not.toContain("Teams");
    await type("Linear API key", "lin_api_secret");
    await act(async () => buttonIn(linear, "Connect").click());
    expect(invoke).toHaveBeenCalledWith("linear_set_token", {
      token: "lin_api_secret",
    });
    expect(linear.textContent).toContain("Engineering");
    expect(buttonIn(linear, "Disconnect")).toBeDefined();
  });

  it("stays disconnected without an error when the status check fails", async () => {
    answers.linear_status = () => {
      throw new Error("offline");
    };
    await renderInbox();
    await openTab("linear");
    const linear = card("linear");
    expect(linear.textContent).not.toContain("offline");
    expect(field("Linear API key").value).toBe("");
  });
});
