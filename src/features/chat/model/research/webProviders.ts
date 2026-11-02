import { invoke } from "@tauri-apps/api/core";

/*
 * The web search providers Settings › Research › Web search offers beside
 * the built-in one (this machine's web reader): each a paid API used with the
 * user's own key. The key is saved in the OS credential store by
 * src-tauri/src/provider_keys.rs (the same commands Settings › Providers uses,
 * under `search-<id>`) and read only by src-tauri/src/web_search_api.rs, which
 * makes the request; this side learns only whether a key is set.
 * sources/webApi.ts is the web adapter that calls it.
 */

export const WEB_PROVIDER_IDS = ["perplexity", "exa", "google", "brave", "tavily", "serpapi", "jina"] as const;
export type WebProviderId = (typeof WEB_PROVIDER_IDS)[number];
export type WebSearchChoice = "builtin" | WebProviderId;

export type WebProvider = {
  id: WebProviderId;
  name: string;
  /** The values it needs, as provider_keys.rs names them: the key, and Google's engine id. */
  fields: { name: string; label: string }[];
  /** The provider's API docs, where its keys are explained. */
  keysAt: string;
  /** What to know before choosing it. */
  note?: string;
};

export const WEB_PROVIDERS: Record<WebProviderId, WebProvider> = {
  perplexity: {
    id: "perplexity",
    name: "Perplexity",
    fields: [{ name: "PERPLEXITY_API_KEY", label: "API key" }],
    keysAt: "https://docs.perplexity.ai",
  },
  exa: {
    id: "exa",
    name: "Exa",
    fields: [{ name: "EXA_API_KEY", label: "API key" }],
    keysAt: "https://docs.exa.ai",
  },
  google: {
    id: "google",
    name: "Google Programmable Search",
    fields: [
      { name: "GOOGLE_SEARCH_API_KEY", label: "API key" },
      { name: "GOOGLE_SEARCH_ENGINE_ID", label: "Search engine ID" },
    ],
    keysAt: "https://developers.google.com/custom-search/v1/overview",
    note: "Google closed this API to new customers; existing ones can use it until January 1, 2027.",
  },
  brave: {
    id: "brave",
    name: "Brave Search",
    fields: [{ name: "BRAVE_SEARCH_API_KEY", label: "API key" }],
    keysAt: "https://api-dashboard.search.brave.com",
  },
  tavily: {
    id: "tavily",
    name: "Tavily",
    fields: [{ name: "TAVILY_API_KEY", label: "API key" }],
    keysAt: "https://docs.tavily.com",
  },
  serpapi: {
    id: "serpapi",
    name: "SerpApi",
    fields: [{ name: "SERPAPI_API_KEY", label: "API key" }],
    keysAt: "https://serpapi.com/manage-api-key",
  },
  jina: {
    id: "jina",
    name: "Jina",
    fields: [{ name: "JINA_API_KEY", label: "API key" }],
    keysAt: "https://jina.ai/reader",
    note: "Jina cannot search by date: its results are dated where the page says, and filtered to the window after.",
  },
};

export function isWebSearchChoice(value: unknown): value is WebSearchChoice {
  return value === "builtin" || WEB_PROVIDER_IDS.includes(value as WebProviderId);
}

const storeId = (id: WebProviderId) => `search-${id}`;

/** Which of the provider's values are saved. Never the values. */
export const webProviderKeysStatus = (id: WebProviderId) =>
  invoke<{ name: string; set: boolean }[]>("provider_keys_status", { provider: storeId(id) });

export const saveWebProviderKey = (id: WebProviderId, name: string, value: string) =>
  invoke<void>("provider_key_set", { provider: storeId(id), name, value });

export const removeWebProviderKey = (id: WebProviderId, name: string) =>
  invoke<void>("provider_key_delete", { provider: storeId(id), name });
