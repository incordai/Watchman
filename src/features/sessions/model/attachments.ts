// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import {
  basename,
  pickFiles as pickFilePaths,
  type FileDialogFilter,
} from "../../../platform/tauri/fs";
import { isWebClient } from "../../../platform/web/mode";
import { loadReadAttachmentsLocally } from "../../settings/model/displayPrefs";
import type { Attachment, AttachmentKind, AttachmentRead } from "./session";

export const MAX_ATTACHMENTS = 20;
export const MAX_EMBED_BYTES = 20 * 1024 * 1024;

type PathInfo = {
  path: string;
  name: string;
  size: number;
  isDir: boolean;
};

type NativeFile = File & { path?: string };

export type PromptContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string; uri?: string }
  | {
      type: "resource_link";
      uri: string;
      name: string;
      mimeType?: string;
      size?: number;
    };

const SKIP_NAMES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

/**
 * Stands in for a turn that arrived with files but no words.
 *
 * Sent on the wire only. The transcript keeps the empty text and shows the
 * attachments on their own, so this never reaches the user's own message.
 */
export const ATTACHMENT_ONLY_PROMPT =
  "The user attached these files without saying anything. Use the conversation above to work out what they want done with them, then do that. If the conversation gives you nothing to go on, ask.";

/**
 * The turn's text, or a stand-in when files arrived without any.
 *
 * A turn carrying only attachments never says what to do with them, leaving a
 * model to guess or to ask what the files are for. The conversation so far is
 * the only clue the user left behind, so point the model at it instead.
 */
export function promptText(
  text: string,
  attachments: Attachment[] = [],
): string {
  const trimmed = text.trim();
  if (trimmed || !attachments.length) return trimmed;
  return ATTACHMENT_ONLY_PROMPT;
}

/** A copied folder. No harness can open one, so it travels as its path. */
const FOLDER_MIME = "inode/directory";

/** MIME types providers typically send as vision input. */
const VISION_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
]);

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml",
  tif: "image/tiff",
  tiff: "image/tiff",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  flac: "audio/flac",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  html: "text/html",
  htm: "text/html",
  xml: "application/xml",
  json: "application/json",
  yaml: "text/yaml",
  yml: "text/yaml",
  toml: "application/toml",
  rtf: "application/rtf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
  gz: "application/gzip",
  tar: "application/x-tar",
  ts: "text/plain",
  tsx: "text/plain",
  js: "text/javascript",
  jsx: "text/plain",
  mjs: "text/javascript",
  cjs: "text/javascript",
  css: "text/css",
  rs: "text/plain",
  py: "text/x-python",
  go: "text/plain",
  java: "text/plain",
  kt: "text/plain",
  swift: "text/plain",
  c: "text/plain",
  h: "text/plain",
  cc: "text/plain",
  cpp: "text/plain",
  hpp: "text/plain",
  cs: "text/plain",
  rb: "text/plain",
  php: "text/plain",
  sh: "text/plain",
  zsh: "text/plain",
  bash: "text/plain",
  sql: "application/sql",
  graphql: "application/graphql",
};

export function persistableAttachment(file: Attachment): Attachment {
  return {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    kind: file.kind,
    size: file.size,
    ...(file.path ? { path: file.path } : {}),
  };
}

export function displayAttachments(files: Attachment[]): Attachment[] {
  return files.map((file) => ({
    ...persistableAttachment(file),
    ...(file.path ? { copyFromPath: true } : {}),
    ...(file.previewUrl ? { previewUrl: file.previewUrl } : {}),
    ...(file.data ? { data: file.data } : {}),
  }));
}

export function attachmentPreviewSrc(file: Attachment): string | undefined {
  if (file.previewUrl) return file.previewUrl;
  if (file.data && file.kind === "image") {
    return `data:${file.mimeType};base64,${file.data}`;
  }
  return undefined;
}

export function revokeAttachment(file: Attachment) {
  if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
}

