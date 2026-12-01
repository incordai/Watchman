// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { slash } from "../../shared/lib/paths";
import type { InterjectionMeta } from "../../features/sessions/model/session";
import { withoutAgentAttribution } from "../../features/source-control/model/agentAttribution";

export type OmpInterjectionAnchor = InterjectionMeta & {
  id: string;
  afterAssistantText: string;
  /** One-based occurrence among assistant messages with exactly this text. */
  afterOccurrence: number;
  /** Direct-concat live representation, with its own exact-text occurrence. */
  afterAssistantTextConcat?: string;
  afterConcatOccurrence?: number;
  text: string;
  /** Full text of a directly following text-only answer, if present. */
  followingAssistantText?: string | null;
  followingAssistantTextConcat?: string | null;
};

export function ompSessionInterjections(
  providerSessionId: string,
): Promise<OmpInterjectionAnchor[]> {
  return invoke<OmpInterjectionAnchor[]>("omp_session_interjections", {
    providerSessionId,
  });
}

/** One active-path assistant message in source order. Its newline and concat
 * representations are alternative forms of the same message, not two messages.
 */
export interface OmpAssistantText {
  text: string;
  concat: string;
}

export function ompActiveAssistantTexts(providerSessionId: string): Promise<OmpAssistantText[]> {
  return invoke<OmpAssistantText[]>("omp_active_assistant_texts", { providerSessionId });
}

export function claudeShellCommands(
  providerSessionId: string,
  providerAccountId: string | undefined,
  toolIds: string[],
): Promise<Record<string, string>> {
  return invoke<Record<string, string>>("claude_shell_commands", {
    providerSessionId,
    providerAccountId,
    toolIds,
  });
}

export type FsEntry = {
  name: string;
  path: string;
  isDir: boolean;
  ignored: boolean;
};

export type ProjectLocation = {
  path: string;
  identity: string;
};

export function resolveProjectLocation(
  path: string,
  identity?: string,
): Promise<ProjectLocation | null> {
  return invoke<ProjectLocation | null>("resolve_project_location", {
    path,
    identity: identity ?? null,
  });
}

export type ExternalEditor = {
  id: string;
  name: string;
};

export function listExternalEditors(): Promise<ExternalEditor[]> {
  return invoke<ExternalEditor[]>("list_external_editors");
}

export function openInExternalEditor(
  editorId: string,
  cwd: string,
): Promise<void> {
  return invoke<void>("open_in_external_editor", { editorId, cwd });
}

export type ProjectFile = {
  name: string;
  path: string;
  relative: string;
  isDir?: boolean;
};

export function listDir(path: string): Promise<FsEntry[]> {
  return invoke<FsEntry[]>("list_dir", { path });
}


export function listProjectFiles(cwd: string): Promise<ProjectFile[]> {
  return invoke<ProjectFile[]>("list_project_files", { cwd });
}

export type GitDiffStats = {
  files: number;
  additions: number;
  deletions: number;
};

export function gitDiffStats(cwd: string): Promise<GitDiffStats> {
  return readGit<GitDiffStats>("git_diff_stats", cwd);
}

export type GitChangedFile = {
  path: string;
  relative: string;
  status: "modified" | "added" | "deleted" | "untracked" | string;
  additions: number;
  deletions: number;
  staged: boolean;
  unstaged: boolean;
};

export type GitDiffIndex = {
  branch: string | null;
  head: string | null;
  files: GitChangedFile[];
  additions: number;
  deletions: number;
  remote: string | null;
  upstream: string | null;
  defaultBranch: string | null;
  ahead: number;
  behind: number;
  aheadOfDefault: number;
  headPushed: boolean;
};

const pendingGitReads = new Map<string, Promise<unknown>>();
let gitReadEpoch = 0;

/**
 * One in-flight read per command and checkout: the changes panel, its poll
 * and the title bar often ask at once. A read that was started before a local
 * mutation (`notifyGitChanged`) reads again rather than resolving, or failing,
 * with the pre-mutation state, for its original callers too.
 */
function readGit<T>(command: string, cwd: string): Promise<T> {
  const key = `${command}\0${cwd}`;
  const pending = pendingGitReads.get(key);
  if (pending) return pending as Promise<T>;
  const epoch = gitReadEpoch;
  const request = invoke<T>(command, { cwd })
    .then(
      (result) => (epoch === gitReadEpoch ? result : readGit<T>(command, cwd)),
      (error) => {
        if (epoch !== gitReadEpoch) return readGit<T>(command, cwd);
        throw error;
      },
    )
    .finally(() => {
      if (pendingGitReads.get(key) === request) pendingGitReads.delete(key);
    });
  pendingGitReads.set(key, request);
  return request;
}

