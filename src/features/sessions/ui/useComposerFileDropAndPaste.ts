// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type MutableRefObject,
  type RefObject,
} from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  attachmentsFromFiles,
  attachmentsFromPaths,
  filesFromClipboard,
  isReadableHere,
  mergeAttachments,
  pickAttachments,
  pickAttachmentsFor,
  readAttachment,
  revokeAttachment,
  type UploadPreset,
} from "../model/attachments";
import { loadReadAttachmentsLocally } from "../../settings/model/displayPrefs";
import {
  isFileReferenceText,
  messageFilesFromClipboard,
  nativeClipboardAttachments,
} from "../../../platform/tauri/clipboard";
import {
  EXPLORER_FILE_POINTER_DRAG_EVENT,
  type ExplorerFilePointerDragDetail,
} from "../../../shared/lib/drag";
import {
  harnessSupportsAttachments,
  type Attachment,
  type HarnessId,
} from "../model/session";
import {
  captureDraft,
  dropPastedText,
  insertRestoredText,
} from "../../../shared/lib/draftRestore";

function hasFiles(data: DataTransfer | null): data is DataTransfer {
  if (!data) return false;
  return [...data.types].some(
    (type) => type === "Files" || type === "application/x-moz-file",
  );
}

function toLogicalClientPoint(x: number, y: number) {
  const scale = window.devicePixelRatio || 1;
  if (scale !== 1 && (x > window.innerWidth || y > window.innerHeight)) {
    return { x: x / scale, y: y / scale };
  }
  return { x, y };
}

function isPointOverElement(root: HTMLElement | null, x: number, y: number): boolean {
  if (!root) return false;
  const point = toLogicalClientPoint(x, y);
  const rect = root.getBoundingClientRect();
  return (
    point.x >= rect.left &&
    point.x <= rect.right &&
    point.y >= rect.top &&
    point.y <= rect.bottom
  );
}

function bindDomDropEvents(opts: {
  dropRoot: () => HTMLElement | null;
  attachmentsSupported: boolean;
  getNativeDropAt: () => number;
  setFileDrag: (drag: boolean) => void;
  addAttachments: (incoming: Attachment[]) => void;
}) {
  const { dropRoot, attachmentsSupported, getNativeDropAt, setFileDrag, addAttachments } = opts;
  const onDragOver = (event: DragEvent) => {
    const data = event.dataTransfer;
    if (!hasFiles(data)) return;
    event.preventDefault();
    if (!attachmentsSupported) return;
    data.dropEffect = "copy";
    setFileDrag(true);
  };
  const onDragLeave = (event: DragEvent) => {
    const root = dropRoot();
    if (!root) return;
    const next = event.relatedTarget as Node | null;
    if (next && root.contains(next)) return;
    setFileDrag(false);
  };
  const onDrop = (event: DragEvent) => {
    const data = event.dataTransfer;
    if (!hasFiles(data)) return;
    event.preventDefault();
    setFileDrag(false);
    if (!attachmentsSupported || Date.now() - getNativeDropAt() < 250) return;
    const files = [...data.files];
    if (files.length > 0) void attachmentsFromFiles(files).then(addAttachments);
  };
  const onExplorerFilePointerDrag = (event: Event) => {
    const detail = (event as CustomEvent<ExplorerFilePointerDragDetail>).detail;
    if (!detail || detail.type === "end") {
      setFileDrag(false);
      return;
    }
    const over = isPointOverElement(dropRoot(), detail.x, detail.y);
    if (detail.type === "move") {
      setFileDrag(over && attachmentsSupported);
      return;
    }
    setFileDrag(false);
    if (over && attachmentsSupported) {
      void attachmentsFromPaths([detail.path]).then(addAttachments);
    }
  };

  const root = dropRoot();
  root?.addEventListener("dragover", onDragOver);
  root?.addEventListener("dragleave", onDragLeave);
  root?.addEventListener("drop", onDrop);
  window.addEventListener(EXPLORER_FILE_POINTER_DRAG_EVENT, onExplorerFilePointerDrag);
  return () => {
    root?.removeEventListener("dragover", onDragOver);
    root?.removeEventListener("dragleave", onDragLeave);
    root?.removeEventListener("drop", onDrop);
    window.removeEventListener(EXPLORER_FILE_POINTER_DRAG_EVENT, onExplorerFilePointerDrag);
  };
}