export function mergeAttachments(
  existing: Attachment[],
  incoming: Attachment[],
): Attachment[] {
  const next = [...existing];
  for (const file of incoming) {
    const duplicate = next.some(
      (item) =>
        (item.path && file.path && item.path === file.path) ||
        item.id === file.id,
    );
    if (duplicate) continue;
    next.push(file);
    if (next.length >= MAX_ATTACHMENTS) break;
  }
  return next;
}

type ClipboardFileItem = {
  kind: string;
  type: string;
  getAsFile: () => File | null;
};

/** Clipboard files plus items. WebKit's FileList is often truncated to the first file. */
export function filesFromClipboard(
  data:
    | {
        files?: ArrayLike<File> | null;
        items?: ArrayLike<ClipboardFileItem> | null;
      }
    | null
    | undefined,
): File[] {
  const fromList = arrayLike(data?.files);
  const fromItems: File[] = [];
  for (const item of arrayLike(data?.items)) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) fromItems.push(file);
  }
  const files = fromItems.length > fromList.length ? fromItems : fromList;
  return dropMacScreenshotTwins(files);
}

function arrayLike<T>(list: ArrayLike<T> | null | undefined): T[] {
  return list ? Array.from(list) : [];
}

/** macOS often exposes the same screenshot as PNG and an unnamed TIFF. */
function dropMacScreenshotTwins(files: File[]): File[] {
  const unnamedTiff = (file: File) => {
    const type = file.type.toLowerCase();
    if (type !== "image/tiff" && type !== "image/tif") return false;
    const name = file.name.trim().toLowerCase();
    return (
      !name || name === "image.tiff" || name === "image.tif" || name === "image"
    );
  };
  const hasOtherImage = files.some(
    (file) => file.type.startsWith("image/") && !unnamedTiff(file),
  );
  if (!hasOtherImage) return files;
  return files.filter((file) => !unnamedTiff(file));
}

export type UploadPreset = "video" | "audio" | "image" | "pdf-scan";

const UPLOAD_PRESET_DIALOG: Record<UploadPreset, { title: string; filters: FileDialogFilter[] }> = {
  video: {
    title: "Upload video",
    filters: [{ name: "Video", extensions: ["mp4", "webm", "mkv", "mov", "m4v"] }],
  },
  audio: {
    title: "Upload audio",
    filters: [{ name: "Audio", extensions: ["m4a", "aac", "wav", "mp3", "ogg", "flac"] }],
  },
  image: {
    title: "Upload image",
    filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] }],
  },
  "pdf-scan": {
    title: "PDF scan (OCR)",
    filters: [{ name: "PDF documents", extensions: ["pdf"] }],
  },
};

const UPLOAD_PRESET_ACCEPT: Record<UploadPreset, string> = {
  video: "video/*,.mp4,.webm,.mkv,.mov,.m4v",
  audio: "audio/*,.m4a,.aac,.wav,.mp3,.ogg,.flac",
  image: "image/*,.png,.jpg,.jpeg,.webp,.gif,.bmp",
  "pdf-scan": "application/pdf,.pdf",
};

/** Native browser/mobile file picker used when the web/phone client runs without Tauri's dialog. */
function pickBrowserFiles(accept?: string): Promise<File[]> {
  if (typeof document === "undefined") return Promise.resolve([]);
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    if (accept) input.accept = accept;
    input.style.position = "fixed";
    input.style.left = "-9999px";
    input.style.opacity = "0";
    let settled = false;
    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("focus", onWindowFocus);
      input.remove();
      resolve(files);
    };
    const onWindowFocus = () => {
      // Mobile/desktop browsers fire focus right before or after cancel; give `change` a beat to run.
      window.setTimeout(() => {
        if (!settled) finish(input.files ? Array.from(input.files) : []);
      }, 350);
    };
    input.addEventListener("change", () => {
      finish(input.files ? Array.from(input.files) : []);
    });
    input.addEventListener("cancel", () => finish([]));
    document.body.append(input);
    window.addEventListener("focus", onWindowFocus, { once: true });
    input.click();
  });
}

