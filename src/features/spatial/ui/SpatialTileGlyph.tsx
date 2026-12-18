// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { SpatialTile } from "../model/spatialHudCatalog";

/** Crisp inline SVG app/surface marks rendered inside glossy Spatial Air-HUD squircles. */
export function SpatialTileGlyph({ tile }: { tile: SpatialTile }) {
  const cls = "size-8";
  switch (tile.glyph) {
    case "projects":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 7a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
          <path d="M8 13h8" />
        </svg>
      );
    case "chat":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12a8.5 8.5 0 0 1-12.3 7.6L3 21l1.4-5.2A8.5 8.5 0 1 1 21 12Z" />
          <circle cx="9" cy="12" r="1" fill="currentColor" />
          <circle cx="12" cy="12" r="1" fill="currentColor" />
          <circle cx="15" cy="12" r="1" fill="currentColor" />
        </svg>
      );
    case "x":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="currentColor">
          <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
        </svg>
      );
    case "instagram":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="18" height="18" rx="5" />
          <circle cx="12" cy="12" r="4.2" />
          <circle cx="17.4" cy="6.6" r="1.1" fill="currentColor" stroke="none" />
        </svg>
      );
    case "tiktok":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none">
          <path
            d="M15.6 3.5c.4 2.1 1.8 3.6 3.9 4v3a7.1 7.1 0 0 1-3.9-1.2v6.1a5.4 5.4 0 1 1-4.7-5.35v3.1a2.35 2.35 0 1 0 1.65 2.25V3.5h3.05Z"
            fill="#25F4EE"
            transform="translate(-0.9 -0.6)"
          />
          <path
            d="M15.6 3.5c.4 2.1 1.8 3.6 3.9 4v3a7.1 7.1 0 0 1-3.9-1.2v6.1a5.4 5.4 0 1 1-4.7-5.35v3.1a2.35 2.35 0 1 0 1.65 2.25V3.5h3.05Z"
            fill="#FE2C55"
            transform="translate(0.9 0.6)"
          />
          <path
            d="M15.6 3.5c.4 2.1 1.8 3.6 3.9 4v3a7.1 7.1 0 0 1-3.9-1.2v6.1a5.4 5.4 0 1 1-4.7-5.35v3.1a2.35 2.35 0 1 0 1.65 2.25V3.5h3.05Z"
            fill="#FFFFFF"
          />
        </svg>
      );
    case "chatgpt":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="3.2" />
          <path d="M12 3.5a4.2 4.2 0 0 1 4.2 4.2c0 .6-.1 1.1-.3 1.6" />
          <path d="M19.4 7.8a4.2 4.2 0 0 1-1.5 5.7c-.5.3-1 .5-1.6.5" />
          <path d="M19.4 16.2a4.2 4.2 0 0 1-5.7 1.5c-.5-.3-.9-.7-1.2-1.2" />
          <path d="M12 20.5a4.2 4.2 0 0 1-4.2-4.2c0-.6.1-1.1.3-1.6" />
          <path d="M4.6 16.2a4.2 4.2 0 0 1 1.5-5.7c.5-.3 1-.5 1.6-.5" />
          <path d="M4.6 7.8a4.2 4.2 0 0 1 5.7-1.5c.5.3.9.7 1.2 1.2" />
        </svg>
      );
    case "youtube":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="currentColor">
          <path d="M22.5 7.2a2.9 2.9 0 0 0-2-2C18.7 4.7 12 4.7 12 4.7s-6.7 0-8.5.5a2.9 2.9 0 0 0-2 2C1 9 1 12 1 12s0 3 .5 4.8a2.9 2.9 0 0 0 2 2c1.8.5 8.5.5 8.5.5s6.7 0 8.5-.5a2.9 2.9 0 0 0 2-2c.5-1.8.5-4.8.5-4.8s0-3-.5-4.8ZM9.8 15.2V8.8L15.4 12l-5.6 3.2Z" />
        </svg>
      );
    case "spotify":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="currentColor">
          <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.6 14.4a.75.75 0 0 1-1 .25c-2.8-1.7-6.3-2.1-10.5-1.15a.75.75 0 1 1-.34-1.46c4.6-1.05 8.5-.6 11.6 1.3a.75.75 0 0 1 .24 1.06Zm1.2-2.7a.9.9 0 0 1-1.25.3c-3.2-1.95-8-2.5-11.8-1.36a.9.9 0 1 1-.52-1.72c4.3-1.3 9.6-.67 13.27 1.56a.9.9 0 0 1 .3 1.22Zm.1-2.8C14 8.6 7.6 8.4 3.9 9.5a1.05 1.05 0 1 1-.6-2c4.3-1.3 11.4-1.05 15.9 1.6a1.05 1.05 0 0 1-1.3 1.8Z" />
        </svg>
      );
    case "github":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="currentColor">
          <path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.53 2.87 8.37 6.84 9.73.5.1.68-.22.68-.49 0-.24-.01-.88-.01-1.73-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.62.07-.62 1 .07 1.53 1.06 1.53 1.06.9 1.57 2.35 1.12 2.92.86.09-.66.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.72 0 0 .84-.28 2.75 1.05A9.38 9.38 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.42.2 2.46.1 2.72.64.72 1.03 1.63 1.03 2.75 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.6.69.49A10.26 10.26 0 0 0 22 12.26C22 6.58 17.52 2 12 2Z" />
        </svg>
      );
    case "gmail":
      return (
        <svg viewBox="0 0 24 24" className={cls}>
          <path fill="#4285F4" d="M3 7.5V18a1.5 1.5 0 0 0 1.5 1.5H7V11.2L3 7.5Z" />
          <path fill="#34A853" d="M21 7.5V18a1.5 1.5 0 0 1-1.5 1.5H17V11.2L21 7.5Z" />
          <path fill="#FBBC05" d="M17 11.2V6.3l3.1-2.3A1.5 1.5 0 0 1 21 5.2v2.3l-4 3.7Z" />
          <path fill="#EA4335" d="M7 11.2 12 15l5-3.8V6.3L12 10 7 6.3v4.9Z" />
          <path fill="#C5221F" d="M3 7.5V5.2A1.5 1.5 0 0 1 3.9 4L7 6.3v4.9L3 7.5Z" />
        </svg>
      );
    case "appletv":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2.5" y="4.5" width="19" height="13" rx="2.5" />
          <path d="M8 20.5h8" />
          <polygon points="10.2,8.5 15.5,11 10.2,13.5" fill="currentColor" stroke="none" />
        </svg>
      );
    case "drive":
      return (
        <svg viewBox="0 0 24 24" className={cls}>
          <path fill="#0066DA" d="M7.7 15.5 4.8 20.5h11.3l2.9-5H7.7Z" />
          <path fill="#00AC47" d="M8.9 3.5 2 15.5l2.8 5 6.9-12-2.8-5Z" />
          <path fill="#FFBA00" d="M15.1 3.5H8.9l6.9 12h6.2l-6.9-12Z" />
        </svg>
      );
    case "notes":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 3.5h8.5L19 8v12.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-16a1 1 0 0 1 1-1Z" />
          <path d="M14 3.5V8h4.5M8.5 12h7M8.5 15.5h5" />
        </svg>
      );
    case "graph":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.8">
          <circle cx="6" cy="7" r="2.2" fill="currentColor" />
          <circle cx="18" cy="7" r="2.2" fill="currentColor" />
          <circle cx="12" cy="17.5" r="2.4" fill="currentColor" />
          <path d="M8 8l3 7.5M16 8l-3 7.5M8.2 7h7.6" />
        </svg>
      );
    case "whiteboard":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="4" width="18" height="13" rx="2" />
          <path d="M7 13l3-3 2.5 2.5L16.5 8.5M8 20l4-3 4 3" />
        </svg>
      );
    case "sessions":
    case "terminal":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="5 8 10 12 5 16" />
          <line x1="12" y1="16" x2="19" y2="16" />
        </svg>
      );
    default:
      return (
        <span className="text-[20px] font-bold tracking-tight">
          {tile.label.slice(0, 2).toUpperCase()}
        </span>
      );
  }
}
