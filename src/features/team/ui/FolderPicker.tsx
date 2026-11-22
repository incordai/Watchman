// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { ChevronUp, Folder, LoaderCircle } from "../../../shared/ui/icons";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import { browseFolders, errorText, fetchWatchedFolders, type FolderListing } from "../model/teamEngine";
import { SECONDARY_BUTTON } from "./parts";

const leaf = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

/**
 * Picks the folder a team shares, browsing through the engine — the machine
 * that will bind it — so the path is the one it can open. Folders the engine
 * already watches are offered first, one tap each.
 */
export function FolderPicker({ value, onChange }: { value: string; onChange: (path: string) => void }) {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [watched, setWatched] = useState<string[]>([]);

  const go = (path: string) => {
    setLoading(true);
    setFailed(false);
    browseFolders(path)
      .then(
        (next) => {
          setListing(next);
          clearError("team:folders");
        },
        (reason: unknown) => {
          setFailed(true);
          reportError("team:folders", "Couldn't read that folder", {
            say: "That folder could not be opened. Pick another folder, or try again.",
            details: errorText(reason) || "cannot read that folder",
          });
        },
      )
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    go("");
    fetchWatchedFolders().then(setWatched, () => setWatched([]));
  }, []);

  return (
    <div className="space-y-2">
      {watched.length ? (
        <div className="flex flex-wrap gap-1.5">
          {watched.map((path) => (
            <button
              key={path}
              type="button"
              title={path}
              onClick={() => onChange(path)}
              className={`rounded-full border px-2.5 py-0.5 text-[11.5px] ${
                value === path
                  ? "border-accent/60 bg-accent/15 text-accent"
                  : "border-content/10 text-content/70 hover:bg-content/10 hover:text-content"
              }`}
            >
              {leaf(path)}
            </button>
          ))}
        </div>
      ) : null}

      <div className="overflow-hidden rounded-lg border border-content/10">
        <div className="flex items-center gap-2 border-b border-content/5 px-2.5 py-1.5">
          <button
            type="button"
            className={SECONDARY_BUTTON}
            disabled={!listing?.path || loading}
            onClick={() => go(listing?.parent ?? "")}
          >
            <ChevronUp className="size-3.5" />
            Up
          </button>
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-content/55" title={listing?.path}>
            {listing?.path || "This computer"}
          </span>
          {loading ? <LoaderCircle className="size-3.5 animate-spin text-content/45" /> : null}
          <button
            type="button"
            className={SECONDARY_BUTTON}
            disabled={!listing?.path}
            onClick={() => listing && onChange(listing.path)}
          >
            Use this folder
          </button>
        </div>
        <ul className="max-h-44 overflow-y-auto py-1">
          {failed ? (
            <li className="px-3 py-2 text-[12px] text-content/45">Not available</li>
          ) : listing && !listing.dirs.length ? (
            <li className="px-3 py-2 text-[12px] text-content/45">No sub-folders here — use this one.</li>
          ) : (
            listing?.dirs.map((dir) => (
              <li key={dir.path}>
                <button
                  type="button"
                  onClick={() => go(dir.path)}
                  className="flex w-full items-center gap-2 px-3 py-1 text-left text-[12.5px] text-content/80 hover:bg-content/5 hover:text-content"
                >
                  <Folder className="size-3.5 shrink-0 text-content/45" />
                  <span className="truncate">{dir.name}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      </div>

      <div className={`truncate text-[11.5px] ${value ? "text-emerald-400" : "text-content/45"}`} title={value}>
        {value ? `✓ ${value}` : "No folder chosen yet"}
      </div>
    </div>
  );
}