export async function pickAttachments(): Promise<Attachment[]> {
  if (isWebClient()) {
    const files = await pickBrowserFiles();
    if (!files.length) return [];
    return attachmentsFromFiles(files);
  }
  const paths = await pickFilePaths();
  if (!paths?.length) return [];
  return attachmentsFromPaths(paths);
}

export async function pickAttachmentsFor(preset: UploadPreset): Promise<Attachment[]> {
  if (isWebClient()) {
    const files = await pickBrowserFiles(UPLOAD_PRESET_ACCEPT[preset]);
    if (!files.length) return [];
    return attachmentsFromFiles(files);
  }
  const cfg = UPLOAD_PRESET_DIALOG[preset];
  const paths = await pickFilePaths(cfg.title, cfg.filters);
  if (!paths?.length) return [];
  return attachmentsFromPaths(paths);
}

export async function attachmentsFromPaths(
  paths: string[],
): Promise<Attachment[]> {
  const unique = [...new Set(paths.filter((path) => path.trim()))];
  if (unique.length === 0) return [];
  const infos = await invoke<PathInfo[]>("inspect_paths", { paths: unique });
  const out: Attachment[] = [];
  for (const info of infos) {
    const file = await attachmentFromPath(info);
    if (file) out.push(file);
  }
  return out;
}

export async function attachmentsFromFiles(
  files: File[],
): Promise<Attachment[]> {
  const out: Attachment[] = [];
  const pathFiles: string[] = [];
  const blobs: File[] = [];
  for (const file of files) {
    const path = nativePath(file);
    if (path) pathFiles.push(path);
    else blobs.push(file);
  }
  if (pathFiles.length) {
    out.push(...(await attachmentsFromPaths(pathFiles)));
  }
  for (const file of blobs) {
    const item = await attachmentFromBlob(file);
    if (item) out.push(item);
  }
  return out;
}

/**
 * Each attachment as it goes to the agent. With Settings › Sessions "Read
 * attachments on this computer" on (`readAttachmentsLocally`), a document,
 * image, video or audio file is first read here (`attachment_read`, the
 * bundled Inbrowse and Watchman's engine) and the agent is handed its text
 * (`contentBlockFor`, `attachmentPathText`), which costs far fewer tokens than
 * the file; an image with no text in it, or a file that could not be read,
 * goes as before. A vision image that is not read is embedded as base64.
 */
export async function prepareAttachments(
  files: Attachment[],
  readLocally: boolean = loadReadAttachmentsLocally(),
): Promise<Attachment[]> {
  const prepared = await Promise.all(
    files.map(async (file) => {
      // Read already in the input box (`readAttachment`), or tried there and
      // failed; otherwise (a quick launch, a pasted path) read now.
      if (readLocally && !file.read && !file.readFailed && isReadableHere(file)) {
        const read = await readAttachment(file);
        if (read.read) return read;
      }
      if (file.data || !file.path) return file;
      if (!isVisionImage(file.mimeType) || file.size > MAX_EMBED_BYTES) {
        return file;
      }
      try {
        const data = await invoke<string>("read_file_base64", {
          path: file.path,
        });
        return { ...file, data };
      } catch {
        return file;
      }
    }),
  );
  // A silent video's frames follow it as pictures.
  const withFrames = await Promise.all(prepared.map(async (file) => [file, ...(await videoFrameImages(file))]));
  return withFrames.flat();
}

/**
 * The frames read from a video with no speech (`AttachmentRead.frames`), as
 * image attachments a model that sees pictures is sent after the video's text,
 * so it gets an idea of what the video shows (the owner, 2026-11-03). A frame
 * that cannot be read is left out.
 */