export function useComposerFileDrop({
  boxRef,
  enabled,
  disabled,
  attachmentsSupported,
  addAttachments,
}: {
  boxRef: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  disabled: boolean;
  attachmentsSupported: boolean;
  addAttachments: (incoming: Attachment[]) => void;
}) {
  const [fileDrag, setFileDrag] = useState(false);

  useEffect(() => {
    if (!enabled || disabled) {
      setFileDrag(false);
      return;
    }
    const dropRoot = () =>
      boxRef.current?.closest("[data-session-drop]") as HTMLElement | null;
    let nativeDropAt = 0;
    const unbindDom = bindDomDropEvents({
      dropRoot,
      attachmentsSupported,
      getNativeDropAt: () => nativeDropAt,
      setFileDrag,
      addAttachments,
    });

    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "leave") {
          setFileDrag(false);
          return;
        }
        const { x, y } = event.payload.position;
        const over = isPointOverElement(dropRoot(), x, y);
        if (event.payload.type === "enter" || event.payload.type === "over") {
          setFileDrag(over && attachmentsSupported);
          return;
        }
        if (event.payload.type !== "drop") return;
        setFileDrag(false);
        if (!over || !attachmentsSupported) return;
        nativeDropAt = Date.now();
        void attachmentsFromPaths(event.payload.paths).then(addAttachments);
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      unbindDom();
      unlisten?.();
    };
  }, [addAttachments, attachmentsSupported, boxRef, disabled, enabled]);

  return fileDrag;
}

function handleNativeOrTextPaste(opts: {
  e: ClipboardEvent<HTMLTextAreaElement>;
  attachmentsSupported: boolean;
  pasteGenerationRef: MutableRefObject<number>;
  rememberPaste: (work: Promise<void>) => void;
  addAttachments: (incoming: Attachment[]) => void;
  setPasteError: (err: string | null) => void;
}) {
  const { e, attachmentsSupported, pasteGenerationRef, rememberPaste, addAttachments, setPasteError } = opts;
  if (!attachmentsSupported) return;
  const text = e.clipboardData.getData("text/plain");
  if (text && !isFileReferenceText(text)) return;
  e.preventDefault();
  const generation = pasteGenerationRef.current;
  const captured = isFileReferenceText(text) ? captureDraft(e.currentTarget) : null;
  rememberPaste(
    nativeClipboardAttachments(text)
      .then(({ files: pasted, warning }) => {
        if (pasteGenerationRef.current !== generation) {
          pasted.forEach(revokeAttachment);
          return;
        }
        if (pasted.length) {
          if (captured) dropPastedText(captured, text);
          addAttachments(pasted);
        } else if (captured) {
          insertRestoredText(captured, text);
        }
        if (warning) setPasteError(warning);
      })
      .catch((reason: unknown) => {
        if (pasteGenerationRef.current !== generation) return;
        setPasteError(reason instanceof Error ? reason.message : String(reason));
      }),
  );
}

function readMarkedAttachmentsInBackground(
  marked: Attachment[],
  attachmentsRef: MutableRefObject<Attachment[]>,
  setAttachments: (next: Attachment[]) => void,
) {
  for (const file of marked) {
    if (!file.reading) continue;
    void readAttachment(file).then((read) => {
      if (!attachmentsRef.current.some((held) => held.id === file.id)) return;
      const updated = attachmentsRef.current.map((held) =>
        held.id === file.id ? { ...held, ...read } : held,
      );
      attachmentsRef.current = updated;
      setAttachments(updated);
    });
  }
}

function enqueuePasteFlight(
  work: Promise<void>,
  pasteFlightRef: MutableRefObject<Promise<void> | null>,
) {
  const flight = work.then(
    () => undefined,
    () => undefined,
  );
  const previous = pasteFlightRef.current;
  const joined = previous ? previous.then(() => flight) : flight;
  pasteFlightRef.current = joined;
  void joined.finally(() => {
    if (pasteFlightRef.current === joined) pasteFlightRef.current = null;
  });
}

function handleComposerPasteEvent(opts: {
  e: ClipboardEvent<HTMLTextAreaElement>;
  attachmentsSupported: boolean;
  pasteGenerationRef: MutableRefObject<number>;
  pasteFlightRef: MutableRefObject<Promise<void> | null>;
  addAttachments: (incoming: Attachment[]) => void;
  setPasteError: (err: string | null) => void;
}) {
  const { e, attachmentsSupported, pasteGenerationRef, pasteFlightRef, addAttachments, setPasteError } = opts;
  const rememberPaste = (work: Promise<void>) => enqueuePasteFlight(work, pasteFlightRef);
  setPasteError(null);
  const messageFiles = messageFilesFromClipboard(e.clipboardData);
  if (messageFiles) {
    e.preventDefault();
    const generation = pasteGenerationRef.current;
    const captured = captureDraft(e.currentTarget);
    if (captured) insertRestoredText(captured, e.clipboardData.getData("text/plain"));
    if (!attachmentsSupported) return;
    rememberPaste(
      attachmentsFromFiles(messageFiles).then((pasted) => {
        if (pasteGenerationRef.current !== generation) return pasted.forEach(revokeAttachment);
        addAttachments(pasted);
      }),
    );
    return;
  }
  const files = filesFromClipboard(e.clipboardData);
  if (files.length === 0) {
    handleNativeOrTextPaste({
      e, attachmentsSupported, pasteGenerationRef, rememberPaste, addAttachments, setPasteError,
    });
    return;
  }
  e.preventDefault();
  if (!attachmentsSupported) return;
  const generation = pasteGenerationRef.current;
  rememberPaste(
    attachmentsFromFiles(files).then((pasted) => {
      if (pasteGenerationRef.current !== generation) return pasted.forEach(revokeAttachment);
      addAttachments(pasted);
    }),
  );
}

