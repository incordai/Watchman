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
} from "react";
import { Search, X } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import {
  searchSettings,
  type SettingsSearchResult,
  type SettingsSectionId,
} from "../model/settings";

/**
 * Icon trigger in the Settings top bar that opens a floating search panel so the
 * top bar never crowds or overlaps left-side items on desktop or mobile.
 */
export function SettingsSearch({
  onReveal,
}: {
  onReveal: (section: SettingsSectionId, settingId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const results = useMemo(() => searchSettings(query), [query]);
  const hasQuery = query.trim().length > 0;

  useEffect(() => setActive(0), [query]);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => input.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  const close = (refocusTrigger = false) => {
    setOpen(false);
    setQuery("");
    if (refocusTrigger) trigger.current?.focus();
  };

  const go = (result: SettingsSearchResult | undefined) => {
    if (!result) return;
    onReveal(result.section, result.settingId);
    close();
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
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (query) {
        setQuery("");
      } else {
        close(true);
      }
    }
  };

  return (
    <div ref={root} className="relative shrink-0">
      <button
        ref={trigger}
        type="button"
        aria-label="Search settings"
        title="Search settings"
        aria-expanded={open}
        aria-haspopup="dialog"
        data-settings-search-trigger
        onClick={() => setOpen((was) => !was)}
        className={`grid size-7 shrink-0 place-items-center rounded-md transition-colors ${
          open
            ? "bg-selection text-content"
            : "text-content/55 hover:bg-content/10 hover:text-content"
        }`}
      >
        <Search className="size-3.5" strokeWidth={1.75} />
      </button>
      {open ? (
        <Popover
          anchor={root}
          side="bottom"
          align="end"
          width={320}
          maxHeight={380}
          onDismiss={(reason) => close(reason === "escape")}
          role="dialog"
          aria-label="Search settings"
          data-settings-search-popover
          className="flex flex-col overflow-hidden p-1.5"
        >
          <label className="flex h-8 shrink-0 items-center gap-2 rounded-lg border border-content/12 bg-content/[0.03] px-2.5 text-content/50 focus-within:border-accent/60">
            <Search className="size-3.5 shrink-0" strokeWidth={1.75} />
            <input
              ref={input}
              role="combobox"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Search settings…"
              aria-label="Search settings"
              aria-expanded={hasQuery}
              aria-controls={listId}
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 bg-transparent text-[12.5px] text-content outline-none placeholder:text-content/35"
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
          {hasQuery ? (
            <div
              id={listId}
              role="listbox"
              aria-label="Settings search results"
              className="mt-1.5 min-h-0 flex-1 overflow-y-auto overscroll-contain"
            >
              {results.length === 0 ? (
                <p className="px-2 py-2 text-[12px] text-content/45">No matching settings</p>
              ) : (
                results.map((result, index) => (
                  <button
                    key={`${result.section}:${result.settingId ?? "*"}`}
                    type="button"
                    role="option"
                    aria-selected={index === active}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => go(result)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] ${
                      index === active
                        ? "bg-selection text-content"
                        : "text-content hover:bg-content/5"
                    }`}
                  >
                    <span className="min-w-0 flex-1 truncate">{result.label}</span>
                    <span className="shrink-0 text-[11px] text-content/40">
                      {result.settingId ? result.sectionLabel : "Page"}
                    </span>
                  </button>
                ))
              )}
            </div>
          ) : (
            <p className="px-2 py-2 text-[11.5px] text-content/40">
              Type to jump to any setting or section.
            </p>
          )}
        </Popover>
      ) : null}
    </div>
  );
}
