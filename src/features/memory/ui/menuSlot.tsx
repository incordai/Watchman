// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Search } from "../../../shared/ui/icons";

/**
 * The spot in the Memory menu right under the active page's row. A page puts
 * its own chooser there — the graph's spaces, tool records' projects — so the
 * choice sits in the menu, not over the page.
 */
export const MemoryMenuSlot = createContext<HTMLElement | null>(null);

export function MenuPanel({ children }: { children: ReactNode }) {
  const slot = useContext(MemoryMenuSlot);
  return slot ? createPortal(children, slot) : null;
}

/**
 * The right side of the Memory window's top bar. A page puts its own details
 * there — which project it shows, how fresh it is — so they sit in the bar
 * beside the page title, as every other view's title does, not over the page.
 */
export const MemoryHeaderSlot = createContext<HTMLElement | null>(null);

export function HeaderPanel({ children }: { children: ReactNode }) {
  const slot = useContext(MemoryHeaderSlot);
  return slot ? createPortal(children, slot) : null;
}

export interface MenuOption {
  value: string;
  label: string;
  /** Right-aligned detail: a count, or how fresh it is. */
  hint?: string;
  keywords?: string;
}

/** A search box over a short list, living in the menu under its page. */
export function MenuSearchList({
  label,
  placeholder,
  value,
  options,
  onChange,
  status,
}: {
  label: string;
  placeholder: string;
  value: string;
  options: readonly MenuOption[];
  onChange: (value: string) => void;
  /** Said in place of the list while there is nothing to choose: loading, or unreachable. */
  status?: string;
}) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return needle
      ? options.filter((o) => `${o.label}\n${o.keywords ?? ""}`.toLocaleLowerCase().includes(needle))
      : options;
  }, [options, query]);

  return (
    <div className="mt-1 mb-1.5 ml-3 flex flex-col gap-1 border-l border-stroke pl-2">
      <label className="relative flex h-7 items-center">
        <Search className="pointer-events-none absolute left-2 size-3 text-content/40" />
        <span className="sr-only">{label}</span>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          className="h-7 w-full rounded-md border border-content/10 bg-transparent pl-6.5 pr-2 text-[12px] text-content outline-none placeholder:text-content/35 focus:border-content/25"
        />
      </label>
      <ul role="listbox" aria-label={label} className="flex max-h-[45vh] flex-col gap-px overflow-y-auto overscroll-none">
        {shown.map((option) => {
          const selected = option.value === value;
          return (
            <li key={option.value}>
              <button
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => onChange(option.value)}
                title={option.label}
                className={`flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[12px] ${
                  selected
                    ? "bg-selection text-content"
                    : "text-content/55 hover:bg-content/5 hover:text-content"
                }`}
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {option.hint ? (
                  <span className="shrink-0 text-[10.5px] tabular-nums text-content/35">{option.hint}</span>
                ) : null}
              </button>
            </li>
          );
        })}
        {shown.length === 0 ? (
          <li className="px-2 py-1.5 text-[11px] text-content/40">
            {options.length === 0 ? (status ?? "Nothing yet") : "No match"}
          </li>
        ) : null}
      </ul>
    </div>
  );
}
