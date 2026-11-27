// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import { Check, RefreshCw, Search, Trash2 } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import {
  pickStyleSuggestions,
  STUDIO_PRESET_CATEGORIES,
  STUDIO_PRESETS,
} from "../model/designCatalog";
import type { DesignSubTypeId, LyricsConfig, StudioPreset } from "../model/designTypes";

export function StylesModal({
  subType,
  value,
  onChange,
  onClose,
}: {
  subType: DesignSubTypeId;
  value: string;
  onChange: (next: string) => void;
  onClose: () => void;
}) {
  const [seed, setSeed] = useState(0);
  const suggestions = pickStyleSuggestions(subType, 6, seed);

  const appendTag = (tag: string) => {
    const existing = value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (existing.some((s) => s.toLowerCase() === tag.toLowerCase())) return;
    onChange(existing.length ? `${existing.join(", ")}, ${tag}` : tag);
  };

  return (
    <Modal title="Style Direction" description="Add visual or musical style descriptors" size="md" onClose={onClose}>
      <div className="space-y-3.5 px-4 pb-4 pt-3">
        <div className="flex items-center justify-between">
          <span className="text-[11.5px] font-medium text-content/55">Comma-separated style tags</span>
          <button
            type="button"
            onClick={() => onChange("")}
            disabled={!value.trim()}
            className="flex h-7 items-center gap-1.5 rounded-md border border-content/10 px-2 text-[11.5px] text-content/65 transition-[background-color,color,transform] duration-150 ease-out hover:bg-content/5 hover:text-content active:scale-[0.97] disabled:opacity-40"
          >
            <Trash2 className="size-3" />
            <span>Clear</span>
          </button>
        </div>

        <textarea
          rows={3}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="e.g. Volumetric Lighting, 35mm Film Grain, Editorial Macro"
          className="w-full resize-none rounded-lg border border-content/10 bg-content/3 p-3 text-[12.5px] leading-relaxed text-content placeholder:text-content/35 focus:border-accent/60 focus:outline-none"
        />

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            title="Shuffle style suggestions"
            aria-label="Shuffle style suggestions"
            onClick={() => setSeed((s) => s + 3)}
            className="grid size-7 shrink-0 place-items-center rounded-full border border-content/10 text-content/65 transition-[background-color,color,transform] duration-150 ease-out hover:bg-content/8 hover:text-content active:scale-[0.95]"
          >
            <RefreshCw className="size-3.5" />
          </button>
          {suggestions.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => appendTag(tag)}
              className="h-7 rounded-full border border-content/10 px-2.5 text-[11.5px] text-content/80 transition-[background-color,border-color,color,transform] duration-150 ease-out hover:border-accent/50 hover:bg-content/5 hover:text-content active:scale-[0.97]"
            >
              + {tag}
            </button>
          ))}
        </div>

        <div className="flex justify-end pt-1">
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}

function PresetGridCard({
  preset,
  active,
  onPick,
}: {
  preset: StudioPreset;
  active: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      className={`group relative flex flex-col overflow-hidden rounded-xl border text-left transition-[border-color,transform] duration-150 ease-out active:scale-[0.98] ${
        active ? "border-accent ring-1 ring-accent" : "border-content/10 hover:border-content/25"
      }`}
    >
      <div className="relative h-20 w-full" style={{ background: preset.swatch }}>
        {active ? (
          <span className="absolute right-2 top-2 grid size-5 place-items-center rounded-full bg-accent text-accent-foreground">
            <Check className="size-3" />
          </span>
        ) : null}
      </div>
      <div className="space-y-0.5 bg-content/3 p-2.5">
        <div className="text-[12px] font-semibold text-content">{preset.label}</div>
        <div className="line-clamp-2 text-[11px] leading-snug text-content/55">{preset.description}</div>
      </div>
    </button>
  );
}

