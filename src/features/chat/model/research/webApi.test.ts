import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_RESEARCH_SETTINGS } from "./researchSettings";
import { webApiAdapter, webApiHits, type WebApiCall } from "./sources/webApi";
import { runCommunityStage } from "./stage";
import type { SourceContext } from "./types";
import { coverageNote, Pacer, PROVIDER_LIMITS, quotaRefusal, recordUse, usageOf, USAGE_KEY, type ProviderLimits } from "./webLimits";
import { WEB_PROVIDER_IDS, type WebProviderId } from "./webProviders";

/*
 * The paid web search providers (sources/webApi.ts) and their limits
 * (webLimits.ts). The fixtures (__fixtures__/webApi) are written from each
 * provider's API reference, read 2026-11-02: the example responses Perplexity,
 * Exa and Tavily publish, and the documented fields for Google Programmable
 * Search, Brave, SerpApi and Jina. They are not recorded live (no key was at
 * hand); values are illustrative, dated around the run so the window filter
 * shows. No network: Rust's call is replaced by the fixture.
 */

const NOW = Date.parse("2026-11-02T18:00:00Z");
const DAY = 86_400_000;
const fixture = (id: WebProviderId) => readFileSync(join(__dirname, "__fixtures__", "webApi", `${id}.json`), "utf8");

function memoryStore(): Pick<Storage, "getItem" | "setItem"> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

const ctx = (over: Partial<SourceContext> = {}): SourceContext => ({
  fetchRaw: async () => "",
  now: NOW,
  sinceDays: 30,
  depth: "default",
  limit: 10,
  ...over,
});

/** A fixture answer, recording what Rust was asked for. */
function fixtureCall(asked: { provider: WebProviderId; sinceDays: number }[] = []): WebApiCall {
  return async (provider, _query, sinceDays) => {
    asked.push({ provider, sinceDays });
    return fixture(provider);
  };
}

const noWait = () => new Pacer(1_000, 1_000);

describe("each provider's answer, read into web items", () => {
  const expected: Record<WebProviderId, [string, string | null][]> = {
    perplexity: [["https://v2.tauri.app/blog/tauri-2-9/", "2026-10-28"]],
    exa: [["https://example.com/tauri-three-platforms", "2026-10-20"]],
    google: [
      ["https://v2.tauri.app/release/", "2026-10-30"],
      ["https://example.org/building-with-tauri", null],
    ],
    brave: [
      ["https://example.net/tauri-updater", "2026-10-29"],
      ["https://example.net/tauri-plugins", null],
    ],
    tavily: [
      ["https://example.io/moved-to-tauri", "2026-10-26"],
      ["https://example.io/tauri-faq", null],
    ],
    serpapi: [["https://example.dev/tauri-2-9", "2026-10-30"]],
    jina: [
      ["https://example.app/tauri", null],
      ["https://example.app/tauri/changelog", "2026-10-31"],
    ],
  };

  for (const id of WEB_PROVIDER_IDS) {
    it(`${id}: keeps dated hits inside the window and undated ones, drops the rest`, async () => {
      const adapter = webApiAdapter(id, { call: fixtureCall(), allowPaid: true, store: memoryStore(), pacer: noWait() });
      const items = await adapter.search("tauri", ctx());
      expect(items.map((i) => [i.url, i.date?.slice(0, 10) ?? null])).toEqual(expected[id]);
      for (const item of items) {
        expect(item.source).toBe("web");
        expect(item.title).not.toMatch(/[<>]/);
        expect(item.text).not.toMatch(/<strong>/);
      }
    });
  }

  it("calls a body that is not the provider's answer what it is", () => {
    expect(() => webApiHits("exa", "<html>blocked</html>")).toThrow("Exa did not answer with data");
    expect(webApiHits("serpapi", JSON.stringify({ error: "Google hasn't returned any results for this query." }))).toEqual([]);
  });
});

describe("limits: the window", () => {
  const short: ProviderLimits = { ...PROVIDER_LIMITS.tavily, maxDays: 7 };

  it("asks a provider for no more days than it can search, and says so in the findings' notes", async () => {
    const asked: { provider: WebProviderId; sinceDays: number }[] = [];
    const adapter = webApiAdapter("tavily", { call: fixtureCall(asked), limits: short, store: memoryStore(), pacer: noWait() });
    await adapter.search("tauri", ctx({ sinceDays: 30 }));
    expect(asked).toEqual([{ provider: "tavily", sinceDays: 7 }]);
    expect(adapter.coverage!(30)).toBe("Tavily searches back 7 days at most, so the web covered 7 of the 30 days");
    expect(adapter.coverage!(7)).toBeNull();
  });

  it("asks for the whole window when the provider can reach it, and names one that can't search by date", async () => {
    const asked: { provider: WebProviderId; sinceDays: number }[] = [];
    await webApiAdapter("brave", { call: fixtureCall(asked), store: memoryStore(), pacer: noWait() }).search("t", ctx({ sinceDays: 90 }));
    expect(asked[0]!.sinceDays).toBe(90);
    expect(coverageNote("Jina", PROVIDER_LIMITS.jina, 30)).toMatch(/cannot search by date/);
  });
});

