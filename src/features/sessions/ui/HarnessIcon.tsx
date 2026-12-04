// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ReactNode } from "react";
import claude from "../../../assets/providers/claude.svg";
import codex from "../../../assets/providers/codex.svg";
import copilot from "../../../assets/providers/copilot.svg";
import cursor from "../../../assets/providers/cursor.svg";
import fx from "../../../assets/providers/fx.svg";
import grok from "../../../assets/providers/grok.svg";
import hermes from "../../../assets/providers/hermes.svg";
import incode from "../../../assets/providers/incode.png";
import omp from "../../../assets/providers/omp.svg";
import opencode from "../../../assets/providers/opencode.svg";
import pi from "../../../assets/providers/pi.svg";
import antigravity from "../../../assets/providers/antigravity.svg";
import api from "../../../assets/providers/api.svg";
import apiZai from "../../../assets/providers/zai.svg";
import apiOpenrouter from "../../../assets/providers/openrouter-color.svg";
import openai from "../../../assets/providers/openai.svg";
import gemini from "../../../assets/providers/gemini.svg";
import fal from "../../../assets/providers/fal.svg";
import runware from "../../../assets/providers/runware.svg";
import atlascloud from "../../../assets/providers/atlascloud.svg";
import deepseek from "../../../assets/providers/deepseek-color.svg";
import qwen from "../../../assets/providers/qwen-color.svg";
import alibaba from "../../../assets/providers/alibaba-color.svg";
import xai from "../../../assets/providers/xai.svg";
import groq from "../../../assets/providers/groq.svg";
import mistral from "../../../assets/providers/mistral.svg";
import together from "../../../assets/providers/together.svg";
import perplexity from "../../../assets/providers/perplexity.svg";
import nvidia from "../../../assets/providers/nvidia.svg";
import ollama from "../../../assets/providers/ollama.svg";
import cohere from "../../../assets/providers/cohere.svg";
import fireworks from "../../../assets/providers/fireworks.svg";
import huggingface from "../../../assets/providers/huggingface.svg";
import meta from "../../../assets/providers/meta.svg";
import minimax from "../../../assets/providers/minimax.svg";
import moonshot from "../../../assets/providers/moonshot.svg";
import type { HarnessId } from "../model/session";

export const HARNESS_ICONS: Record<HarnessId, string> = {
  claude,
  codex,
  incode,
  cursor,
  grok,
  opencode,
  pi,
  omp,
  fx,
  hermes,
  antigravity,
  copilot,
  // Incord Mini runs inside Watchman's own engine, so it wears Watchman's
  // mark; Incode is a separate CLI agent and keeps its own. The same file the
  // app shows elsewhere (public/watchman.png), under the build's base path.
  local: `${import.meta.env.BASE_URL}watchman.png`,
  // The API services asked directly (Chat only): a plain mark of our own, no service's logo.
  api,
};

/** White marks that must follow `currentColor` so they stay visible in light mode. */
export const MONOCHROME_HARNESSES = new Set<HarnessId>([
  "cursor",
  "grok",
  "opencode",
  "pi",
  "fx",
  "hermes",
  "copilot",
]);

export type ResolvedApiMark =
  | { kind: "harness"; harness: HarnessId }
  | { kind: "color"; src: string; id: string }
  | { kind: "mono"; src: string; id: string }
  | { kind: "monogram"; letters: string; id: string }
  | { kind: "generic" };

/**
 * Resolves any API provider route (or model prefix) to its dedicated logo asset.
 * Covers all current pool/Incode providers (Gemini, OpenAI, Anthropic, OpenRouter,
 * Z.ai, Fal.ai, Runware, Atlas Cloud, DeepSeek, Qwen, Alibaba, xAI, Groq, Mistral,
 * Together, Perplexity, NVIDIA, Ollama, Cohere, Fireworks, Hugging Face, Meta,
 * MiniMax, Moonshot/Kimi, Manthan) plus a distinct monogram fallback for any future
 * custom API provider added later.
 */
