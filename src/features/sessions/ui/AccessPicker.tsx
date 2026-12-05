// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  ChevronDown,
  Lock,
  Pencil,
  Shield,
  Sparkles,
} from "../../../shared/ui/icons";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  RUNTIME_MODE_HINT,
  RUNTIME_MODE_LABEL,
  RUNTIME_MODES,
  type RuntimeMode,
} from "../model/session";
import {
  AUTHORITY_HINT,
  AUTHORITY_LABEL,
  AUTHORITY_LEVELS,
  authorityToRuntimeMode,
  fetchProjectAuthority,
  runtimeModeToAuthority,
  sameProject,
  setProjectAuthority,
  subscribeProjectAuthority,
  type AuthorityLevel,
} from "../../memory/model/proxy";
import { Popover } from "../../../shared/ui/Popover";

type Props = {
  value: RuntimeMode;
  onChange: (mode: RuntimeMode) => void;
  onClose?: () => void;
  busy?: boolean;
  /** Project folder path: when set, authority is read/written directly from Inmem (0 = Proxy Off, 1..3 = Proxy levels). */
  projectCwd?: string;
  /** Pins the picker to `value`: the other modes show but cannot be chosen, and this says why. */
  lockedNote?: string;
};

const MENU_WIDTH = 304;

const ICONS: Record<RuntimeMode, typeof Lock> = {
  supervised: Lock,
  "auto-accept-edits": Pencil,
  auto: Sparkles,
  "full-access": Shield,
};

const AUTHORITY_ICONS: Record<AuthorityLevel, typeof Lock> = {
  0: Lock,
  1: Sparkles,
  2: Pencil,
  3: Shield,
};