export async function videoFrameImages(file: Attachment): Promise<Attachment[]> {
  const frames = file.read?.frames ?? [];
  const images = await Promise.all(
    frames.map(async (path, index): Promise<Attachment | null> => {
      try {
        const data = await invoke<string>("read_file_base64", { path });
        return {
          id: `${file.id}-frame-${index + 1}`,
          name: `${file.name} — frame ${index + 1}.png`,
          mimeType: "image/png",
          kind: "image",
          size: Math.floor((data.length * 3) / 4),
          path,
          data,
        };
      } catch {
        return null;
      }
    }),
  );
  return images.filter((image): image is Attachment => image !== null);
}

export function promptBlocks(
  text: string,
  attachments: Attachment[] = [],
): PromptContentBlock[] {
  const blocks: PromptContentBlock[] = [];
  const body = promptText(text, attachments);
  if (body) blocks.push({ type: "text", text: body });
  for (const file of attachments) {
    blocks.push(contentBlockFor(file));
  }
  return blocks;
}

/** Require a deliverable source instead of silently dropping an attachment. */
export function attachmentPath(file: Attachment): string {
  if (!file.path?.trim()) {
    throw new Error(
      `Cannot attach ${JSON.stringify(file.name)}: no local file path is available. Attach the file again.`,
    );
  }
  return file.path;
}

/**
 * The files `attachment_read` (src-tauri/src/attachment_read.rs `kind_of`)
 * reads locally: documents/PDFs (with OCR for scanned PDFs), video and audio.
 * Images are intentionally excluded (the owner, 2026-12-01: OCR on images is
 * poor — images must go directly to the model as vision input, while PDF scans
 * keep OCR). Kept in sync with `kind_of` so the input box only shows "Reading…"
 * for files that actually read locally.
 */
const READABLE_EXTENSIONS = new Set([
  "pdf", "docx", "doc", "pptx", "ppt", "odt", "odp", "ods", "xlsx", "xls", "csv", "rtf",
  "mp4", "webm", "mkv", "mov", "m4v",
  "m4a", "aac", "wav",
]);

/** Whether `file` is one this computer reads before the turn (it has a path). */
export function isReadableHere(file: Attachment): boolean {
  return Boolean(file.path) && !isAttachmentFolder(file) && READABLE_EXTENSIONS.has(extension(file.name));
}

/**
 * `file` read on this computer: with its text (`read`), or marked
 * `readFailed` so it goes as the file. Called by the input box as soon as a
 * file is attached (`Composer.tsx` addAttachments), and by
 * `prepareAttachments` for one not read there.
 */
export async function readAttachment(file: Attachment): Promise<Attachment> {
  const read = await invoke<AttachmentRead | null>("attachment_read", { path: file.path }).catch(() => null);
  if (typeof read?.text === "string" && read.text.trim()) {
    return { ...file, read, data: undefined, reading: false, readFailed: false };
  }
  return { ...file, reading: false, readFailed: true };
}

/**
 * `files` with each readable one not read yet (attached before the setting
 * was on, or added by a path) read now; the rest as they are. For a send
 * path that does not go through `prepareAttachments` (the Chat page,
 * `chat/ui/ChatPage.tsx`, before `chatFiles.ts` readChatFiles).
 */
export async function readUnreadAttachments(
  files: readonly Attachment[],
  readLocally: boolean = loadReadAttachmentsLocally(),
): Promise<Attachment[]> {
  if (!readLocally) return [...files];
  return Promise.all(
    files.map((file) => (!file.read && !file.readFailed && isReadableHere(file) ? readAttachment(file) : file)),
  );
}

/**
 * A file read on this computer, as the text the agent is handed: what it was
 * and its text, and nothing else. The file itself is not sent, nor where it
 * lives (the owner, 2026-11-03: sending both would have the AI read both).
 */
