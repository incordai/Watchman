// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import { getSession } from "../../features/sessions/data/sessionStore";
import {
  readSessionTurns,
  registerCodingBridgeHost,
  summarizeOpenSessions,
} from "../../features/chat/model/codingBridge";
import { HARNESSES, type HarnessId } from "../../features/sessions/model/session";
import { isHarnessAvailable } from "../../integrations/harness/core/availability";
import {
  mergeModelSettings,
  modelsFor,
  preferredModelId,
  resolveModel,
} from "../../features/sessions/model/models";
import {
  loadSessionFolders,
  placeSessionInFolder,
  saveSessionFolders,
} from "../../features/sessions/model/sessionFolders";
import { loadRecents } from "../../features/projects/model/recents";
import { createWorktree, listWorktrees } from "../../features/source-control/model/worktrees";
import {
  NOTES_CHANGED_EVENT,
  normalizeNoteTags,
  noteTitle,
  upsertNote,
  type Note,
} from "../../features/notes";
import { notePreview } from "../../features/agent-app/model/agentApp";
import {
  attachOrchestrationWorkers,
  consolidateOrchestrationTabs,
} from "../../features/orchestration/model/orchestrationWorkspace";
import { onceEngineSettled } from "../../features/account/model/engineHost";
import { unlessServing } from "../../platform/tauri/serving";
import { isWebClient } from "../../platform/web/mode";
import { buildOrchestrationHost } from "./orchestrationHostLifecycle";
import { useWatchmanControlListener } from "./orchestrationControlBridge";
import { useOrchestrationWorkerAndProposalActions } from "./orchestrationProposalActions";
import type { OrchestrationHostInput } from "./orchestrationHostTypes";

export type { OrchestrationHostInput } from "./orchestrationHostTypes";

/*
 * THE ORCHESTRATION HOST (`App.tsx` Workspace): what the orchestrator
 * (`features/orchestration/model/orchestrator.ts`) runs through in this
 * window. It binds the host the orchestrator calls to create, integrate,
 * clean up, message, steer and stop worker sessions; keeps worker sessions
 * attached to their runs and their tabs consolidated; recovers a run left
 * mid-flight; answers the agents' app and admin requests (`agentApp.ts`,
 * `agentTools.ts`); and builds the worker list and actions the lead's pane
 * shows (`OrchestrationActions.tsx`). Sends turns through `useSubmitSession.ts`.
 */