export function AccessPicker({
  value,
  onChange,
  onClose,
  busy = false,
  projectCwd,
  lockedNote,
}: Props) {
  const useInmem = Boolean(projectCwd?.trim());
  const [open, setOpen] = useState(false);
  const [authority, setAuthority] = useState<AuthorityLevel>(() =>
    runtimeModeToAuthority(value),
  );
  const itemCount = useInmem ? AUTHORITY_LEVELS.length : RUNTIME_MODES.length;
  const [active, setActive] = useState(() =>
    useInmem
      ? AUTHORITY_LEVELS.indexOf(authority)
      : Math.max(0, RUNTIME_MODES.indexOf(value)),
  );
  const root = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const cwd = projectCwd?.trim();
    if (!cwd) return;
    let alive = true;
    void fetchProjectAuthority(cwd)
      .then((level) => {
        if (!alive) return;
        setAuthority(level);
        const derived = authorityToRuntimeMode(level);
        if (derived !== value) onChangeRef.current(derived);
      })
      .catch(() => {
        // Engine unavailable: keep current local fallback cleanly.
      });
    const unsub = subscribeProjectAuthority((proj, level) => {
      if (!alive || !sameProject(proj, cwd)) return;
      setAuthority(level);
      const derived = authorityToRuntimeMode(level);
      if (derived !== value) onChangeRef.current(derived);
    });
    return () => {
      alive = false;
      unsub();
    };
  }, [projectCwd]);

  const Icon = useInmem ? AUTHORITY_ICONS[authority] : ICONS[value];
  const triggerLabel = useInmem
    ? AUTHORITY_LABEL[authority]
    : RUNTIME_MODE_LABEL[value];
  const triggerHint = useInmem
    ? AUTHORITY_HINT[authority]
    : RUNTIME_MODE_HINT[value];
  const isFullAccess = useInmem ? authority === 3 : value === "full-access";

  const dismiss = (restore: boolean) => {
    setOpen(false);
    if (restore) onCloseRef.current?.();
  };

  useEffect(() => {
    if (!open) return;
    setActive(
      useInmem
        ? Math.max(0, AUTHORITY_LEVELS.indexOf(authority))
        : Math.max(0, RUNTIME_MODES.indexOf(value)),
    );
  }, [open, useInmem, authority, value]);

  const pickMode = (mode: RuntimeMode) => {
    if (lockedNote && mode !== value) return;
    onChange(mode);
    dismiss(true);
  };

  const pickAuthority = (level: AuthorityLevel) => {
    if (lockedNote && level !== authority) return;
    setAuthority(level);
    onChange(authorityToRuntimeMode(level));
    const cwd = projectCwd?.trim();
    if (cwd) {
      void setProjectAuthority(cwd, level).catch(() => {
        // Fail soft if engine restarts mid-click.
      });
    }
    dismiss(true);
  };

  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(itemCount - 1, i + 1));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (useInmem) {
        const level = AUTHORITY_LEVELS[active];
        if (level !== undefined) pickAuthority(level);
      } else {
        const mode = RUNTIME_MODES[active];
        if (mode) pickMode(mode);
      }
    }
  };

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        data-access-picker-trigger
        data-phone-pill
        title={`${triggerHint}${busy ? " Changes apply to the next turn." : ""}`}
        aria-label={triggerLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (open) {
            dismiss(true);
            return;
          }
          setOpen(true);
        }}
        className={`flex h-6.5 max-w-52 items-center gap-1 rounded-md px-1.5 ${
          open
            ? "bg-selection text-content"
            : "bg-selection text-content hover:bg-selection-hover"
        }`}
      >
        <Icon
          className={`size-3.5 shrink-0 ${isFullAccess ? "text-amber-400/90" : ""}`}
          strokeWidth={1.75}
        />
        <span data-phone-pill-label className="min-w-0 truncate text-[11px]">
          {triggerLabel}
        </span>
        <span data-phone-pill-chevron className="inline-flex shrink-0 items-center">
          <ChevronDown
            className={`size-3 shrink-0 text-content/50 ${open ? "rotate-180" : ""}`}
            strokeWidth={1.75}
          />
        </span>
      </button>
      {open ? (
        <Popover
          anchor={root}
          side="top"
          width={MENU_WIDTH}
          autoFocus
          onDismiss={(reason) => dismiss(reason === "escape")}
          role="listbox"
          aria-label="Access"
          data-access-picker
          tabIndex={-1}
          onKeyDown={onMenuKey}
          className="p-1"
        >
          {useInmem
            ? AUTHORITY_LEVELS.map((level, index) => {
                const ModeIcon = AUTHORITY_ICONS[level];
                const selected = level === authority;
                const highlighted = index === active;
                const unavailable = Boolean(lockedNote) && !selected;
                return (
                  <button
                    key={level}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    aria-disabled={unavailable || undefined}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => pickAuthority(level)}
                    className={`flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left ${
                      unavailable
                        ? "cursor-default text-content opacity-40"
                        : highlighted || selected
                          ? "bg-selection text-content"
                          : "text-content hover:bg-content/5"
                    }`}
                  >
                    <ModeIcon
                      className={`mt-0.5 size-3.5 shrink-0 ${level === 3 ? "text-amber-400/90" : "text-content/70"}`}
                      strokeWidth={1.75}
                    />
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium leading-5">
                        {AUTHORITY_LABEL[level]}
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-4 text-content/50">
                        {AUTHORITY_HINT[level]}
                      </span>
                    </span>
                  </button>
                );
              })
            : RUNTIME_MODES.map((mode, index) => {
                const ModeIcon = ICONS[mode];
                const selected = mode === value;
                const highlighted = index === active;
                const unavailable = Boolean(lockedNote) && !selected;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    aria-disabled={unavailable || undefined}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => pickMode(mode)}
                    className={`flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left ${
                      unavailable
                        ? "cursor-default text-content opacity-40"
                        : highlighted || selected
                          ? "bg-selection text-content"
                          : "text-content hover:bg-content/5"
                    }`}
                  >
                    <ModeIcon
                      className={`mt-0.5 size-3.5 shrink-0 ${mode === "full-access" ? "text-amber-400/90" : "text-content/70"}`}
                      strokeWidth={1.75}
                    />
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium leading-5">
                        {RUNTIME_MODE_LABEL[mode]}
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-4 text-content/50">
                        {RUNTIME_MODE_HINT[mode]}
                      </span>
                    </span>
                  </button>
                );
              })}
          {lockedNote ? (
            <p className="px-2 py-1.5 text-[11px] leading-4 text-content/50">{lockedNote}</p>
          ) : null}
          {busy ? (
            <p className="px-2 py-1.5 text-[11px] leading-4 text-content/50">
              Access changes apply to the next turn. Stop and resend to apply
              them now.
            </p>
          ) : null}
        </Popover>
      ) : null}
    </div>
  );
}