export function resolveApiCompanyMark(route: string): ResolvedApiMark {
  const cleaned = route
    .trim()
    .toLowerCase()
    .replace(/^(?:api|incode):/, "")
    .split("::", 1)[0]!
    .replace(/[\s_.-]+/g, "");
  if (!cleaned) return { kind: "generic" };

  if (cleaned.startsWith("anthropic") || cleaned === "claudecode" || cleaned === "claude") {
    return { kind: "harness", harness: "claude" };
  }
  if (cleaned === "codex") return { kind: "harness", harness: "codex" };
  if (cleaned === "antigravity" || cleaned === "agy") return { kind: "harness", harness: "antigravity" };
  if (cleaned === "copilot" || cleaned === "githubcopilot") return { kind: "harness", harness: "copilot" };
  if (cleaned.startsWith("incord") || cleaned.startsWith("manthan")) {
    return { kind: "harness", harness: "local" };
  }
  if (cleaned.startsWith("gemini") || cleaned.startsWith("google")) {
    return { kind: "color", src: gemini, id: "gemini" };
  }
  if (cleaned.startsWith("openai") || cleaned.startsWith("chatgpt")) {
    return { kind: "mono", src: openai, id: "openai" };
  }
  if (cleaned.startsWith("openrouter")) {
    return { kind: "mono", src: apiOpenrouter, id: "openrouter" };
  }
  if (cleaned.startsWith("zai") || cleaned.startsWith("zhipu") || cleaned === "glm") {
    return { kind: "mono", src: apiZai, id: "zai" };
  }
  if (cleaned.startsWith("fal")) {
    return { kind: "mono", src: fal, id: "fal" };
  }
  if (cleaned.startsWith("runware")) {
    return { kind: "color", src: runware, id: "runware" };
  }
  if (cleaned.startsWith("atlas")) {
    return { kind: "color", src: atlascloud, id: "atlascloud" };
  }
  if (cleaned.startsWith("deepseek")) {
    return { kind: "color", src: deepseek, id: "deepseek" };
  }
  if (cleaned.startsWith("qwen")) {
    return { kind: "color", src: qwen, id: "qwen" };
  }
  if (cleaned.startsWith("alibaba") || cleaned.startsWith("dashscope")) {
    return { kind: "color", src: alibaba, id: "alibaba" };
  }
  if (cleaned.startsWith("xai") || cleaned.startsWith("grok")) {
    return { kind: "mono", src: xai, id: "xai" };
  }
  if (cleaned.startsWith("groq")) {
    return { kind: "color", src: groq, id: "groq" };
  }
  if (cleaned.startsWith("mistral")) {
    return { kind: "color", src: mistral, id: "mistral" };
  }
  if (cleaned.startsWith("together")) {
    return { kind: "color", src: together, id: "together" };
  }
  if (cleaned.startsWith("perplexity") || cleaned === "pplx") {
    return { kind: "color", src: perplexity, id: "perplexity" };
  }
  if (cleaned.startsWith("nvidia") || cleaned === "nim") {
    return { kind: "color", src: nvidia, id: "nvidia" };
  }
  if (cleaned.startsWith("ollama")) {
    return { kind: "mono", src: ollama, id: "ollama" };
  }
  if (cleaned.startsWith("cohere")) {
    return { kind: "color", src: cohere, id: "cohere" };
  }
  if (cleaned.startsWith("fireworks")) {
    return { kind: "color", src: fireworks, id: "fireworks" };
  }
  if (cleaned.startsWith("huggingface") || cleaned === "hf") {
    return { kind: "color", src: huggingface, id: "huggingface" };
  }
  if (cleaned.startsWith("meta") || cleaned.startsWith("llama")) {
    return { kind: "color", src: meta, id: "meta" };
  }
  if (cleaned.startsWith("minimax")) {
    return { kind: "color", src: minimax, id: "minimax" };
  }
  if (cleaned.startsWith("moonshot") || cleaned.startsWith("kimi")) {
    return { kind: "mono", src: moonshot, id: "moonshot" };
  }

  const letters = cleaned.slice(0, 2).toUpperCase();
  return { kind: "monogram", letters, id: cleaned };
}

/** The service route an `api` or `incode` model id names (`api:zai::glm-5.3` or `incode:zai::glm-5.3` is `zai`); "" for none. Pure. */
export function apiRouteOf(model: string | undefined): string {
  const value = (model ?? "").replace(/^(?:api|incode):/, "");
  const at = value.indexOf("::");
  return at > 0 ? value.slice(0, at).toLowerCase() : "";
}

/**
 * Crisp inline `<svg fill="currentColor">` vectors for monochrome API provider marks.
 * Rendering directly as inline SVG avoids Safari/macOS WKWebView `mask-image` failures
 * on Vite-inlined `data:image/svg+xml` URLs so OpenAI/ChatGPT, Z.ai, OpenRouter, Fal,
 * xAI, Ollama, and Moonshot always stay sharp in both light and dark themes.
 */
