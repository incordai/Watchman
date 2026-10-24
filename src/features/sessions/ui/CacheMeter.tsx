import { useRef, useState } from "react";
import { Popover } from "../../../shared/ui/Popover";

/**
 * The prompt cache as a circle beside the context meter: red warm, blue cold
 * (the owner, 2026-10-23), and on hover the same glass popup as
 * `ContextMeter.tsx` (the owner, 2026-10-24): the state, then the model and the
 * last request. The state comes from `model/cacheGuard.ts` cacheDot, via
 * `SessionPane.tsx` and `Composer.tsx`.
 */
export function CacheMeter({ cache }: { cache: { warm: boolean; label: string; detail: string } }) {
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
        aria-label={`${cache.label}, ${cache.detail}`}
        data-cache={cache.warm ? "warm" : "cold"}
        className={`size-2.5 rounded-full ${cache.warm ? "bg-red-400" : "bg-sky-400"}`}
      />
      {hovered ? (
        <Popover anchor={root} side="top" align="end" className="pointer-events-none w-max px-2.5 py-1.5">
          <div className="text-[12px] leading-4 text-content">{cache.label}</div>
          <div className="text-[11px] leading-4 text-content/50">{cache.detail}</div>
        </Popover>
      ) : null}
    </div>
  );
}