export function attachmentReadText(file: Attachment): string | undefined {
  const read = file.read;
  if (!read) return undefined;
  const how = {
    document: "its text",
    image: "the text in it (OCR)",
    video: "its captions, the text on screen and its speech",
    audio: "its speech",
  }[read.kind];
  const notes = [
    ...(read.truncated ? ["the text was long and was cut"] : []),
    ...read.notes,
  ];
  return [
    `Attached file ${JSON.stringify(file.name)}, already read on the user's computer: ${how}.`,
    ...(notes.length ? [`(${notes.join("; ")})`] : []),
    "--- begin ---",
    read.text,
    "--- end ---",
  ].join("\n");
}

/** Native harnesses without file blocks can ask their tools to read this path. */
export function attachmentPathText(file: Attachment): string {
  const read = attachmentReadText(file);
  if (read) return read;
  if (isAttachmentFolder(file)) {
    return `Attached folder (list or read the files inside from this path): ${JSON.stringify(attachmentPath(file))}`;
  }
  return `Attached file (read from disk): ${JSON.stringify(attachmentPath(file))}`;
}

export function isAttachmentFolder(file: Attachment): boolean {
  return file.mimeType === FOLDER_MIME;
}

function contentBlockFor(file: Attachment): PromptContentBlock {
  // No harness can open a folder, so it travels as a path for the agent's own
  // tools rather than a resource link nothing can read.
  if (isAttachmentFolder(file)) {
    return { type: "text", text: attachmentPathText(file) };
  }
  const read = attachmentReadText(file);
  if (read) return { type: "text", text: read };
  if (file.data && isVisionImage(file.mimeType)) {
    return {
      type: "image",
      mimeType: normalizeImageMime(file.mimeType),
      data: file.data,
      ...(file.path ? { uri: fileUri(file.path) } : {}),
    };
  }
  return {
    type: "resource_link",
    uri: fileUri(attachmentPath(file)),
    name: file.name,
    mimeType: file.mimeType,
    size: file.size,
  };
}

async function attachmentFromPath(info: PathInfo): Promise<Attachment | null> {
  if (skipName(info.name)) return null;
  // A folder's name says nothing about its contents, and a harness handed a
  // resource_link for a directory has nothing to open.
  const mimeType = info.isDir ? FOLDER_MIME : mimeFromName(info.name);
  const kind = kindFromMime(mimeType);
  const file: Attachment = {
    id: crypto.randomUUID(),
    name: info.name,
    mimeType,
    kind,
    size: info.size,
    path: info.path,
  };
  if (
    isVisionImage(mimeType) &&
    info.size > 0 &&
    info.size <= MAX_EMBED_BYTES
  ) {
    try {
      file.data = await invoke<string>("read_file_base64", { path: info.path });
    } catch {
      // Fall back to a resource_link so the agent can still read the file.
    }
  }
  return file;
}

async function attachmentFromBlob(file: File): Promise<Attachment | null> {
  if (skipName(file.name) || file.size < 0) return null;
  const mimeType = mimeFromFile(file);
  const kind = kindFromMime(mimeType);
  const name = file.name.trim() || fallbackName(mimeType);
  const previewUrl = kind === "image" ? URL.createObjectURL(file) : undefined;
  const data = await readBlobBase64(file);
  if (kind === "image" && isVisionImage(mimeType) && data) {
    return {
      id: crypto.randomUUID(),
      name,
      mimeType: normalizeImageMime(mimeType),
      kind,
      size: file.size,
      data,
      previewUrl,
    };
  }
  if (data === null) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    return null;
  }
  try {
    const path = await invoke<string>("write_attachment", { name, data });
    return {
      id: crypto.randomUUID(),
      name,
      mimeType,
      kind,
      size: file.size,
      path,
      previewUrl,
    };
  } catch {
    // On the phone/web client `write_attachment` is not carried over the bridge;
    // read plain text/code documents directly in the browser so both Session and Chat
    // can deliver them inline to every model without needing a desktop path.
    if (isBrowserTextFile(file, mimeType)) {
      const inline = await readBrowserTextDocument(file);
      if (inline) {
        return {
          id: crypto.randomUUID(),
          name,
          mimeType,
          kind,
          size: file.size,
          read: inline,
          previewUrl,
        };
      }
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    return null;
  }
}

