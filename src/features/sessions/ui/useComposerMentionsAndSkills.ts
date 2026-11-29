// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
  type RefObject,
} from "react";
import { resizeComposer } from "../model/composerResize";
import {
  loadProjectFiles,
  peekProjectFiles,
  recentOpenedFiles,
  subscribeProjectFiles,
} from "../../files/model/fileIndex";
import {
  mentionLabel,
  mentionTokenAt,
  rankMentionFiles,
  replaceMentionToken,
  sharedMentionIndex,
  type MentionIndex,
  type MentionToken,
} from "../../files/model/fileMentions";
import type { ProjectFile } from "../../../platform/tauri/fs";
import { looksLikeProject } from "../../projects/model/recents";
import type { Attachment, HarnessId } from "../model/session";
import {
  createBlankSkill,
  hasNativeCommands,
  rankSkills,
  replaceSlashToken,
  slashTokenAt,
  type Skill,
  type SlashToken,
} from "../../skills/model/skills";
import {
  loadNotesEnabled,
  subscribeNotesEnabled,
} from "../../settings/model/settings";
import {
  isNoteMentionPath,
  loadNotes,
  notesAsProjectFiles,
  peekNotes,
  rankNoteFiles,
  type Note,
} from "../../notes";
import { useComposerSkills } from "./useComposerSkills";
import { PLAN_COMMAND } from "../model/plan";
import { OPERATOR_COMMAND } from "../model/operatorCommand";
import { ORCHESTRATOR_COMMAND } from "../model/orchestratorCommand";
import { DRAFT_COMMAND } from "../model/draftCommand";
import { leadingModeCommand, MODE_COMMAND_INDENT } from "./modeCommands";
import {
  BTW_COMMAND,
  consumeBtwPrefix,
  supportsBtwHarness,
} from "../model/btw";
import { COMPACT_COMMAND } from "../model/compact";
import { SESSION_FOLDER_COMMAND } from "../model/sessionFolderCommand";
import {
  loadSessionFolders,
  type SessionFolder,
  type SessionFolderTarget,
} from "../model/sessionFolders";

function buildSlashCatalog(
  skills: Skill[],
  harness: HarnessId,
  hideTopBar: boolean,
  canSaveDraft: boolean,
  hasSaveDraftHandler: boolean,
): Skill[] {
  return [
    SESSION_FOLDER_COMMAND,
    OPERATOR_COMMAND,
    ...(hideTopBar ? [] : [ORCHESTRATOR_COMMAND]),
    PLAN_COMMAND,
    ...(canSaveDraft && hasSaveDraftHandler ? [DRAFT_COMMAND] : []),
    COMPACT_COMMAND,
    ...(supportsBtwHarness(harness) ? [BTW_COMMAND] : []),
    ...skills.filter(
      (skill) =>
        ![OPERATOR_COMMAND.name, "mono", "watchman"].includes(skill.name) &&
        (skill.kind === "native" ||
          (skill.name !== PLAN_COMMAND.name &&
            skill.name !== COMPACT_COMMAND.name &&
            skill.name !== SESSION_FOLDER_COMMAND.name &&
            skill.name !== ORCHESTRATOR_COMMAND.name &&
            skill.name !== DRAFT_COMMAND.name &&
            skill.name !== BTW_COMMAND.name)),
    ),
  ];
}