export function gitDiffIndex(cwd: string): Promise<GitDiffIndex> {
  return readGit<GitDiffIndex>("git_diff_index", cwd);
}

/** File list and counts only, for diff content views that do not need sync data. */
export function gitDiffFiles(cwd: string): Promise<GitDiffIndex> {
  return readGit<GitDiffIndex>("git_diff_files", cwd);
}

export type GitFileDiff = {
  path: string;
  relative: string;
  status: string;
  original: string;
  current: string;
  binary: boolean;
  tooLarge: boolean;
};

export type GitFileDiffKind = "staged" | "unstaged";

export function gitFileDiff(
  cwd: string,
  relative: string,
  kind: GitFileDiffKind = "unstaged",
): Promise<GitFileDiff> {
  return invoke<GitFileDiff>("git_file_diff", {
    cwd,
    relative,
    staged: kind === "staged",
  });
}

export type GitHistoryRef = {
  name: string;
  kind: "local" | "remote" | "tag" | string;
};

export type GitHistoryCommit = {
  sha: string;
  shortSha: string;
  parents: string[];
  author: string;
  timestamp: number;
  subject: string;
  refs: GitHistoryRef[];
  head: boolean;
};

export type GitHistory = {
  head: string | null;
  commits: GitHistoryCommit[];
};

export function gitHistory(cwd: string, limit = 200): Promise<GitHistory> {
  return invoke<GitHistory>("git_history", { cwd, limit });
}

export function gitCommitFiles(
  cwd: string,
  sha: string,
): Promise<GitChangedFile[]> {
  return invoke<GitChangedFile[]>("git_commit_files", { cwd, sha });
}

export function gitCommitFileDiff(
  cwd: string,
  sha: string,
  relative: string,
): Promise<GitFileDiff> {
  return invoke<GitFileDiff>("git_commit_file_diff", { cwd, sha, relative });
}

export function gitStageContents(
  cwd: string,
  relative: string,
  contents: string,
): Promise<void> {
  return invoke<void>("git_stage_contents", { cwd, relative, contents });
}

export function gitStageFile(cwd: string, relative: string): Promise<void> {
  return invoke<void>("git_stage_file", { cwd, relative });
}

export function gitUnstageFile(cwd: string, relative: string): Promise<void> {
  return invoke<void>("git_unstage_file", { cwd, relative });
}

export function gitDiscardFile(cwd: string, relative: string): Promise<void> {
  return invoke<void>("git_discard_file", { cwd, relative });
}

export function gitDiscardAll(cwd: string): Promise<void> {
  return invoke<void>("git_discard_all", { cwd });
}

export function gitStageAll(cwd: string): Promise<void> {
  return invoke<void>("git_stage_all", { cwd });
}

export function gitUnstageAll(cwd: string): Promise<void> {
  return invoke<void>("git_unstage_all", { cwd });
}

/** Every commit Watchman writes is the owner's: no agent's credit line (`agentAttribution.ts`). */
export function gitCommit(
  cwd: string,
  message: string,
  amend = false,
): Promise<void> {
  return invoke<void>("git_commit", { cwd, message: withoutAgentAttribution(message), amend });
}

/** The last commit's message, as an amend starts from it: without an agent's credit line. */
export async function gitHeadMessage(cwd: string): Promise<string> {
  return withoutAgentAttribution(await invoke<string>("git_head_message", { cwd }));
}

export type GitStagedContext = {
  branch: string | null;
  summary: string;
  patch: string;
};

export function gitStagedContext(cwd: string): Promise<GitStagedContext> {
  return invoke<GitStagedContext>("git_staged_context", { cwd });
}

export function gitPush(cwd: string): Promise<void> {
  return invoke<void>("git_push", { cwd });
}

export function gitPull(cwd: string): Promise<void> {
  return invoke<void>("git_pull", { cwd });
}

export function gitSync(cwd: string): Promise<void> {
  return invoke<void>("git_sync", { cwd });
}

export type GitRangeContext = {
  base: string;
  head: string;
  commitSummary: string;
  diffSummary: string;
  diffPatch: string;
};

export function gitRangeContext(cwd: string): Promise<GitRangeContext> {
  return invoke<GitRangeContext>("git_range_context", { cwd });
}

