// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import type { QueuedMessage } from "../../features/sessions/model/session";
import {
  handleAgentTool,
  type AdminRequest,
  type AdminResult,
  type AgentTerminal,
  type BrowserRead,
  type BrowserShot,
  type BrowserTab,
  type HiddenSecret,
  type PointerAnswer,
  type ProjectSecret,
  type RequestedSecret,
  type ShellState,
  type Watched,
} from "../../features/agent-app/model/agentTools";
import { emailHost } from "../../features/agent-app/model/agentEmail";
import { newProjectHost } from "../model/newProjectHost";
import {
  defaultResearchDeps,
  runResearch,
} from "../../features/chat/model/research/agentResearch";
import {
  chosenBrowserTab,
  openInBrowserTab,
  rustSpot,
  rustTarget,
  setBrowserTabView,
} from "../../features/browser/model/browserTabs";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import { newTerminalFile } from "../../features/workspace/model/layout";
import {
  addTerminalToDock,
  createProjectTerminal,
  findProjectTerminal,
  mapProjectTerminal,
} from "../../features/projects/model/projectTerminal";
import { sameProjectPath } from "../../features/projects/model/recents";
import { readTerminalOutput } from "../../features/terminal/model/terminalHistory";
import { getPtyStatus, writePty } from "../../platform/tauri/pty";
import { IS_WIN } from "../../platform/tauri/platform";
import type { OrchestrationHostInput } from "./orchestrationHostTypes";

type AgentToolDeps = Parameters<typeof handleAgentTool>[3];

function listProjectTerminalFiles(
  projectPath: string,
  input: OrchestrationHostInput,
): AgentTerminal[] {
  const files = [
    ...input.projectTerminalsRef.current.flatMap((dock) =>
      sameProjectPath(dock.projectPath, projectPath) ? dock.pane.files : [],
    ),
    ...input.tabsRef.current.flatMap((tab) =>
      [...tab.editorPanes, ...(tab.terminalPanes ?? [])].flatMap((pane) => pane.files),
    ),
  ];
  const seen = new Set<string>();
  return files
    .filter(
      (file) =>
        file.terminal &&
        sameProjectPath(file.projectCwd ?? file.cwd, projectPath) &&
        !seen.has(file.id) &&
        !!seen.add(file.id),
    )
    .map((file) => ({
      id: file.id,
      title: file.path,
      cwd: file.cwd,
      openedBy: file.openedBy,
      agent: !!file.terminalAgent,
    }));
}

function toPointerRequest(request: Parameters<AgentToolDeps["browser"]["pointer"]>[1]) {
  return {
    action: request.action,
    at: request.at ? rustSpot(request.at) : null,
    from: request.from ? rustSpot(request.from) : null,
    to: request.to ? rustSpot(request.to) : null,
    shape: request.shape ?? {},
    watch: request.watch ?? null,
    devUrl: request.devUrl ?? null,
  };
}

function toLookRequest(request: Parameters<AgentToolDeps["browser"]["look"]>[1]) {
  return {
    views: request.views,
    select: request.select ? rustTarget(request.select, request.select.text) : null,
    full: request.full,
    waitFor: request.waitFor ?? null,
    waitMs: request.waitMs ?? null,
    read: request.read,
    opened: request.opened,
  };
}

function createAgentBrowserDeps(): AgentToolDeps["browser"] {
  return {
    read: (tab) => invoke<BrowserRead>("browser_agent_read", { id: chosenBrowserTab(tab) }),
    act: (tab, action, target) =>
      invoke<string>("browser_agent_act", {
        id: chosenBrowserTab(tab),
        action,
        target: rustTarget(target, action === "type" ? target.find : target.text),
        text: action === "type" ? (target.text ?? null) : null,
      }),
    reload: (tab) => invoke<string>("browser_agent_reload", { id: chosenBrowserTab(tab) }),
    navigate: (tab, url) => invoke<void>("browser_agent_navigate", { id: tab, url }),
    pointer: (tab, request) =>
      invoke<PointerAnswer>("browser_agent_pointer", {
        id: chosenBrowserTab(tab),
        request: toPointerRequest(request),
      }),
    watch: (tab, request, devUrl) =>
      invoke<Watched>("browser_agent_watch", {
        id: chosenBrowserTab(tab),
        spec: request,
        devUrl: devUrl ?? null,
      }),
    snapshot: (tab, views, full, moment, target) =>
      invoke<BrowserShot[]>("browser_agent_snapshot", {
        id: chosenBrowserTab(tab),
        views,
        full,
        moment: moment ?? null,
        target: target ? { ...rustTarget(target, target.text), rect: target.rect ?? null } : null,
      }),
    pick: (tab, target) =>
      invoke<unknown>("browser_agent_pick", {
        id: chosenBrowserTab(tab),
        target: rustTarget(target, target.text),
      }),
    tabOf: chosenBrowserTab,
    tabs: () => invoke<BrowserTab[]>("browser_agent_tabs"),
    look: (tab, request) =>
      invoke<unknown>("browser_agent_look", { id: tab, request: toLookRequest(request) }),
    wait: (tab, what, timeoutMs) =>
      invoke<{ satisfied: boolean; waitedMs: number }>("browser_agent_wait", {
        id: chosenBrowserTab(tab),
        selector: what.selector ?? null,
        text: what.text ?? null,
        timeoutMs: timeoutMs ?? null,
      }),
    console: (tab) => invoke<unknown>("browser_agent_console", { id: chosenBrowserTab(tab) }),
    eval: (tab, script, devUrl) =>
      invoke<{ value: string }>("browser_agent_eval", {
        id: chosenBrowserTab(tab),
        script,
        devUrl: devUrl ?? null,
      }),
    view: (tab, view) => setBrowserTabView(chosenBrowserTab(tab), view),
  };
}