const INLINE_MONO_PROVIDER_PATHS: Record<string, ReactNode> = {
  openai: (
    <path
      fillRule="evenodd"
      d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"
    />
  ),
  zai: (
    <path
      fillRule="evenodd"
      d="M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z"
    />
  ),
  openrouter: (
    <path
      fillRule="evenodd"
      d="M16.804 1.957l7.22 4.105v.087L16.73 10.21l.017-2.117-.821-.03c-1.059-.028-1.611.002-2.268.11-1.064.175-2.038.577-3.147 1.352L8.345 11.03c-.284.195-.495.336-.68.455l-.515.322-.397.234.385.23.53.338c.476.314 1.17.796 2.701 1.866 1.11.775 2.083 1.177 3.147 1.352l.3.045c.694.091 1.375.094 2.825.033l.022-2.159 7.22 4.105v.087L16.589 22l.014-1.862-.635.022c-1.386.042-2.137.002-3.138-.162-1.694-.28-3.26-.926-4.881-2.059l-2.158-1.5a21.997 21.997 0 00-.755-.498l-.467-.28a55.927 55.927 0 00-.76-.43C2.908 14.73.563 14.116 0 14.116V9.888l.14.004c.564-.007 2.91-.622 3.809-1.124l1.016-.58.438-.274c.428-.28 1.072-.726 2.686-1.853 1.621-1.133 3.186-1.78 4.881-2.059 1.152-.19 1.974-.213 3.814-.138l.02-1.907z"
    />
  ),
  fal: (
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M15.2 2.2c.5 0 .93.36 1.02.86.6 3.24 2.9 5.54 6.14 6.14.5.09.86.52.86 1.02v3.56c0 .5-.36.93-.86 1.02-3.24.6-5.54 2.9-6.14 6.14-.09.5-.52.86-1.02.86H8.8c-.5 0-.93-.36-1.02-.86-.6-3.24-2.9-5.54-6.14-6.14A1.03 1.03 0 0 1 .78 13.78v-3.56c0-.5.36-.93.86-1.02 3.24-.6 5.54-2.9 6.14-6.14.09-.5.52-.86 1.02-.86h6.4ZM12 7.2a4.8 4.8 0 1 0 0 9.6 4.8 4.8 0 0 0 0-9.6Z"
    />
  ),
  xai: (
    <path
      fillRule="evenodd"
      d="M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z"
    />
  ),
  ollama: (
    <path d="M8.5 2.5c-1.1 0-2 1-2 2.4v3.4c-1.3.9-2.2 2.4-2.2 4.2v4.3c0 2.6 2.1 4.7 4.7 4.7h6c2.6 0 4.7-2.1 4.7-4.7v-4.3c0-1.8-.9-3.3-2.2-4.2V4.9c0-1.4-.9-2.4-2-2.4s-2 .9-2 2.2v1.9h-3V4.7c0-1.3-.9-2.2-2-2.2Zm.7 9.8a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4Zm5.6 0a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4Zm-4.4 4.2c.6.6 2.6.6 3.2 0 .3-.3.9-.3 1.1.1.3.4.2.9-.2 1.2-1.2 1-3.8 1-5 0-.4-.3-.5-.8-.2-1.2.2-.4.8-.4 1.1-.1Z" />
  ),
  moonshot: (
    <>
      <path d="M19.8 14.9A8.5 8.5 0 0 1 9.1 4.2a.7.7 0 0 0-.9-.9 9.5 9.5 0 1 0 12.5 12.5.7.7 0 0 0-.9-.9Z" />
      <circle cx="17.2" cy="6.8" r="1.8" />
    </>
  ),
};