const MAX_BROWSER_TEXT_CHARS = 80_000;

function isBrowserTextFile(file: File, mimeType: string): boolean {
  if (mimeType.startsWith("text/")) return true;
  if (
    mimeType === "application/json" ||
    mimeType === "application/xml" ||
    mimeType === "application/sql" ||
    mimeType === "application/graphql" ||
    mimeType === "application/toml" ||
    mimeType === "application/javascript" ||
    mimeType === "image/svg+xml"
  ) {
    return true;
  }
  return isTextExt(extension(file.name));
}

async function readBrowserTextDocument(file: File): Promise<AttachmentRead | null> {
  if (file.size > MAX_EMBED_BYTES) return null;
  try {
    const raw = typeof file.text === "function" ? await file.text() : await readBlobText(file);
    if (raw === null) return null;
    const truncated = raw.length > MAX_BROWSER_TEXT_CHARS;
    return {
      kind: "document",
      text: truncated ? raw.slice(0, MAX_BROWSER_TEXT_CHARS) : raw,
      truncated,
      notes: [],
    };
  } catch {
    return null;
  }
}

function readBlobText(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsText(file);
  });
}

function mimeFromFile(file: File): string {
  const fromName = mimeFromName(file.name);
  if (file.type && file.type !== "application/octet-stream") {
    if (fromName !== "application/octet-stream") return fromName;
    return file.type;
  }
  return fromName;
}

function mimeFromName(name: string): string {
  const ext = extension(name);
  if (!ext) return "application/octet-stream";
  return (
    MIME_BY_EXT[ext] ??
    (isTextExt(ext) ? "text/plain" : "application/octet-stream")
  );
}

function isTextExt(ext: string): boolean {
  return [
    "txt",
    "md",
    "rst",
    "log",
    "cfg",
    "ini",
    "env",
    "lock",
    "gradle",
    "cmake",
    "mk",
    "vue",
    "svelte",
    "astro",
    "scss",
    "sass",
    "less",
    "lua",
    "r",
    "jl",
    "ex",
    "exs",
    "erl",
    "hs",
    "ml",
    "clj",
    "scala",
    "groovy",
    "dart",
    "nim",
    "zig",
    "proto",
    "graphqls",
  ].includes(ext);
}

function kindFromMime(mimeType: string): AttachmentKind {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  return "file";
}

export function isVisionImage(mimeType: string): boolean {
  return VISION_MIME.has(mimeType.toLowerCase());
}

export function normalizeImageMime(mimeType: string): string {
  const mime = mimeType.toLowerCase();
  if (mime === "image/jpg") return "image/jpeg";
  return mime;
}

function extension(name: string): string {
  const base = basename(name).toLowerCase();
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1);
}

function skipName(name: string): boolean {
  return SKIP_NAMES.has(basename(name).toLowerCase());
}

function nativePath(file: File): string | undefined {
  const path = (file as NativeFile).path;
  return path?.trim() ? path : undefined;
}

function fallbackName(mimeType: string): string {
  if (mimeType === "image/png") return "image.png";
  if (mimeType === "image/jpeg" || mimeType === "image/jpg") return "image.jpg";
  if (mimeType === "image/gif") return "image.gif";
  if (mimeType === "image/webp") return "image.webp";
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  return "attachment";
}

function fileUri(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const abs = normalized.startsWith("/") ? normalized : `/${normalized}`;
  return `file://${abs.split("/").map(encodeURIComponent).join("/")}`;
}

function readBlobBase64(file: File): Promise<string | null> {
  if (file.size > MAX_EMBED_BYTES) return Promise.resolve(null);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        resolve(null);
        return;
      }
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}