export function PresetsModal({
  selected,
  onSelect,
  onClose,
}: {
  selected: string | null;
  onSelect: (presetId: string | null) => void;
  onClose: () => void;
}) {
  const [category, setCategory] = useState("All presets");
  const [query, setQuery] = useState("");

  const filtered = STUDIO_PRESETS.filter((preset) => {
    const catOk = category === "All presets" || preset.category === category;
    const q = query.trim().toLowerCase();
    const qOk = !q || preset.label.toLowerCase().includes(q) || preset.description.toLowerCase().includes(q);
    return catOk && qOk;
  });

  return (
    <Modal title="Visual Presets" description="Curated lighting, lens, and material directions" size="md" fitViewport onClose={onClose}>
      <div className="flex min-h-[360px] flex-col sm:flex-row">
        <aside className="flex shrink-0 flex-wrap gap-1 border-b border-stroke p-3 sm:w-40 sm:flex-col sm:border-b-0 sm:border-r">
          {STUDIO_PRESET_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={`rounded-md px-2.5 py-1.5 text-left text-[12px] transition-[background-color,color] duration-150 ease-out ${
                cat === category ? "bg-selection font-medium text-content" : "text-content/65 hover:bg-content/5 hover:text-content"
              }`}
            >
              {cat}
            </button>
          ))}
        </aside>

        <div className="flex min-w-0 flex-1 flex-col gap-3 p-3.5">
          <div className="flex items-center gap-2">
            <label className="flex h-8 flex-1 items-center gap-2 rounded-md border border-content/10 px-2.5 focus-within:border-accent/60">
              <Search className="size-3.5 text-content/40" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search presets…"
                className="min-w-0 flex-1 bg-transparent text-[12.5px] text-content placeholder:text-content/35 focus:outline-none"
              />
            </label>
            {selected ? (
              <button
                type="button"
                onClick={() => {
                  onSelect(null);
                  onClose();
                }}
                className="h-8 rounded-md border border-content/10 px-2.5 text-[11.5px] text-content/70 hover:bg-content/5 hover:text-content"
              >
                Clear
              </button>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-2.5 overflow-y-auto pb-1">
            {filtered.map((preset) => (
              <PresetGridCard
                key={preset.id}
                preset={preset}
                active={preset.id === selected}
                onPick={() => {
                  onSelect(preset.id);
                  onClose();
                }}
              />
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}

export function LyricsModal({
  value,
  onChange,
  onClose,
}: {
  value: LyricsConfig;
  onChange: (next: LyricsConfig) => void;
  onClose: () => void;
}) {
  return (
    <Modal title="Song Lyrics & Arrangement" description="Auto-generate lyrics or write custom verses" size="md" onClose={onClose}>
      <div className="space-y-3.5 px-4 pb-4 pt-3">
        <div className="flex items-center justify-between">
          <div className="inline-flex rounded-lg border border-content/10 bg-content/3 p-0.5">
            {(["auto", "write"] as const).map((mode) => {
              const active = value.mode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onChange({ ...value, mode })}
                  className={`rounded-md px-3 py-1 text-[12px] font-medium transition-[background-color,color] duration-150 ease-out ${
                    active ? "bg-selection text-content" : "text-content/60 hover:text-content"
                  }`}
                >
                  {mode === "auto" ? "Auto Lyrics" : "Write Lyrics"}
                </button>
              );
            })}
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-[12px] text-content/80">
            <input
              type="checkbox"
              checked={value.instrumental}
              onChange={(e) => onChange({ ...value, instrumental: e.target.checked })}
              className="accent-accent"
            />
            <span>Instrumental</span>
          </label>
        </div>

        <textarea
          rows={6}
          disabled={value.mode === "auto" || value.instrumental}
          value={value.text}
          onChange={(e) => onChange({ ...value, text: e.target.value })}
          placeholder={
            value.instrumental
              ? "Instrumental track — no vocals."
              : value.mode === "auto"
                ? "Lyrics will be composed automatically from your prompt."
                : "[Verse 1]\nWrite your lyrics here…"
          }
          className="w-full resize-none rounded-lg border border-content/10 bg-content/3 p-3 text-[12.5px] leading-relaxed text-content placeholder:text-content/35 focus:border-accent/60 focus:outline-none disabled:opacity-50"
        />

        <div className="flex justify-end">
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
            Save
          </button>
        </div>
      </div>
    </Modal>
  );
}