/** Distinct logo for any API provider route or CLI driven by Incode or the Global API Key Pool. */
export function ApiCompanyIcon({ route, className = "size-3.5" }: { route: string; className?: string }) {
  const resolved = resolveApiCompanyMark(route);
  if (resolved.kind === "harness") {
    return <HarnessIcon harness={resolved.harness} className={className} />;
  }
  if (resolved.kind === "color") {
    return (
      <img
        src={resolved.src}
        alt=""
        draggable={false}
        data-harness-icon="api"
        data-api-provider-icon={resolved.id}
        className={`block object-contain ${className}`}
      />
    );
  }
  if (resolved.kind === "mono") {
    const inlineSvg = INLINE_MONO_PROVIDER_PATHS[resolved.id];
    if (inlineSvg) {
      return (
        <svg
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          data-harness-icon="api"
          data-api-provider-icon={resolved.id}
          className={`block shrink-0 ${className}`}
        >
          {inlineSvg}
        </svg>
      );
    }
    return <MaskIcon mark={resolved.src} harness="api" providerId={resolved.id} className={className} />;
  }
  if (resolved.kind === "monogram") {
    return (
      <span
        aria-hidden
        data-harness-icon="api"
        data-api-provider-icon={resolved.id}
        className={`inline-flex items-center justify-center rounded-sm bg-content/12 font-mono text-[8px] font-bold leading-none text-content/85 ${className}`}
      >
        {resolved.letters}
      </span>
    );
  }
  return (
    <img
      src={api}
      alt=""
      draggable={false}
      data-harness-icon="api"
      className={`block object-contain ${className}`}
    />
  );
}

/** A one-colour mark drawn through a mask, so it follows the text colour in light and dark. */
function MaskIcon({
  mark,
  harness,
  providerId,
  className,
}: {
  mark: string;
  harness: HarnessId;
  providerId?: string;
  className: string;
}) {
  return (
    <span
      aria-hidden
      data-harness-icon={harness}
      data-api-provider-icon={providerId}
      className={`inline-flex items-center justify-center ${className}`}
    >
      <span
        className="block size-[72%] bg-current"
        style={{
          maskImage: `url("${mark}")`,
          maskPosition: "center",
          maskRepeat: "no-repeat",
          maskSize: "contain",
          WebkitMaskImage: `url("${mark}")`,
          WebkitMaskPosition: "center",
          WebkitMaskRepeat: "no-repeat",
          WebkitMaskSize: "contain",
        }}
      />
    </span>
  );
}

function MonoIcon({
  className,
  children,
  harness,
  viewBox = "-4 -4 37 37",
}: {
  className: string;
  children: ReactNode;
  harness: HarnessId;
  viewBox?: string;
}) {
  return (
    <svg
      viewBox={viewBox}
      fill="currentColor"
      aria-hidden
      data-harness-icon={harness}
      className={`block ${className}`}
    >
      {children}
    </svg>
  );
}

