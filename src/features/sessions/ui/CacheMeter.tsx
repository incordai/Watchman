// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useRef, useState } from "react";
import { Popover } from "../../../shared/ui/Popover";

/**
 * The prompt cache as a circle beside the context meter: red warm, blue cold
 * (the owner, 2026-10-23), and on hover the same glass popup as
 * `ContextMeter.tsx` (the owner, 2026-10-24): the state, then the model and the
 * last request, then what the cache guard will do and when (`plan`, cacheGuard.ts
 * expiryPlan; the owner, 2026-10-25: the countdown restarting looked like it
 * never clears). The state comes from `model/cacheGuard.ts` cacheDot, via
 * `SessionPane.tsx` and `Composer.tsx`.
 */
export function CacheMeter({
  cache,
}: {
  /** `lifetime`: the provider's cache lifetime is not known, said so (`cacheGuard.ts` cacheDot). */
  cache: { warm: boolean; label: string; detail: string; plan?: string; lifetime?: string };
}) {
  const [hovered, setHovered] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={root}
      className="relative mr-1.5 grid shrink-0 place-items-center"
      onMouseEnter={() => setHovered(true)}      onMouseLeave={() => setHovered(false)}
    >
      <span
        role="img"
        aria-label={[cache.label, cache.detail, cache.plan, cache.lifetime].filter(Boolean).join(", ")}
        data-cache={cache.warm ? "warm" : "cold"}
        className={`size-2.5 rounded-full ${cache.warm ? "bg-red-400" : "bg-sky-400"}`}
      />
      {hovered ? (
        <Popover anchor={root} side="top" align="end" className="pointer-events-none w-max px-2.5 py-1.5">
          <div className="text-[12px] leading-4 text-content">{cache.label}</div>
          <div className="text-[11px] leading-4 text-content/50">{cache.detail}</div>
          {cache.plan ? <div className="text-[11px] leading-4 text-content/50">{cache.plan}</div> : null}
          {cache.lifetime ? <div className="text-[11px] leading-4 text-amber-400/90">{cache.lifetime}</div> : null}
        </Popover>
      ) : null}
    </div>
  );
}