describe("limits: the free quota", () => {
  it("stops before the free quota runs out, and goes on only with paid use allowed", async () => {
    const store = memoryStore();
    const limits: ProviderLimits = { ...PROVIDER_LIMITS.google, free: { searches: 2, per: "day" } };
    const asked: { provider: WebProviderId; sinceDays: number }[] = [];
    const adapter = webApiAdapter("google", { call: fixtureCall(asked), limits, store, pacer: noWait() });
    await adapter.search("a", ctx());
    await adapter.search("b", ctx());
    await expect(adapter.search("c", ctx())).rejects.toThrow(
      "Google Programmable Search: the 2 free searches today are used (2); allow paid use in Settings › Research to go on",
    );
    expect(asked).toHaveLength(2);
    // The next day the count starts again.
    await adapter.search("d", ctx({ now: NOW + DAY }));
    expect(asked).toHaveLength(3);
    // Paid use allowed: past the quota.
    const paid = webApiAdapter("google", { call: fixtureCall(asked), limits, store, pacer: noWait(), allowPaid: true });
    await paid.search("e", ctx({ now: NOW + DAY }));
    await paid.search("f", ctx({ now: NOW + DAY }));
    expect(asked).toHaveLength(5);
  });

  it("never sends a search to a provider with no free searches until paid use is allowed", async () => {
    const asked: { provider: WebProviderId; sinceDays: number }[] = [];
    const adapter = webApiAdapter("perplexity", { call: fixtureCall(asked), store: memoryStore(), pacer: noWait() });
    await expect(adapter.search("a", ctx())).rejects.toThrow("Perplexity has no free searches");
    expect(asked).toEqual([]);
  });

  it("counts only searches that answered", async () => {
    const store = memoryStore();
    const failing: WebApiCall = async () => {
      throw new Error("Exa refused the API key. Check it in Settings › Research.");
    };
    await expect(webApiAdapter("exa", { call: failing, store, pacer: noWait() }).search("a", ctx())).rejects.toThrow("refused");
    expect(usageOf("exa", NOW, store).monthCount).toBe(0);
    await webApiAdapter("exa", { call: fixtureCall(), store, pacer: noWait() }).search("a", ctx());
    expect(usageOf("exa", NOW, store)).toMatchObject({ dayCount: 1, monthCount: 1, total: 1 });
    expect(JSON.parse(store.data.get(USAGE_KEY)!).exa.total).toBe(1);
  });

  it("words a quota for a plan that doesn't bill past it", () => {
    const usage = usageOf("serpapi", NOW, memoryStore());
    expect(quotaRefusal("SerpApi", PROVIDER_LIMITS.serpapi, { ...usage, monthCount: 250 }, false)).toMatch(
      /250 free searches this month are used \(250\); on a paid plan, allow paid use/,
    );
    expect(quotaRefusal("SerpApi", PROVIDER_LIMITS.serpapi, { ...usage, monthCount: 249 }, false)).toBeNull();
    const store = memoryStore();
    recordUse("jina", NOW, store);
    expect(usageOf("jina", NOW + 400 * DAY, store).total).toBe(1);
  });
});

describe("limits: pacing", () => {
  it("keeps calls under the rate limit: the one over it waits for the window to pass", async () => {
    let clock = 0;
    const waits: number[] = [];
    const pacer = new Pacer(2, 60_000, () => clock, async (ms) => {
      waits.push(ms);
      clock += ms;
    });
    await pacer.take();
    clock += 1_000;
    await pacer.take();
    expect(waits).toEqual([]);
    await pacer.take();
    // The first call left the 60 s window at 60,000 ms; the clock was at 1,000.
    expect(waits).toEqual([59_000]);
    expect(clock).toBe(60_000);
  });

  it("paces each provider by its own published rate", () => {
    expect(PROVIDER_LIMITS.serpapi.rate).toMatchObject({ requests: 50, perSeconds: 3_600, fromDocs: true });
    expect(PROVIDER_LIMITS.google.rate.fromDocs).toBe(false);
    for (const id of WEB_PROVIDER_IDS) expect(PROVIDER_LIMITS[id].words.length).toBeGreaterThan(20);
  });
});

describe("in the research stage", () => {
  it("takes the web source's place, runs without the web reader, and names a refusal", async () => {
    const notices: string[] = [];
    const refused: WebApiCall = async () => {
      throw new Error("Brave Search refused the API key. Check it in Settings › Research.");
    };
    const settings = {
      ...DEFAULT_RESEARCH_SETTINGS,
      webSearch: "brave" as const,
      sources: { ...DEFAULT_RESEARCH_SETTINGS.sources, youtube: false, polymarket: false, github: false },
    };
    const { result, findings } = await runCommunityStage({
      stage: { settings, webApi: refused, usageStore: memoryStore(), now: NOW },
      question: "Tauri",
      plannedTopic: "Tauri",
      onNotice: (m) => notices.push(m),
    });
    expect(notices).toEqual(["Brave Search refused the API key. Check it in Settings › Research."]);
    expect(result!.outcomes).toContainEqual({ source: "reddit", status: "skipped", reason: "needs this machine's web reader, which is not installed" });
    expect(findings.at(-1)!.text).toContain("Web (Brave Search refused the API key.");
  });

  it("feeds the provider's items through the same ranking as any web result", async () => {
    const settings = {
      ...DEFAULT_RESEARCH_SETTINGS,
      webSearch: "tavily" as const,
      sources: { web: true, reddit: false, hackernews: false, youtube: false, polymarket: false, github: false },
    };
    const { result } = await runCommunityStage({
      stage: { settings, webApi: fixtureCall(), usageStore: memoryStore(), now: NOW },
      question: "Tauri",
      plannedTopic: "Tauri",
    });
    expect(result!.outcomes).toEqual([{ source: "web", status: "ok", items: 2 }]);
    expect(result!.stories[0]!.lead.item.url).toBe("https://example.io/moved-to-tauri");
  });
});