export function HarnessIcon({
  harness,
  className = "size-3.5",
  model,
}: {
  harness: HarnessId;
  className?: string;
  /** The model, for an agent whose models come from several services (the API services): each shows its own mark. */
  model?: string;
}) {
  if (harness === "api" || harness === "incode") {
    const route = apiRouteOf(model);
    if (route) return <ApiCompanyIcon route={route} className={className} />;
    return (
      <img
        src={harness === "api" ? api : HARNESS_ICONS.incode}
        alt=""
        draggable={false}
        data-harness-icon={harness}
        className={`block object-contain ${className}`}
      />
    );
  }
  if (harness === "cursor") {
    return (
      <MonoIcon className={className} harness={harness}>
        <path
          fillRule="evenodd"
          d="M26.5001 6.86227L15.0931 0.161574C14.913 0.055725 14.7086 0 14.5006 0C14.2926 0 14.0882 0.055725 13.908 0.161574L2.49755 6.86227C2.34639 6.95136 2.22087 7.07929 2.13356 7.23325C2.04624 7.38722 2.00018 7.56182 2 7.73958V21.257C2 21.6195 2.19 21.9542 2.49874 22.1355L13.9069 28.8386C14.0871 28.9443 14.2914 29 14.4994 29C14.7074 29 14.9118 28.9443 15.092 28.8386L26.5013 22.1355C26.6528 22.0465 26.7787 21.9184 26.8662 21.7642C26.9538 21.61 26.9999 21.4351 27 21.257V7.74079C26.9997 7.56291 26.9535 7.38823 26.8659 7.23426C26.7784 7.08028 26.6526 6.95242 26.5013 6.86348L26.5001 6.86227ZM25.784 8.28337L14.7702 27.6954C14.6953 27.826 14.4994 27.7728 14.4994 27.6217V14.9104C14.4992 14.7854 14.4667 14.6627 14.4053 14.5545C14.3438 14.4464 14.2554 14.3565 14.1491 14.2941L3.33116 7.93776C3.2041 7.86284 3.25635 7.66224 3.40479 7.66224H25.4325C25.746 7.66224 25.9408 8.00785 25.784 8.28337Z"
        />
      </MonoIcon>
    );
  }
  if (harness === "fx") {
    return (
      <MonoIcon className={className} harness={harness}>
        <path d="M13.3315 0C14.3158 0 15.4694 0.264398 16.1485 0.571621L16.5318 0.746645L15.5996 3.46883L15.1531 3.30498C14.6358 3.11319 14.0851 2.94189 13.4432 2.94189C12.7901 2.94189 12.3826 3.0834 12.0644 3.41111C11.7202 3.76674 11.4225 4.40167 11.162 5.54119L10.9592 6.48892H14.0348L17.5254 6.50754H17.5738L17.6017 6.54851L20.9527 11.4752L24.2814 6.50754H28.7711L23.3399 14.2887L29 22.2969H24.7633L24.7354 22.2597L13.9362 7.53721L13.6032 9.19807H10.388L7.34024 23.686C7.01277 25.2686 6.50295 26.5962 5.68241 27.5328C4.84326 28.4898 3.71384 29 2.25138 29C1.47735 29 0.83915 28.8808 0.310727 28.6946L0 28.5848V25.5423L0.1228 25.5833L0.612151 25.7472C1.10522 25.911 1.52015 26.0302 2.0281 26.0302C2.28673 26.0302 2.50443 25.9799 2.69607 25.8775C2.88772 25.7751 3.0589 25.6205 3.21519 25.4046C3.54639 24.9484 3.8106 24.2297 4.03015 23.213L6.98114 9.19807H4.3967L4.74836 7.34356L4.80046 7.32681L7.55049 6.41817L7.79796 5.33265C8.23893 3.39063 8.84364 2.03698 9.7628 1.17676C10.6987 0.299775 11.8877 0 13.3315 0ZM20.0484 18.4483L17.4584 22.39H12.7082L17.6315 15.2718L20.0484 18.4483Z" />
      </MonoIcon>
    );
  }
  // White marks drawn through a mask, so they follow the text colour in light and dark.
  if (harness === "hermes" || harness === "copilot") {
    return <MaskIcon mark={harness === "hermes" ? hermes : copilot} harness={harness} className={className} />;
  }
  if (harness === "grok") {
    return (
      <MonoIcon className={className} harness={harness} viewBox="0 0 35 33">
        <path d="M13.2371 21.0407L24.3186 12.8506C24.8619 12.4491 25.6384 12.6057 25.8973 13.2294C27.2597 16.5185 26.651 20.4712 23.9403 23.1851C21.2297 25.8989 17.4581 26.4941 14.0108 25.1386L10.2449 26.8843C15.6463 30.5806 22.2053 29.6665 26.304 25.5601C29.5551 22.3051 30.562 17.8683 29.6205 13.8673L29.629 13.8758C28.2637 7.99809 29.9647 5.64871 33.449 0.844576C33.5314 0.730667 33.6139 0.616757 33.6964 0.5L29.1113 5.09055V5.07631L13.2343 21.0436" />
        <path d="M10.9503 23.0313C7.07343 19.3235 7.74185 13.5853 11.0498 10.2763C13.4959 7.82722 17.5036 6.82767 21.0021 8.2971L24.7595 6.55998C24.0826 6.07017 23.215 5.54334 22.2195 5.17313C17.7198 3.31926 12.3326 4.24192 8.67479 7.90126C5.15635 11.4239 4.0499 16.8403 5.94992 21.4622C7.36924 24.9165 5.04257 27.3598 2.69884 29.826C1.86829 30.7002 1.0349 31.5745 0.36364 32.5L10.9474 23.0341" />
      </MonoIcon>
    );
  }
  if (harness === "opencode") {
    return (
      <MonoIcon className={className} harness={harness}>
        <path
          fillRule="evenodd"
          d="M20.4 5.8H8.8V23.2H20.4V5.8ZM26.2 29H3V0H26.2V29Z"
        />
      </MonoIcon>
    );
  }
  if (harness === "pi") {
    return (
      <MonoIcon className={className} harness={harness}>
        <path
          fillRule="evenodd"
          d="M1 1H22V14.4997H14.9998V21.2499H8.0002V28H1V1ZM8.0002 7.75014V14.4997H14.9998V7.75014H8.0002Z"
        />
        <path d="M22 15H28V28H22V15Z" />
      </MonoIcon>
    );
  }
  return (
    <img
      src={HARNESS_ICONS[harness]}
      alt=""
      draggable={false}
      data-harness-icon={harness}
      className={`block object-contain ${className}`}
    />
  );
}