export type GitPr = {
  number: number;
  title: string;
  url: string;
  state: string;
};

export function gitPrStatus(cwd: string): Promise<GitPr | null> {
  return invoke<GitPr | null>("git_pr_status", { cwd });
}

export function gitPrCreate(
  cwd: string,
  title: string,
  body: string,
  base: string,
  head: string,
): Promise<string> {
  return invoke<string>("git_pr_create", { cwd, title, body, base, head });
}

export type GitBranchInfo = {
  name: string;
  current: boolean;
  remote: string | null;
};

export type GitBranches = {
  current: string | null;
  detached: boolean;
  branches: GitBranchInfo[];
};

export function gitBranches(cwd: string): Promise<GitBranches> {
  return invoke<GitBranches>("git_branches", { cwd });
}

export function gitCheckout(
  cwd: string,
  name: string,
  remote?: string | null,
): Promise<string> {
  return invoke<string>("git_checkout", { cwd, name, remote: remote ?? null });
}

export function gitCreateBranch(cwd: string, name: string): Promise<string> {
  return invoke<string>("git_create_branch", { cwd, name });
}

export function gitStash(cwd: string, message?: string): Promise<void> {
  return invoke<void>("git_stash", { cwd, message: message ?? null });
}

/** Git refused a checkout because the working tree would be overwritten. */
export function isCheckoutBlockedByChanges(message: string): boolean {
  const text = message.toLowerCase();
  return (
    text.includes("would be overwritten") ||
    text.includes("commit your changes or stash") ||
    text.includes("please move or remove them before")
  );
}

const GIT_CHANGED = "watchman-git-changed";

/** Tell git UIs (diff pane, branch picker) to reload after a local git mutation. */
export function notifyGitChanged({ invalidatePending = true } = {}) {
  // Publishing an index that was just read is not a mutation
  // (GitChangesPanel.tsx useDiffIndex). Every real mutation invalidates both
  // new readers and original callers still awaiting old data (readGit).
  if (invalidatePending) {
    gitReadEpoch++;
    pendingGitReads.clear();
  }
  window.dispatchEvent(new Event(GIT_CHANGED));
}

export function subscribeGitChanged(listener: () => void): () => void {
  window.addEventListener(GIT_CHANGED, listener);
  return () => window.removeEventListener(GIT_CHANGED, listener);
}

export function createPath(
  parent: string,
  name: string,
  isDir: boolean,
): Promise<string> {
  return invoke<string>("create_path", { parent, name, isDir }).then(slash);
}

export function renamePath(path: string, name: string): Promise<string> {
  return invoke<string>("rename_path", { path, name }).then(slash);
}

export function deletePath(path: string): Promise<void> {
  return invoke<void>("delete_path", { path });
}

export function copyPath(from: string, destParent: string): Promise<string> {
  return invoke<string>("copy_path", { from, destParent }).then(slash);
}

export function movePath(from: string, destParent: string): Promise<string> {
  return invoke<string>("move_path", { from, destParent }).then(slash);
}

/**
 * Paths for files copied in a file manager, on macOS, Linux and Windows.
 * Rejects when the clipboard cannot be read; an empty list means it holds no
 * files.
 */
export function clipboardFilePaths(): Promise<string[]> {
  return invoke<string[]>("clipboard_file_paths").then((paths) =>
    paths.map(slash),
  );
}

/** Put the original file on the macOS clipboard, preserving its name and type. */
export function copyFileToClipboard(path: string): Promise<void> {
  return invoke<void>("copy_file_to_clipboard", { path });
}

export function revealPath(path: string): Promise<void> {
  return invoke<void>("reveal_path", { path });
}

export function openPathWithDefaultApp(path: string): Promise<void> {
  return invoke<void>("open_path_with_default_app", { path });
}

export function homeDir(): Promise<string> {
  return invoke<string>("home_dir");
}

/**
 * Why `path` can never be ADDED as a project ("your Desktop folder"), or
 * null: the rule of `projectPlaces.ts` with symlinks followed, so a link to
 * the Desktop is the Desktop (`project_places.rs`). A session may still start
 * there.
 */
export function refusedProjectPlace(path: string): Promise<string | null> {
  return invoke<string | null>("refused_project_place", { path });
}

/** What a folder is for the owner who adds it or starts in it (`project_places.rs` FolderKind). */
export type FolderKind = { kind: "refused"; why: string } | { kind: "new" } | { kind: "existing" };

