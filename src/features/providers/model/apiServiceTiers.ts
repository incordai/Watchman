// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { watchman } from "../../../../src-tauri/memory-engine.json";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import { apiSourcesSnapshot } from "../../settings/model/apiSources";
import { modelsFor, type AgentModel } from "../../sessions/model/models";
import type { HarnessId } from "../../sessions/model/session";
import { activeCli, activeModel } from "./activeCli";
import { isFallbackTargetReady } from "./cliFallback";
import { INCODE_DRIVES, incodeFollows } from "./incodeFollow";

/*
 * EVERY COMPANY'S DEFAULT MODEL AT FOUR LEVELS (the owner's table, 2026-11-27: "for any API selected, the company, set them
 * automatically; the proxy is the coder model, research the reader model"). The table is the settings file's
 * (`memory-engine.json` `watchman.model_tiers`, no model named in code): `auditor` (the auditor and Insi, the orchestrator's
 * planner), `coder` (the orchestrator's builder, the proxy), `reader` (the orchestrator's reader, research, side
 * questions), `background` (titles, the prompt reader, the memory jobs). A service runs one company, or names it in each
 * model id (a router, `by-model`). Incode runs on the service the owner last picked an Incode model on, else on the CLI it
 * follows (`incodeFollow.ts`). Read by the orchestrator's roles, the side questions' and research's defaults.
 */

export type ModelLevel = "auditor" | "coder" | "reader" | "background";

type LevelRow = Partial<Record<ModelLevel, string>>;
type TiersConfig = {
  efforts: Partial<Record<ModelLevel, string>>;
  services: Record<string, string>;
  vendors: Record<string, string>;
  clis: Record<string, string>;
  companies: Record<string, LevelRow>;
};
const CONFIG = watchman.model_tiers as unknown as TiersConfig;

/** Between Incode's agent and the model in its model values (`anthropic::claude-big`). */
const SEPARATOR = "::";

/** The service route a model value names (`anthropic::x` is `anthropic`); "" for none. Pure. */
export function routeOf(value: string): string {
  const at = value.indexOf(SEPARATOR);
  return at > 0 ? value.slice(0, at).trim().toLowerCase() : "";
}

/** The model id a value names after its route (`openrouter::vendor/model` is `vendor/model`). Pure. */
const idOf = (value: string) => {
  const at = value.indexOf(SEPARATOR);
  return at >= 0 ? value.slice(at + SEPARATOR.length) : value;
};

/** The company word a router's model id starts with, before its first `/` or `:`, lower case; "" for none. Pure. */
const vendorOf = (id: string) => (/[/:]/.test(id) ? (id.split(/[/:]/)[0] ?? "").toLowerCase() : "");

/** What the settings file says route `route` runs: a company, `by-model` (a router), or null; by the longest key it starts with. */
function serviceOf(route: string, config: TiersConfig = CONFIG): string | null {
  const key = Object.keys(config.services)
    .filter((name) => route.startsWith(name.toLowerCase()))
    .sort((a, b) => b.length - a.length)[0];
  return key ? (config.services[key] ?? null) : null;
}

/**
 * The company API route `route` runs: the settings file's by the longest key the route starts with (`zai` covers
 * `zai-api`); for a router (`by-model`), the company `model`'s id names before its `/`, by the file's `vendors`. Null
 * when neither says. Pure.
 */
export function companyOf(route: string, model = "", config: TiersConfig = CONFIG): string | null {
  const company = serviceOf(route, config);
  if (company && company !== "by-model") return company;
  // On a router (`by-model`) or a custom API endpoint not listed in `services`, inspect `vendor/...` or `vendor:...`.
  const vendor = vendorOf(idOf(model));
  return vendor ? (config.vendors[vendor] ?? null) : null;
}