function useAttachmentCleanupLifecycle(
  harness: HarnessId,
  ref: RefObject<HTMLTextAreaElement | null>,
  attachmentsRef: MutableRefObject<Attachment[]>,
  borrowedAttachmentIdsRef: MutableRefObject<Set<string>>,
  setAttachments: (next: Attachment[]) => void,
  syncHasValue: (text: string, files: Attachment[]) => void,
) {
  const attachmentLifecycleRef = useRef(0);
  useEffect(() => {
    const lifecycle = ++attachmentLifecycleRef.current;
    return () => {
      queueMicrotask(() => {
        if (attachmentLifecycleRef.current !== lifecycle) return;
        for (const file of attachmentsRef.current) {
          if (!borrowedAttachmentIdsRef.current.delete(file.id)) revokeAttachment(file);
        }
        attachmentsRef.current = [];
        borrowedAttachmentIdsRef.current.clear();
      });
    };
  }, [attachmentsRef, borrowedAttachmentIdsRef]);

  useEffect(() => {
    if (harnessSupportsAttachments(harness)) return;
    const previous = attachmentsRef.current;
    if (previous.length === 0) return;
    for (const file of previous) {
      if (!borrowedAttachmentIdsRef.current.delete(file.id)) revokeAttachment(file);
    }
    attachmentsRef.current = [];
    setAttachments([]);
    syncHasValue(ref.current?.value ?? "", []);
  }, [attachmentsRef, borrowedAttachmentIdsRef, harness, ref, setAttachments, syncHasValue]);
}

export function useComposerAttachments({
  harness,
  ref,
  syncHasValue,
  draftRevisionRef,
  pasteGenerationRef,
  pasteFlightRef,
}: {
  harness: HarnessId;
  ref: RefObject<HTMLTextAreaElement | null>;
  syncHasValue: (text: string, files: Attachment[]) => void;
  draftRevisionRef: MutableRefObject<number>;
  pasteGenerationRef: MutableRefObject<number>;
  pasteFlightRef: MutableRefObject<Promise<void> | null>;
}) {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const attachmentsRef = useRef<Attachment[]>([]);
  const borrowedAttachmentIdsRef = useRef(new Set<string>());
  attachmentsRef.current = attachments;
  const attachmentsSupported = harnessSupportsAttachments(harness);

  const addAttachments = useCallback(
    (incoming: Attachment[], opts?: { forceRead?: boolean }) => {
      if (!harnessSupportsAttachments(harness) || incoming.length === 0) return;
      const shouldRead = opts?.forceRead || loadReadAttachmentsLocally();
      const toRead = shouldRead
        ? new Set(incoming.filter((f) => isReadableHere(f) && !f.read).map((f) => f.id))
        : new Set<string>();
      const marked = incoming.map((f) => (toRead.has(f.id) ? { ...f, reading: true } : f));
      const next = mergeAttachments(attachmentsRef.current, marked);
      attachmentsRef.current = next;
      setAttachments(next);
      setPasteError(null);
      draftRevisionRef.current += 1;
      syncHasValue(ref.current?.value ?? "", next);
      ref.current?.focus();
      readMarkedAttachmentsInBackground(marked, attachmentsRef, setAttachments);
    },
    [draftRevisionRef, harness, ref, syncHasValue],
  );

  const removeAttachment = useCallback(
    (id: string) => {
      const previous = attachmentsRef.current;
      const removed = previous.find((file) => file.id === id);
      if (removed && !borrowedAttachmentIdsRef.current.delete(removed.id)) revokeAttachment(removed);
      const next = previous.filter((file) => file.id !== id);
      attachmentsRef.current = next;
      draftRevisionRef.current += 1;
      setAttachments(next);
      setPasteError(null);
      syncHasValue(ref.current?.value ?? "", next);
      ref.current?.focus();
    },
    [draftRevisionRef, ref, syncHasValue],
  );

  useAttachmentCleanupLifecycle(
    harness, ref, attachmentsRef, borrowedAttachmentIdsRef, setAttachments, syncHasValue,
  );

  const attachFromPicker = () => {
    if (!attachmentsSupported) return;
    void pickAttachments().then((files) => {
      addAttachments(files);
      ref.current?.focus();
    });
  };

  const attachFromPreset = (preset: UploadPreset) => {
    if (!attachmentsSupported) return;
    void pickAttachmentsFor(preset).then((files) => {
      // PDF scan, video and audio read locally; images never use OCR (`isReadableHere` excludes images).
      addAttachments(files, { forceRead: preset !== "image" });
      ref.current?.focus();
    });
  };

  return {
    attachments, setAttachments, attachmentsRef, borrowedAttachmentIdsRef,
    attachmentsSupported, pasteError, setPasteError,
    addAttachments, removeAttachment,
    onPaste: (e: ClipboardEvent<HTMLTextAreaElement>) =>
      handleComposerPasteEvent({
        e, attachmentsSupported, pasteGenerationRef, pasteFlightRef, addAttachments, setPasteError,
      }),
    attachFromPicker,
    attachFromPreset,
  };
}