/** `project_places.rs` project_folder_kind: refused, a new project's start (no code of its own), or existing. */
export function projectFolderKind(path: string): Promise<FolderKind> {
  return invoke<FolderKind>("project_folder_kind", { path });
}

/**
 * `folder` (a path, or relative to `start`) as the disk has it, if it is a
 * folder inside `start`, where a session started, that can be a project; rejects
 * saying why otherwise (`project_places.rs` resolve_project_subfolder).
 */
export function resolveProjectSubfolder(start: string, folder: string): Promise<string> {
  return invoke<string>("resolve_project_subfolder", { start, folder });
}

/** Where new projects go until the owner picks another place: `Projects` in the home folder (`project_places.rs`). */
export function defaultProjectsPlace(): Promise<string> {
  return invoke<string>("default_projects_place");
}

/**
 * A new project's folder in `place`, made with `git init`; its path
 * (`project_places.rs`). Called only after the owner said yes.
 */
export function createProjectFolder(place: string, name: string): Promise<string> {
  return invoke<string>("create_project_folder", { place, name });
}

/**
 * Folders chosen from the system picker. Multi-select is on, so several
 * projects can be opened in one pass; the dialog still returns a bare string
 * when only one was taken.
 */
export async function pickFolders(title = "Open projects", defaultPath?: string): Promise<string[]> {
  const selected = await open({
    directory: true,
    multiple: true,
    title,
    ...(defaultPath ? { defaultPath } : {}),
  });
  if (Array.isArray(selected)) {
    return selected.filter((path) => !!path).map(slash);
  }
  return typeof selected === "string" && selected ? [slash(selected)] : [];
}

export type FileDialogFilter = {
  name: string;
  extensions: string[];
};

export async function pickFiles(
  title = "Attach files",
  filters?: FileDialogFilter[],
): Promise<string[] | null> {
  const selected = await open({
    multiple: true,
    directory: false,
    title,
    ...(filters?.length ? { filters } : {}),
  });
  if (Array.isArray(selected)) {
    const paths = selected
      .filter((path): path is string => Boolean(path))
      .map(slash);
    return paths.length > 0 ? paths : null;
  }
  if (typeof selected === "string" && selected) return [slash(selected)];
  return null;
}

export function cloneRepo(url: string, parent: string): Promise<string> {
  return invoke<string>("clone_repo", { url, parent }).then(slash);
}

export function readFilePreview(
  path: string,
  maxLines = 6,
  startLine?: number,
): Promise<string[]> {
  return invoke<string[]>("read_file_preview", {
    path,
    maxLines,
    startLine,
  });
}

export type FileMtime = {
  path: string;
  mtimeMs: number | null;
};

export function statFiles(paths: string[]): Promise<FileMtime[]> {
  if (paths.length === 0) return Promise.resolve([]);
  return invoke<FileMtime[]>("stat_files", { paths });
}

export function readTextFile(path: string): Promise<string> {
  return invoke<string>("read_text_file", { path });
}

/** Raw bytes for the image viewer. Arrives as an ArrayBuffer, not base64. */
export async function readBinaryFile(path: string): Promise<Uint8Array> {
  const buffer = await invoke<ArrayBuffer>("read_binary_file", { path });
  return new Uint8Array(buffer);
}

/**
 * Bytes of an image a project's Markdown document shows. `path` is relative to
 * `root`, and `read_project_image` (`fs.rs`) reads the file only if it resolves
 * inside `root`, symlinks included. Caller: `sessions/ui/DocumentImage.tsx`.
 */
export async function readProjectImage(
  root: string,
  path: string,
): Promise<Uint8Array> {
  const buffer = await invoke<ArrayBuffer>("read_project_image", { root, path });
  return new Uint8Array(buffer);
}

export type GeneratedImageAsset = {
  path: string;
  mimeType: string;
  size: number;
};

export function saveGeneratedImage(input: {
  data: string;
  name: string;
}): Promise<GeneratedImageAsset> {
  return invoke<GeneratedImageAsset>("save_generated_image", input);
}

export function deleteGeneratedImages(paths: string[]): Promise<void> {
  return invoke<void>("delete_generated_images", { paths });
}

export function writeTextFile(path: string, content: string): Promise<void> {
  return invoke<void>("write_text_file", { path, content });
}

/** Last path segment, or `/` for the filesystem root. */
export function basename(path: string): string {
  const trimmed = slash(path).replace(/\/+$/, "") || "/";
  if (/^[A-Za-z]:$/.test(trimmed)) return trimmed;
  const parts = trimmed.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}
