// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import { CircleAlert, Loader, X } from "../../../shared/ui/icons";
import { attachmentPreviewSrc, isAttachmentFolder } from "../model/attachments";
import type { Attachment } from "../model/session";
import { FileTypeIcon } from "../../files/ui/FileTypeIcon";
import { ImageLightbox } from "../../../shared/ui/ImageLightbox";
import { ReadKindIcon, readKindLabel } from "./ReadKindIcon";

/**
 * Where reading the file on this computer stands (`Composer.tsx`
 * addAttachments): what the chip says about it, for its tooltip.
 */
export function readState(attachment: Attachment): string | undefined {
  if (attachment.reading) return "Reading on this computer…";
  if (attachment.read) {
    const chars = attachment.read.text.length.toLocaleString();
    return `${readKindLabel(attachment.read.kind)}: ${chars} characters go to the AI, not the file`;
  }
  if (attachment.readFailed) return "Could not be read on this computer: the file itself will be sent";
  return undefined;
}

type Props = {
  attachment: Attachment;
  onRemove?: () => void;
};

export function AttachmentChip({ attachment, onRemove }: Props) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const preview = attachmentPreviewSrc(attachment);
  // A read file shows what it was and that it goes as text, not its picture.
  const image = attachment.kind === "image" && preview && !attachment.read;
  const state = readState(attachment);

  return (
    <>
      <div
        className={`group relative flex min-w-0 items-center gap-1.5 rounded-md ${
          image ? "" : "bg-content/10 py-0.5 pl-1 pr-1"
        }`}
        title={state ? `${attachment.name}: ${state}` : (attachment.path ?? attachment.name)}
        data-read-state={attachment.reading ? "reading" : attachment.read ? "read" : attachment.readFailed ? "failed" : undefined}
      >
        {attachment.reading ? (
          <span className="pointer-events-none absolute inset-0 grid place-items-center rounded-md bg-content/15 backdrop-blur-[1px]" aria-hidden>
            <Loader className="size-3.5 animate-spin text-content/70" strokeWidth={2} />
          </span>
        ) : null}
        {attachment.readFailed ? (
          <span className="pointer-events-none absolute -left-1 -top-1 text-amber-400" aria-hidden>
            <CircleAlert className="size-3" strokeWidth={2} />
          </span>
        ) : null}
        {attachment.read ? (
          <>
            <span className="grid size-5 shrink-0 place-items-center text-content/80">
              <ReadKindIcon kind={attachment.read.kind} />
            </span>
            <span className="min-w-0 max-w-[140px] truncate text-[11px] leading-none text-content/80">
              {attachment.name}
            </span>
          </>
        ) : image ? (
          <button
            type="button"
            aria-label={`Open ${attachment.name} full screen`}
            title={`Open ${attachment.name} full screen`}
            onClick={(event) => {
              event.stopPropagation();
              setPreviewOpen(true);
            }}
            className="shrink-0 cursor-zoom-in rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <img
              src={preview}
              alt=""
              draggable={false}
              className="size-9 rounded-lg object-cover"
            />
          </button>
        ) : (
          <>
            <span className="grid size-5 shrink-0 place-items-center">
              <FileTypeIcon
                name={attachment.name}
                isDir={isAttachmentFolder(attachment)}
                size={16}
              />
            </span>
            <span className="min-w-0 max-w-[140px] truncate text-[11px] leading-none text-content/80">
              {attachment.name}
            </span>
          </>
        )}
        {onRemove ? (
          <button
            type="button"
            title="Remove"
            aria-label={`Remove ${attachment.name}`}
            onClick={(event) => {
              event.stopPropagation();
              onRemove();
            }}
            className={`grid shrink-0 place-items-center rounded-full text-content/70 hover:bg-content/15 hover:text-content ${
              image
                ? "absolute -right-1 -top-1 size-5 bg-content/20 opacity-100 shadow-sm backdrop-blur-sm"
                : "size-4 text-content/40"
            }`}
          >
            <X className="size-3" strokeWidth={2} />
          </button>
        ) : null}
      </div>
      {image && previewOpen ? (
        <ImageLightbox
          src={preview}
          alt={attachment.name}
          onClose={() => setPreviewOpen(false)}
        />
      ) : null}
    </>
  );
}
