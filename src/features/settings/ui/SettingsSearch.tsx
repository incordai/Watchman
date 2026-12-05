// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { Search, X } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import {
  searchSettings,
  type SettingsSearchResult,
  type SettingsSectionId,
} from "../model/settings";

function SettingsSearchResultsPopover({
  anchor,
  listId,
  results,
  active,
  onActive,
  onPick,
  onDismiss,
}: {
  anchor: RefObject<HTMLDivElement | null>;
  listId: string;
  results: SettingsSearchResult[];
  active: number;
  onActive: (index: number) => void;
  onPick: (result: SettingsSearchResult) => void;
  onDismiss: (reason: "outside" | "escape") => void;
}) {
  return (
    <Popover
      anchor={anchor}
      side="bottom"
      align="end"
      width={300}
      maxHeight={320}
      onDismiss={onDismiss}
      id={listId}
      role="listbox"
      aria-label="Settings search results"
      className="overflow-y-auto overscroll-contain p-1"
    >
      {results.length === 0 ? (
        <p className="px-2 py-1.5 text-[12px] text-content/45">No matching settings</p>
      ) : (
        results.map((result, index) => (
          <button
            key={`${result.section}:${result.settingId ?? "*"}`}
            type="button"
            role="option"
            aria-selected={index === active}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => onActive(index)}
            onClick={() => onPick(result)}
            className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] ${
              index === active ? "bg-selection text-content" : "text-content hover:bg-content/5"
            }`}
          >
            <span className="min-w-0 flex-1 truncate">{result.label}</span>
            <span className="shrink-0 text-[11px] text-content/40">
              {result.settingId ? result.sectionLabel : "Page"}
            </span>
          </button>
        ))
      )}
    </Popover>
  );
}

/** Jumps to any setting by name, including ones on another page. */
export function SettingsSearch({
  onReveal,
}: {
  onReveal: (section: SettingsSectionId, settingId: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const results = useMemo(() => searchSettings(query), [query]);
  const open = query.trim().length > 0;

  useEffect(() => setActive(0), [query]);

  const go = (result: SettingsSearchResult | undefined) => {
    if (!result) return;
    onReveal(result.section, result.settingId);
    setQuery("");
    input.current?.blur();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(results.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      go(results[active]);
    }
  };

  return (
    <div ref={root} className="relative shrink-0">
      <label className="flex h-7 w-32 items-center gap-1.5 rounded-md border border-content/10 px-2 text-content/45 focus-within:border-content/20 sm:w-48 sm:gap-2">
        <Search className="size-3.5 shrink-0" strokeWidth={1.75} />
        <input
          ref={input}
          role="combobox"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Search settings"
          aria-label="Search settings"
          aria-expanded={open}
          aria-controls={listId}
          spellCheck={false}
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent text-[12px] text-content outline-none placeholder:text-content/35"
        />
        {query ? (
          <button
            type="button"
            aria-label="Clear settings search"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setQuery("");
              input.current?.focus();
            }}
            className="grid size-4 shrink-0 place-items-center rounded text-content/45 hover:text-content"
          >
            <X className="size-3" strokeWidth={2} />
          </button>
        ) : null}
      </label>
      {open ? (
        <SettingsSearchResultsPopover
          anchor={root}
          listId={listId}
          results={results}
          active={active}
          onActive={setActive}
          onPick={go}
          onDismiss={(reason) => {
            setQuery("");
            if (reason === "escape") input.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}