function useComposerFilesAndNotes(
  enabled: boolean,
  cwd: string,
  executionCwd: string,
  mention: MentionToken | null,
) {
  const fileCwd = enabled ? executionCwd : "";
  const [files, setFiles] = useState<ProjectFile[]>(() => peekProjectFiles(fileCwd) ?? []);
  const notesEnabled = useSyncExternalStore(subscribeNotesEnabled, loadNotesEnabled, () => true);
  const [notes, setNotes] = useState<Note[]>(() => peekNotes() ?? []);
  const mentionOpen = mention !== null && (looksLikeProject(cwd) || notesEnabled);

  useEffect(() => {
    let cancelled = false;
    const apply = (next: ProjectFile[]) => {
      if (!cancelled) setFiles(next);
    };
    apply(peekProjectFiles(fileCwd) ?? []);
    if (!fileCwd) return;
    void loadProjectFiles(fileCwd, mentionOpen).then(apply).catch(() => undefined);
    const unsub = subscribeProjectFiles(() => {
      const next = peekProjectFiles(fileCwd);
      if (next) apply(next);
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [fileCwd, mentionOpen]);

  useEffect(() => {
    if (!mentionOpen || !notesEnabled) return;
    let cancelled = false;
    void loadNotes().then((next) => {
      if (!cancelled) setNotes(next);
    });
    return () => {
      cancelled = true;
    };
  }, [mentionOpen, notesEnabled]);

  const mentionIndex = useMemo(
    () => sharedMentionIndex(files, notesEnabled ? notesAsProjectFiles(notes) : []),
    [files, notes, notesEnabled],
  );
  const rankedFiles = useMemo(() => {
    if (!mentionOpen) return [];
    const fileHits = looksLikeProject(executionCwd)
      ? rankMentionFiles(files, mention?.query ?? "", recentOpenedFiles(executionCwd))
      : [];
    const noteHits = notesEnabled ? rankNoteFiles(notes, mention?.query ?? "") : [];
    const seen = new Set(noteHits.map((file) => file.path));
    return [...noteHits, ...fileHits.filter((file) => !seen.has(file.path))];
  }, [executionCwd, files, mention?.query, mentionOpen, notes, notesEnabled]);

  return { notesEnabled, mentionOpen, mentionIndex, rankedFiles };
}

function applyTextareaReplacement(
  el: HTMLTextAreaElement,
  next: string,
  tokenStart: number,
  insertedLength: number,
  attachments: Attachment[],
  setDraft: (next: string) => void,
  syncHasValue: (text: string, files: Attachment[]) => void,
) {
  el.value = next;
  resizeComposer(el);
  let cursor = tokenStart + insertedLength + 1;
  if (next[cursor] === " ") cursor += 1;
  el.setSelectionRange(cursor, cursor);
  setDraft(next);
  syncHasValue(next, attachments);
}

function runBlankSkillCreation(opts: {
  executionCwd: string;
  name: string;
  scope: "project" | "user";
  ref: RefObject<HTMLTextAreaElement | null>;
  slashRef: MutableRefObject<SlashToken | null>;
  attachmentsRef: MutableRefObject<Attachment[]>;
  setDraft: (next: string) => void;
  syncHasValue: (text: string, files: Attachment[]) => void;
  setCreateBusy: (busy: boolean) => void;
  setCreateError: (error: string | null) => void;
  setCreatingSkill: (creating: boolean) => void;
  setSlash: (token: SlashToken | null) => void;
  refreshSkills: () => Promise<unknown>;
  onOpenFile?: (path: string) => void;
}) {
  opts.setCreateBusy(true);
  opts.setCreateError(null);
  void createBlankSkill({ cwd: opts.executionCwd, name: opts.name, scope: opts.scope })
    .then((path) => {
      const el = opts.ref.current;
      const token = opts.slashRef.current;
      if (el && token) {
        const rest = el.value.slice(token.end).replace(/^\s/, "");
        const next = `${el.value.slice(0, token.start)}${rest}`;
        el.value = next;
        resizeComposer(el);
        el.setSelectionRange(token.start, token.start);
        opts.setDraft(next);
        opts.syncHasValue(next, opts.attachmentsRef.current);
      }
      opts.setCreatingSkill(false);
      opts.setSlash(null);
      opts.setCreateError(null);
      void opts.refreshSkills().catch(() => undefined);
      if (path) opts.onOpenFile?.(path);
      el?.focus();
    })
    .catch((err: unknown) => opts.setCreateError(err instanceof Error ? err.message : String(err)))
    .finally(() => opts.setCreateBusy(false));
}

function usePickerActiveClamping(
  cwd: string,
  slashQuery: string | undefined,
  rankedSkillsLength: number,
  mentionQuery: string | undefined,
  rankedFilesLength: number,
  setSkillActive: (updater: number | ((idx: number) => number)) => void,
  setMentionActive: (updater: number | ((idx: number) => number)) => void,
  setSessionFolderOpen: (open: boolean) => void,
  setSessionFolderSelected: (selected: boolean) => void,
) {
  useEffect(() => setSkillActive(0), [slashQuery, cwd]);
  useEffect(() => {
    setSessionFolderOpen(false);
    setSessionFolderSelected(false);
  }, [cwd]);
  useEffect(() => {
    setSkillActive((idx) => (rankedSkillsLength === 0 ? 0 : Math.min(idx, rankedSkillsLength - 1)));
  }, [rankedSkillsLength]);
  useEffect(() => setMentionActive(0), [mentionQuery, cwd]);
  useEffect(() => {
    setMentionActive((idx) => (rankedFilesLength === 0 ? 0 : Math.min(idx, rankedFilesLength - 1)));
  }, [rankedFilesLength]);
}

type UseComposerMentionsOpts = {
  ref: RefObject<HTMLTextAreaElement | null>;
  enabled: boolean;
  harness: HarnessId;
  cwd: string;
  executionCwd: string;
  sessionId?: string;
  hideTopBar: boolean;
  canSaveDraft: boolean;
  hasSaveDraftHandler: boolean;
  draft: string;
  hasContextCard: boolean;
  attachmentsRef: MutableRefObject<Attachment[]>;
  draftRevisionRef: MutableRefObject<number>;
  setDraft: (next: string) => void;
  syncHasValue: (text: string, files: Attachment[]) => void;
  onDraftChange?: (text: string) => void;
  onBtwCommand?: (text: string, options?: { draft?: boolean }) => boolean | void;
  onPlaceInFolder?: (target: SessionFolderTarget) => void;
  onOpenFile?: (path: string) => void;
};

function useTokenSelectionCallbacks(
  opts: UseComposerMentionsOpts,
  slashRef: MutableRefObject<SlashToken | null>,
  mentionRef: MutableRefObject<MentionToken | null>,
  mentionIndexRef: MutableRefObject<MentionIndex>,
  setSlash: (next: SlashToken | null) => void,
  setCreatingSkill: (next: boolean) => void,
  setMention: (next: MentionToken | null) => void,
  openSessionFolderPicker: () => void,
) {
  const enterBtwFromPrefix = useCallback((el: HTMLTextAreaElement) => {
    if (!opts.onBtwCommand || opts.hasContextCard || opts.attachmentsRef.current.length > 0) return false;
    const rest = consumeBtwPrefix(el.value);
    if (rest == null || opts.onBtwCommand(rest, { draft: true }) === false) return false;
    el.value = "";
    resizeComposer(el);
    opts.draftRevisionRef.current += 1;
    opts.setDraft("");
    opts.onDraftChange?.("");
    opts.syncHasValue("", opts.attachmentsRef.current);
    setSlash(null);
    setMention(null);
    return true;
  }, [opts.attachmentsRef, opts.draftRevisionRef, opts.hasContextCard, opts.onBtwCommand, opts.onDraftChange, opts.setDraft, opts.syncHasValue]);

  const pickSkill = useCallback((skill: Skill) => {
    const el = opts.ref.current;
    const token = slashRef.current;
    if (!el || !token) { setSlash(null); setCreatingSkill(false); return; }
    const isFolder = skill.kind === "builtin" && skill.name === SESSION_FOLDER_COMMAND.name && !!opts.onPlaceInFolder;
    const inv = isFolder ? SESSION_FOLDER_COMMAND.invocation : skill.invocation;
    applyTextareaReplacement(el, replaceSlashToken(el.value, token, inv), token.start, inv.length, opts.attachmentsRef.current, opts.setDraft, opts.syncHasValue);
    setSlash(null);
    setCreatingSkill(false);
    if (isFolder) return openSessionFolderPicker();
    if (skill.kind === "builtin" && skill.name === BTW_COMMAND.name) enterBtwFromPrefix(el);
    el.focus();
  }, [enterBtwFromPrefix, openSessionFolderPicker, opts.attachmentsRef, opts.onPlaceInFolder, opts.ref, opts.setDraft, opts.syncHasValue]);

  const pickMention = useCallback((file: ProjectFile) => {
    const el = opts.ref.current;
    const token = mentionRef.current;
    if (!el || !token) return setMention(null);
    const label = isNoteMentionPath(file.path) ? file.relative : mentionLabel(file, mentionIndexRef.current);
    applyTextareaReplacement(el, replaceMentionToken(el.value, token, label), token.start, label.length, opts.attachmentsRef.current, opts.setDraft, opts.syncHasValue);
    setMention(null);
    el.focus();
  }, [opts.attachmentsRef, opts.ref, opts.setDraft, opts.syncHasValue]);

  return { enterBtwFromPrefix, pickSkill, pickMention };
}

export function useComposerMentionsAndSkills(opts: UseComposerMentionsOpts) {
  const [slash, setSlash] = useState<SlashToken | null>(null);
  const [skillActive, setSkillActive] = useState(0);
  const [creatingSkill, setCreatingSkill] = useState(false);
  const [sessionFolderOpen, setSessionFolderOpen] = useState(false);
  const [sessionFolders, setSessionFolders] = useState<SessionFolder[]>([]);
  const [sessionFolderSelected, setSessionFolderSelected] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const [mention, setMention] = useState<MentionToken | null>(null);
  const [mentionActive, setMentionActive] = useState(0);

  const slashRef = useRef<SlashToken | null>(null);
  const mentionRef = useRef<MentionToken | null>(null);
  slashRef.current = slash;
  mentionRef.current = mention;

  const skillPickerOpen = creatingSkill || slash !== null;
  const pickerOpen = skillPickerOpen || sessionFolderOpen;
  const skillCatalog = useComposerSkills({
    harness: opts.harness, executionCwd: opts.executionCwd, sessionId: opts.sessionId, pickerOpen,
  });
  const slashItems = useMemo(
    () => buildSlashCatalog(skillCatalog.skills, opts.harness, opts.hideTopBar, opts.canSaveDraft, opts.hasSaveDraftHandler),
    [opts.harness, skillCatalog.skills, opts.hideTopBar, opts.canSaveDraft, opts.hasSaveDraftHandler],
  );
  const rankedSkills = rankSkills(
    slashItems, slash?.query ?? "", hasNativeCommands(opts.harness) ? Number.POSITIVE_INFINITY : undefined,
  );
  const skillNames = useMemo(() => new Set(slashItems.map((s) => s.invocation)), [slashItems]);
  const leadingMode = leadingModeCommand(opts.draft, skillNames);
  const modeIndent = leadingMode ? MODE_COMMAND_INDENT : undefined;

  useLayoutEffect(() => {
    if (opts.ref.current) resizeComposer(opts.ref.current);
  }, [modeIndent, opts.ref]);

  const filesAndNotes = useComposerFilesAndNotes(opts.enabled, opts.cwd, opts.executionCwd, mention);
  const mentionIndexRef = useRef<MentionIndex>(filesAndNotes.mentionIndex);
  mentionIndexRef.current = filesAndNotes.mentionIndex;

  usePickerActiveClamping(
    opts.cwd, slash?.query, rankedSkills.length, mention?.query, filesAndNotes.rankedFiles.length,
    setSkillActive, setMentionActive, setSessionFolderOpen, setSessionFolderSelected,
  );

  const openSessionFolderPicker = useCallback(() => {
    setSessionFolders(loadSessionFolders(opts.cwd));
    setSessionFolderOpen(true);
  }, [opts.cwd]);

  const callbacks = useTokenSelectionCallbacks(
    opts, slashRef, mentionRef, mentionIndexRef, setSlash, setCreatingSkill, setMention, openSessionFolderPicker,
  );

  return {
    slash, setSlash, skillActive, setSkillActive, creatingSkill, setCreatingSkill,
    sessionFolderOpen, setSessionFolderOpen, sessionFolders, sessionFolderSelected, setSessionFolderSelected,
    createError, setCreateError, createBusy, mention, setMention, mentionActive, setMentionActive,
    ...filesAndNotes, skillPickerOpen, pickerOpen, rankedSkills, skillNames, leadingMode, modeIndent,
    syncTokensFromTextarea: (el: HTMLTextAreaElement) => {
      if (creatingSkill) return;
      const cursor = el.selectionStart ?? 0;
      const token = slashTokenAt(el.value, cursor, hasNativeCommands(opts.harness));
      setSlash(token);
      setMention(token ? null : mentionTokenAt(el.value, cursor));
    },
    openSessionFolderPicker, ...callbacks,
    createSkillFromPicker: (name: string, scope: "project" | "user") =>
      runBlankSkillCreation({
        executionCwd: opts.executionCwd, name, scope, ref: opts.ref, slashRef,
        attachmentsRef: opts.attachmentsRef, setDraft: opts.setDraft, syncHasValue: opts.syncHasValue,
        setCreateBusy, setCreateError, setCreatingSkill, setSlash,
        refreshSkills: () => skillCatalog.refresh({ refresh: true }), onOpenFile: opts.onOpenFile,
      }),
  };
}