export function useOrchestrationHost(input: OrchestrationHostInput) {
  const {
    sessions,
    setSessions,
    tabs,
    setTabs,
    activeTabId,
    setActiveTabId,
    orchestrationRuns,
    checkOpenWorktreeFiles,
    submitSession,
    onStop,
  } = input;

  useEffect(() => {
    setSessions((prev) => attachOrchestrationWorkers(prev, orchestrationRuns));
  }, [orchestrationRuns]);

  useEffect(() => {
    const next = consolidateOrchestrationTabs(tabs, activeTabId, orchestrationRuns);
    if (next.tabs !== tabs) setTabs(next.tabs);
    if (next.activeTabId !== activeTabId) setActiveTabId(next.activeTabId);
  }, [tabs, activeTabId, orchestrationRuns]);

  useLayoutEffect(() => {
    orchestrator.bind(buildOrchestrationHost(input));
  }, [checkOpenWorktreeFiles, submitSession, onStop]);

  useLayoutEffect(() => {
    registerCodingBridgeHost({
      listSessions: () => summarizeOpenSessions(input.sessionsRef.current),
      readSession: async (id, limit) => {
        const found =
          input.sessionsRef.current.find((s) => s.id === id) ?? (await getSession(id));
        if (!found || found.orchestrationLeadId) return null;
        return readSessionTurns(found, limit);
      },
      sendToSession: async (id, prompt) => {
        const target = await input.ensureOpenSessionRef.current(id);
        if (!target || target.orchestrationLeadId) {
          return { ok: false, detail: `Coding session ${id} is unavailable.` };
        }
        // Routes through submitSession -> automatically uses Smart Auto queue/steer + Haru intake!
        const accepted = await input.submitSessionRef.current(id, prompt, []);
        return accepted
          ? { ok: true, detail: `Submitted to ${target.title}.` }
          : { ok: false, detail: `Coding session ${target.title} could not accept the message.` };
      },
      draftToSession: async (id, prompt) => {
        const target = await input.ensureOpenSessionRef.current(id);
        if (!target || target.orchestrationLeadId) {
          return { ok: false, detail: `Coding session ${id} is unavailable.` };
        }
        const saved = flushSync(() => input.saveDraftRef.current(id, prompt, []));
        return saved
          ? { ok: true, detail: `Drafted in ${target.title}.` }
          : { ok: false, detail: `Could not save draft in ${target.title}.` };
      },
      listProjects: () => {
        const out: Array<{ cwd: string; name: string }> = [];
        const seen = new Set<string>();
        const push = (cwd: string, name?: string) => {
          const clean = cwd.trim();
          if (!clean) return;
          const key = clean.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
          if (!key || key.endsWith("/chat-workspace") || seen.has(key)) return;
          seen.add(key);
          const fallback = clean.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || clean;
          out.push({ cwd: clean, name: name?.trim() || fallback });
        };
        if (input.projectCwdRef.current) push(input.projectCwdRef.current);
        for (const s of input.sessionsRef.current) {
          if (!s.orchestrationLeadId) push(s.cwd);
        }
        for (const r of loadRecents()) {
          push(r.path);
        }
        return out;
      },
      listModels: () =>
        HARNESSES.map((harness) => ({
          harness,
          available: isHarnessAvailable(harness),
          defaultModel: preferredModelId(harness),
          models: modelsFor(harness).map((m) => ({ id: m.id, name: m.name })),
        })),
      startSession: async (args) => {
        const requestedHarness = (args.harness ?? "").trim().toLowerCase() as HarnessId;
        const chosenHarness: HarnessId =
          HARNESSES.includes(requestedHarness) && isHarnessAvailable(requestedHarness)
            ? requestedHarness
            : (HARNESSES.find((h) => isHarnessAvailable(h)) ?? "claude");
        const model = args.model?.trim()
          ? (modelsFor(chosenHarness).find((m) => m.id === args.model?.trim()) ??
            resolveModel(chosenHarness, preferredModelId(chosenHarness)))
          : resolveModel(chosenHarness, preferredModelId(chosenHarness));
        const sessionId = `uma-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const workspaceMode = args.workspaceMode === "worktree" ? "worktree" : "current";
        await input.launchQuickSessionRef.current(
          {
            cwd: args.cwd,
            prompt: args.prompt,
            ...(args.draft ? { draft: true } : {}),
            harness: chosenHarness,
            model: model.id,
            modelSettings: mergeModelSettings(model, {}),
            runtimeMode: "auto-accept-edits",
            reveal: args.reveal ?? true,
            workspaceMode,
            ...(workspaceMode === "current" && args.worktreeCwd ? { worktreeCwd: args.worktreeCwd } : {}),
            ...(workspaceMode === "worktree" && args.worktreeBase ? { worktreeBase: args.worktreeBase } : {}),
            origin: "automated:agent_start",
          },
          sessionId,
          undefined,
          args.reveal ?? true,
        );
        return {
          ok: true,
          sessionId,
          mode: args.draft ? "drafted" : "started",
          detail: args.draft
            ? `Saved new draft coding session (${sessionId}) in ${args.cwd} using ${chosenHarness}/${model.id}.`
            : `Started new coding session (${sessionId}) in ${args.cwd} using ${chosenHarness}/${model.id}.`,
        };
      },
      listWorktrees: async (cwd) => {
        const res = await listWorktrees(cwd);
        return (res.worktrees ?? []).map((w) => ({
          path: w.path,
          branch: w.branch || undefined,
          isMain: w.isMain,
        }));
      },
      createWorktree: async (cwd, branch, base = "HEAD", existing = false) => {
        const created = await createWorktree(cwd, branch, base, existing);
        return {
          ok: true,
          path: created.path,
          branch: created.branch || branch,
          detail: `Created worktree at ${created.path} on branch ${created.branch || branch}.`,
        };
      },
      listFolders: (cwd) =>
        loadSessionFolders(cwd).map(({ id, name, sessionIds }) => ({ id, name, sessionIds })),
      moveSessionToFolder: ({ cwd, sessionId, folderId, newFolderName }) => {
        if (!folderId && !newFolderName) {
          return { ok: false, detail: "Provide folder_id or new_folder_name." };
        }
        const folders = loadSessionFolders(cwd);
        if (folderId && !folders.some((f) => f.id === folderId)) {
          return { ok: false, detail: `Folder "${folderId}" was not found in ${cwd}.` };
        }
        const next = placeSessionInFolder(
          folders,
          sessionId,
          folderId ? { kind: "existing", folderId } : { kind: "new", name: newFolderName! },
        );
        saveSessionFolders(cwd, next);
        const placed = next.find((f) => f.sessionIds.includes(sessionId));
        return {
          ok: true,
          folderId: placed?.id,
          folderName: placed?.name,
          detail: `Moved session ${sessionId} into folder "${placed?.name ?? newFolderName ?? folderId}".`,
        };
      },
      listNotes: async () => {
        const notes = await invoke<Note[]>("notes_list");
        return (notes ?? []).map((n) => ({
          id: n.id,
          title: n.title,
          preview: notePreview(n.body),
          tags: n.tags,
          sourceCwd: n.sourceCwd,
          updatedAt: n.updatedAt,
        }));
      },
      readNote: async (id) => {
        const note = await invoke<Note | null>("notes_get", { id });
        if (!note) return null;
        return {
          id: note.id,
          title: note.title,
          body: note.body,
          tags: note.tags,
          sourceCwd: note.sourceCwd,
          updatedAt: note.updatedAt,
        };
      },
      saveNote: async ({ id, title, body, tags, sourceCwd }) => {
        const cleanTags = tags ? normalizeNoteTags(tags) : undefined;
        if (id) {
          const existing = await invoke<Note | null>("notes_get", { id });
          if (!existing) return { ok: false, detail: `Note "${id}" was not found.` };
          const saved = await upsertNote({
            id,
            title: title ?? existing.title,
            body: body ?? existing.body,
            tags: cleanTags ?? existing.tags,
          });
          window.dispatchEvent(new Event(NOTES_CHANGED_EVENT));
          return { ok: true, id: saved.id, title: saved.title, detail: `Updated note "${saved.title}" (${saved.id}).` };
        }
        const textBody = (body ?? "").replace(/\r\n?/g, "\n");
        if (!textBody.trim()) return { ok: false, detail: "notes_write requires non-empty body when creating a note." };
        const createdId = `uma-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const saved = await upsertNote({
          id: createdId,
          title: title || noteTitle(textBody),
          body: textBody,
          tags: cleanTags ?? ["uma"],
          ...(sourceCwd ? { sourceCwd } : {}),
        });
        window.dispatchEvent(new Event(NOTES_CHANGED_EVENT));
        return { ok: true, id: saved.id, title: saved.title, detail: `Saved note "${saved.title}" (${saved.id}).` };
      },
    });
    return () => registerCodingBridgeHost(null);
  }, []);

  useEffect(() => {
    if (isWebClient()) return;
    return unlessServing(() =>
      onceEngineSettled(() => void orchestrator.recoverUnfinished().catch(console.error)),
    );
  }, []);

  useEffect(() => {
    orchestrator.sync();
  }, [sessions]);

  useWatchmanControlListener(input);

  return useOrchestrationWorkerAndProposalActions(input);
}
