// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useId, type ElementType, type ReactNode } from "react";
import "./watchmanFolder.css";

/**
 * THE FOLDER, FOR EVERY ITEM OF THE SERVICES PAGE (the owner, 2026-11-21): Watchman is this folder, big; every Incord
 * service and every program Watchman works with is the SAME black folder, small, with its own icon, name and state on its
 * front. One component, two sizes (`FolderBox`). The design is "Folder" by junaid_3671 on Uiverse.io, MIT licence (the
 * owner's docs/box.md), credit kept in `watchmanFolder.css`; its markup is here, with the cards' lines replaced by words.
 * The big folder's checkbox is the design's own: a click holds it open.
 */

/** A folder's two sizes: Watchman's is `large`, every service and program is `small`. */
export type FolderSize = "large" | "small";

/** What each card of Watchman's folder says it holds: its name and what is in it. */
export const FOLDER_CARDS: readonly { name: string; holds: readonly string[] }[] = [
  { name: "Memory", holds: ["Lessons and facts", "Topics", "The code index", "Records of work"] },
  { name: "Browser", holds: ["Pages in tabs", "Phone, iPad, desktop", "The element picker", "Pictures for agents"] },
  { name: "Terminal", holds: ["Shells", "Agent CLIs", "Worktrees", "Sessions"] },
];

/** One paper a folder holds: its name and what is on it; `slot` is where it sits among the three (default: its place in the list). */
export type FolderCardSpec = { name: string; holds: readonly string[]; slot?: number };

/** The paper a small folder holds: one blank card peeking out, which says nothing (its front says it all). */
const BLANK_CARD: FolderCardSpec = { name: "", holds: [], slot: 1 };

/** The same shape for every card; `filter` is its own inner shadow, an id unique to the card. */
function Card({ slot, name, holds, filter }: { slot: number; name: string; holds: readonly string[]; filter: string }) {
  return (
    <div className={`wm-card wm-card-${slot + 1}`} data-folder-card={name || undefined}>
      <svg width="164" height="214" viewBox="0 0 164 214" fill="none" xmlns="http://www.w3.org/2000/svg">
        <g filter={`url(#${filter})`}>
          <rect width="163.078" height="213.262" rx="20" fill="var(--card-fill)" />
        </g>
        <rect x="0.5" y="0.5" width="162.078" height="212.262" rx="19.5" stroke="var(--card-stroke)" />
        {name ? (
          <text x="16" y="44" fontSize="17" fontWeight="700" fill="var(--card-ink)">
            {name}
          </text>
        ) : null}
        {holds.map((line, row) => (
          <text key={line} x="16" y={74 + row * 18} fontSize="11.5" fill="var(--card-ink-muted)">
            {line}
          </text>
        ))}
        <defs>
          <filter id={filter} x="0" y="0" width="166.078" height="218.262" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
            <feFlood floodOpacity="0" result="BackgroundImageFix" />
            <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
            <feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha" />
            <feMorphology radius="2" operator="erode" in="SourceAlpha" result="effect1_innerShadow" />
            <feOffset dx="3" dy="5" />
            <feGaussianBlur stdDeviation="3.05" />
            <feComposite in2="hardAlpha" operator="arithmetic" k2="-1" k3="1" />
            <feColorMatrix type="matrix" values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 1 0" />
            <feBlend mode="normal" in2="shape" result="effect1_innerShadow" />
          </filter>
        </defs>
      </svg>
    </div>
  );
}

const FLAP_PATH =
  "M0 25C0 11.1929 11.1929 0 25 0H136.084C143.044 0 149.689 2.90139 154.42 8.00608L178.08 33.5343C182.811 38.639 189.456 41.5404 196.416 41.5404H296C309.807 41.5404 321 52.7333 321 66.5404V216C321 229.807 309.807 241 296 241H25C11.1929 241 0 229.807 0 216V25Z";
const FLAP_EDGE =
  "M25 0.5H136.084C142.905 0.5 149.417 3.3431 154.054 8.3457L177.713 33.874C182.539 39.0808 189.317 42.04 196.416 42.04H296C309.531 42.04 320.5 53.0092 320.5 66.54V216C320.5 229.531 309.531 240.5 296 240.5H25C11.469 240.5 0.5 229.531 0.5 216V25C0.5 11.469 11.469 0.5 25 0.5Z";

/**
 * One folder, at `size`. `cards` are the papers it holds (Watchman's three; a small folder's one blank one), `children` what
 * is written on its front (a small folder's icon, name and state). Extra props (`data-*`) land on the folder itself, so the
 * page can find it. Only the large folder opens on a click.
 */
export function FolderBox({
  size,
  cards,
  children,
  folderRef,
  ...rest
}: {
  size: FolderSize;
  cards?: readonly FolderCardSpec[];
  children?: ReactNode;
  /** The folder's own element, for the page to measure where a connector meets it. */
  folderRef?: (element: HTMLElement | null) => void;
  [data: `data-${string}`]: string | undefined;
}) {
  const uid = useId().replace(/:/g, "");
  const papers: readonly FolderCardSpec[] = cards ?? (size === "large" ? FOLDER_CARDS : [BLANK_CARD]);
  // The design's own click-to-hold-open is the big folder's; a small one carries buttons, which a label would swallow.
  const Root: ElementType = size === "large" ? "label" : "div";
  return (
    <Root ref={folderRef} className={`wm-folder wm-size-${size}`} data-folder data-folder-size={size} {...rest}>
      {size === "large" ? <input type="checkbox" className="wm-toggle" aria-label="Open the Watchman folder" /> : null}
      <div className="wm-stage">
        <div className="wm-back" />
        <div className="wm-cards">
          {papers.map((card, index) => (
            <Card key={`${card.name}-${index}`} slot={card.slot ?? index} name={card.name} holds={card.holds} filter={`wm-card-${uid}-${index}`} />
          ))}
        </div>
        <div className="wm-flap">
          <div className="wm-flap-blur" />
          <svg width="321" height="241" viewBox="0 0 321 241" fill="none" xmlns="http://www.w3.org/2000/svg">
            <g filter={`url(#wm-flap-${uid})`}>
              <path d={FLAP_PATH} fill="var(--flap-fill)" fillOpacity="var(--flap-fill-opacity)" />
              <path d={FLAP_EDGE} stroke="var(--flap-stroke)" />
            </g>
            <defs>
              <filter id={`wm-flap-${uid}`} x="-25.4" y="-25.4" width="371.8" height="291.8" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
                <feFlood floodOpacity="0" result="BackgroundImageFix" />
                <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
                <feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha" />
                <feOffset />
                <feGaussianBlur stdDeviation="2.65" />
                <feComposite in2="hardAlpha" operator="arithmetic" k2="-1" k3="1" />
                <feColorMatrix type="matrix" values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0.37 0" />
                <feBlend mode="normal" in2="shape" result="effect1_innerShadow_flap" />
              </filter>
            </defs>
          </svg>
        </div>
      </div>
      {children ? <div className="wm-front">{children}</div> : null}
    </Root>
  );
}

/**
 * WATCHMAN'S LOGO: the big folder, its cards labelled with what Watchman holds, and `children` written on its front (the
 * Services page puts Watchman's name and what is connected there: the owner, 2026-11-22, "all the text in the box").
 */
export function WatchmanFolder({ folderRef, children }: { folderRef?: (element: HTMLElement | null) => void; children?: ReactNode }) {
  return (
    <FolderBox size="large" data-watchman-folder="" folderRef={folderRef}>
      {children}
    </FolderBox>
  );
}
