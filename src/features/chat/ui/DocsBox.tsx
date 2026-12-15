// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { File } from "../../../shared/ui/icons";
import { openLink } from "../../browser/model/openLink";
import type { DocCardItem } from "../model/chatCardsData";
import { SiteFavicon } from "./NewsBox";

export interface DocsBoxProps {
  items: DocCardItem[];
  title?: string;
  /** Render seamlessly inside an existing card without creating a second nested box. */
  embedded?: boolean;
  /** Omit top divider when this embedded section is the first block in its container. */
  embeddedFirst?: boolean;
}

export function DocsBox({
  items,
  title = "Documents & Filings",
  embedded = false,
  embeddedFirst = false,
}: DocsBoxProps) {
  if (items.length === 0) return null;

  const boxClass = embedded
    ? `wm-news-box is-embedded${embeddedFirst ? " is-embedded-first" : ""}`
    : "wm-news-box liquid-glass";

  return (
    <section
      className={boxClass}
      aria-label={title}
      data-docs-box="true"
      data-embedded={embedded ? "true" : "false"}
    >
      <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-content/75">
        <File className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
        <span>{title}</span>
        <span className="font-mono text-[10px] font-normal text-content/50">{items.length}</span>
      </div>

      <div className="flex flex-col">
        {items.map((doc) => (
          <div
            key={doc.id}
            data-doc-item={doc.kind}
            className="flex min-w-0 items-center gap-2.5 border-b border-stroke/40 py-1.5 last:border-b-0"
          >
            <span
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-content/12 bg-content/[0.04] text-accent"
              aria-hidden="true"
            >
              <File className="h-3.5 w-3.5" />
            </span>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-content/55">
                <span className="rounded bg-content/[0.08] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-content/80">
                  {doc.docType}
                </span>
                <SiteFavicon url={doc.url} source={doc.source} size="xs" />
                <span>{doc.source}</span>
                {doc.dateLabel ? (
                  <>
                    <span>·</span>
                    <span className="font-mono tabular-nums">{doc.dateLabel}</span>
                  </>
                ) : null}
              </div>
              {doc.url ? (
                <a
                  href={doc.url}
                  onClick={(event) => {
                    event.preventDefault();
                    void openLink(doc.url!);
                  }}
                  className="mt-0.5 block truncate text-[12px] font-medium text-content hover:underline"
                  title={doc.title}
                >
                  {doc.title}
                </a>
              ) : (
                <div className="mt-0.5 truncate text-[12px] font-medium text-content" title={doc.title}>
                  {doc.title}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