function askOwnerForAdminCommand(
  request: AdminRequest,
  signal: AbortSignal,
  input: OrchestrationHostInput,
): Promise<boolean> {
  if (input.adminAskPending.current) {
    return Promise.reject(
      new Error(
        "The owner is already being asked about another administrator command; try again shortly.",
      ),
    );
  }
  input.adminAskPending.current = true;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const answer = (allowed: boolean) => {
      if (settled) return;
      settled = true;
      input.adminAskPending.current = false;
      input.setAdminAsk(null);
      resolve(allowed);
    };
    signal.addEventListener("abort", () => answer(false));
    input.setAdminAsk({ request, answer });
  });
}

async function proposeOrchestrationForAgent(
  sessionId: string,
  request: QueuedMessage,
  input: OrchestrationHostInput,
): Promise<{ queued: true; resumed?: boolean } | { queued: false; reason: string }> {
  const session = input.sessionsRef.current.find((s) => s.id === sessionId);
  if (!session) return { queued: false, reason: "This session is not open in Watchman." };
  const existing = orchestrator.run(sessionId);
  if (existing?.status === "active") {
    return {
      queued: false,
      reason:
        "An orchestration run is already active in this session — supervise its workers with watchman control list, wait, or delegate.",
    };
  }
  if (existing?.status === "paused") {
    await orchestrator.resume(sessionId, existing.maxWorkers);
    return { queued: true, resumed: true };
  }
  if ((session.queuedMessages ?? []).some((m) => m.intent === "orchestrate")) {
    return { queued: false, reason: "An orchestration request is already queued in this session." };
  }
  input.setSessions((prev) =>
    prev.map((s) =>
      s.id === sessionId ? { ...s, queuedMessages: [...(s.queuedMessages ?? []), request] } : s,
    ),
  );
  return { queued: true };
}

export function buildAgentToolDeps(input: OrchestrationHostInput): AgentToolDeps {
  return {
    shell: IS_WIN ? "windows" : "posix",
    openTerminal: (projectPath, cwd, title, openedBy) => {
      const file = { ...newTerminalFile(cwd, title, projectPath), openedBy };
      input.setProjectTerminals((prev) =>
        findProjectTerminal(prev, projectPath)
          ? mapProjectTerminal(prev, projectPath, (dock) => addTerminalToDock(dock, file))
          : [
              ...prev,
              createProjectTerminal(projectPath, file, input.lastDockSideRef.current ?? "bottom"),
            ],
      );
      return file.id;
    },
    terminals: (projectPath) => listProjectTerminalFiles(projectPath, input),
    running: (id) =>
      getPtyStatus(id).then(
        () => true,
        () => false,
      ),
    shellState: (id) =>
      invoke<ShellState>("pty_shell_state", { id }).then((state) => ({
        busy: state.busy !== false,
        cwd: state.cwd ?? null,
      })),
    write: (id, data) => writePty(id, data),
    read: (id) => readTerminalOutput(id),
    guard: (sessionId, cwd, command, cwdIsStart) =>
      invoke<void>("agent_guard", { sessionId, cwd, command, cwdIsStart: !!cwdIsStart }),
    resolveCwd: (cwd, roots) => invoke<string>("agent_resolve_cwd", { cwd, roots }),
    openBrowser: openInBrowserTab,
    browser: createAgentBrowserDeps(),
    digest: (command) => invoke<string>("agent_command_digest", { command }),
    askOwner: (request, signal) => askOwnerForAdminCommand(request, signal, input),
    runAdmin: (command, cwd, approvedDigest) =>
      invoke<AdminResult>("agent_run_admin", { command, cwd, approvedDigest }),
    ...newProjectHost({
      pending: input.newProjectAskPending,
      setAsk: input.setNewProjectAsk,
      onProjectCreated: input.onProjectCreated,
    }),
    proposeOrchestration: (sessionId, request) =>
      proposeOrchestrationForAgent(sessionId, request, input),
    research: async (request) => runResearch(request, await defaultResearchDeps()),
    email: emailHost,
    secrets: {
      hide: (cwd, file, line) => invoke<HiddenSecret>("project_secret_hide", { cwd, file, line }),
      list: (cwd) => invoke<ProjectSecret[]>("project_secrets_list", { cwd }),
      request: (cwd, name, opts) =>
        invoke<RequestedSecret>("project_secret_request", {
          cwd,
          name,
          kind: opts?.kind,
          file: opts?.file,
          line: opts?.line,
          reason: opts?.reason,
        }),
      importEnv: (cwd) =>
        invoke("project_secrets_import_env", {
          cwd,
          stripFiles: false,
          includeProduction: true,
        }),
    },
    redact: async (cwd, answer) =>
      answer === undefined
        ? answer
        : JSON.parse(
            await invoke<string>("project_secrets_redact", {
              cwd,
              text: JSON.stringify(answer),
            }),
          ),
    wait: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  };
}