/** An id's words and numbers, lower case: `vendor/claude-sonnet-5.5` is `claude sonnet 5 5`. */
const tokens = (id: string) => (id.split("/").pop() ?? "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const isNumber = (token: string) => /^\d+$/.test(token);

/**
 * The model of `models` that `spec` names: for `newest:<words>`, the newest whose id holds every word, the plainest first
 * (fewest other words: `newest:glm` is GLM-5.3, not GLM-5.3 Prime), then the highest version, then the shortest id; for a
 * plain spec, the model with that id. Null when none does. Pure.
 */
export function modelForSpec(spec: string, models: readonly AgentModel[]): AgentModel | null {
  for (const part of spec.split("|")) {
    const found = singleModelForSpec(part, models);
    if (found) return found;
  }
  return null;
}

function singleModelForSpec(spec: string, models: readonly AgentModel[]): AgentModel | null {
  const trimmed = spec.trim();
  if (!trimmed) return null;
  const own = (model: AgentModel) => idOf(model.nativeId ?? model.id);
  if (!trimmed.toLowerCase().startsWith("newest:")) return models.find((model) => own(model) === trimmed) ?? null;
  const words = tokens(trimmed.slice("newest:".length).replace(/\s+/g, "-"));
  if (!words.length) return null;
  const scored = models
    .map((model) => {
      const have = tokens(own(model));
      if (!words.every((word) => have.includes(word))) return null;
      const extra = have.filter((token) => !isNumber(token) && !words.includes(token)).length;
      return { model, extra, version: have.filter(isNumber).map(Number), length: own(model).length };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  const newer = (a: number[], b: number[]) => {
    for (let at = 0; at < Math.max(a.length, b.length); at++) {
      const diff = (a[at] ?? 0) - (b[at] ?? 0);
      if (diff) return diff;
    }
    return 0;
  };
  scored.sort((a, b) => a.extra - b.extra || newer(b.version, a.version) || a.length - b.length);
  return scored[0]?.model ?? null;
}

/**
 * Where Incode runs now: the API service of the owner's last Incode pick (`route`, with that pick as `picked`), else the
 * CLI Incode follows (`cli`, with Incode's id for it as `route`), else the first API service with a key (`keyed`: an owner
 * with no CLI and only a Z.ai key runs on Z.ai; the owner, 2026-11-27). Null when it can run on none.
 */
export function incodeRunsOn(
  active: HarnessId | null = activeCli(),
  picked: string | null = activeModel(),
  available: (cli: HarnessId) => boolean = isHarnessAvailable,
  keyed: () => string = firstKeyedModel,
): { route: string; cli: HarnessId | null; picked: string } | null {
  const route = active === "incode" && picked ? routeOf(picked) : "";
  const driven = (Object.entries(INCODE_DRIVES) as [HarnessId, string][]).find(([, agent]) => agent === route)?.[0] ?? null;
  if (route && !driven) return { route, cli: null, picked: picked ?? "" };
  const first = keyed();
  const cliReady = (candidate: HarnessId) => available(candidate) && (!first || isFallbackTargetReady(candidate));
  const cli = (driven && cliReady(driven) ? driven : null) ?? incodeFollows(active, cliReady);
  if (cli) return { route: INCODE_DRIVES[cli]!, cli, picked: "" };
  return routeOf(first) ? { route: routeOf(first), cli: null, picked: first } : null;
}

/** The first model of the first API service with a key, as the engine lists them (`apiSources.ts`); "" for none. */
const firstKeyedModel = (): string => apiSourcesSnapshot().find((source) => source.models.length)?.models[0]?.value ?? "";

/**
 * The Incode model value of `level` on API service `route` (`anthropic::claude-sonnet-5-5`): the company's spec for the
 * level, resolved against Incode's own list of that route (and, on a router, of that company); "" when the table names
 * none or the list holds none. `picked`: the model the owner picked there, which names a router's company.
 */
export function apiLevelModel(route: string, level: ModelLevel, picked = "", models: readonly AgentModel[] = modelsFor("incode")): string {
  // NEVER ANOTHER COMPANY (the owner, 2026-11-27: Z.ai picked, the planner said Opus): a level the service's list does not
  // hold falls to the next level down on the SAME service, then to the model picked there; another company only by the
  // fallback, when this one fails.
  const order: ModelLevel[] = ["auditor", "coder", "reader", "background"];
  for (const next of order.slice(order.indexOf(level))) {
    const found = levelModelOn(route, next, picked, models);
    if (found) return found;
  }
  for (const next of order.slice(0, order.indexOf(level)).reverse()) {
    const found = levelModelOn(route, next, picked, models);
    if (found) return found;
  }
  return routeOf(picked) === route ? picked : "";
}

/** [`apiLevelModel`] for one level, with no stepping: the table's spec for it resolved on the route's list; "" for none. */
function levelModelOn(route: string, level: ModelLevel, picked: string, models: readonly AgentModel[]): string {
  const company = companyOf(route, picked);
  const spec = company ? CONFIG.companies[company]?.[level] : undefined;
  if (!spec) return "";
  // On a router, only the picked company's models (`vendor/...` or `vendor:...`).
  const vendor = serviceOf(route) === "by-model" ? vendorOf(idOf(picked)) : "";
  let own = models.filter((model) => {
    const value = model.nativeId ?? model.id;
    return routeOf(value) === route && (!vendor || vendorOf(idOf(value)) === vendor);
  });
  if (!own.length && models === modelsFor("incode")) {
    own = apiSourcesSnapshot()
      .flatMap((source) => source.models)
      .filter((entry) => routeOf(entry.value) === route && (!vendor || vendorOf(idOf(entry.value)) === vendor))
      .map((entry) => ({ id: `incode:${entry.value}`, harness: "incode" as const, name: entry.label, nativeId: entry.value }));
  }
  const found = modelForSpec(spec, own);
  return found ? (found.nativeId ?? found.id) : "";
}

/** The company spec a CLI's `level` is, from the table (`clis`), or "" when none. */
export function cliLevelSpec(cli: HarnessId, level: ModelLevel): string {
  const company = CONFIG.clis[cli];
  return (company ? CONFIG.companies[company]?.[level] : undefined) ?? "";
}

/**
 * The effort a `level` runs at among a model's `offered` levels (lowest first, as the model lists them): the table's
 * `max` the highest, `min` the lowest, a named one when offered, else the closest below it; "" when none is offered.
 */
export function levelEffort(level: ModelLevel, offered: readonly string[]): string {
  if (!offered.length) return "";
  const wanted = CONFIG.efforts[level] ?? "";
  if (wanted === "max") return offered[offered.length - 1]!;
  if (wanted === "min") return offered[0]!;
  return offered.includes(wanted) ? wanted : offered[0]!;
}
