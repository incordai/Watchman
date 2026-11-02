import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Connector } from "../../../spaces/model/connectors";
import { CONNECTOR_SOURCES, DEFAULT_RESEARCH_SETTINGS } from "./researchSettings";
import { NO_SOCIAL, parseSocial, socialAdapter, type SocialCall } from "./sources/social";
import { connectorAdapters, runCommunityStage } from "./stage";
import type { RawFetcher, SourceContext } from "./types";

/*
 * Reddit, X and GitHub through a connector (sources/social.ts), against a
 * stand-in for src-tauri/src/social_calls.rs: Inbrowse's social tools are not
 * released yet, so the answer below is shaped by the contract Inbrowse
 * published for social_search ({ auth, items, warnings }). No network.
 */

const NOW = Date.parse("2026-11-02T18:00:00Z");
const fixture = (name: string) => readFileSync(join(__dirname, "__fixtures__", name), "utf8");

const ANSWER = JSON.stringify({
  auth: "api",
  items: [
    {
      url: "https://www.reddit.com/r/tauri/comments/1abcde/tauri_29/",
      title: "Tauri 2.9 is out",
      text: "The updater got faster.",
      date: "2026-10-30T10:00:00Z",
      where: "r/tauri",
      engagement: { score: 120, comments: 40 },
    },
    { url: "https://www.reddit.com/r/tauri/comments/old/x/", title: "Old", date: "2025-01-01T00:00:00Z" },
    { url: "javascript:alert(1)", title: "Not the web", date: "2026-10-30T10:00:00Z" },
  ],
  warnings: [],
});

const ctx = (over: Partial<SourceContext> = {}): SourceContext => ({
  fetchRaw: async () => fixture("reddit-search.html"),
  now: NOW,
  sinceDays: 30,
  depth: "default",
  limit: 10,
  ...over,
});

const connector = (over: Partial<Connector> = {}): Connector => ({
  id: "c1",
  kind: "reddit",
  label: "Reddit (me)",
  auth: "api",
  status: "ok",
  error: "",
  profile: "",
  ...over,
});

function recordingCall(answer: string | Error): SocialCall & { asked: unknown[][] } {
  const asked: unknown[][] = [];
  const call = (async (...args: unknown[]) => {
    asked.push(args);
    if (answer instanceof Error) throw answer;
    return answer;
  }) as SocialCall & { asked: unknown[][] };
  call.asked = asked;
  return call;
}

describe("research through a connector", () => {
  it("searches through the chosen connector by its id alone, and reads Inbrowse's items", async () => {
    const call = recordingCall(ANSWER);
    const adapter = socialAdapter("reddit", { id: "c1", label: "Reddit (me)", auth: "api" }, null, { call });
    const items = await adapter.search("tauri", ctx());
    expect(call.asked).toEqual([["c1", "reddit", "tauri", 30, 10]]);
    expect(items.map((i) => i.url)).toEqual(["https://www.reddit.com/r/tauri/comments/1abcde/tauri_29/"]);
    expect(items[0]).toMatchObject({ source: "reddit", where: "r/tauri", stats: "120 upvotes, 40 comments", thread: true });
  });

  it("keeps the public route while Inbrowse has no social tools, without a notice", async () => {
    const notices: string[] = [];
    const call = recordingCall(new Error(`${NO_SOCIAL}: this Inbrowse has no social_search tool yet.`));
    const publicReddit = (await import("./sources/reddit")).redditAdapter;
    const adapter = socialAdapter("reddit", { id: "c1", label: "Reddit (me)", auth: "login-window" }, publicReddit, {
      call,
      onNotice: (m) => notices.push(m),
    });
    const items = await adapter.search("tauri", ctx());
    expect(items.length).toBeGreaterThan(0);
    expect(items[0]!.url).toMatch(/^https:\/\/www\.reddit\.com\/r\//);
    expect(notices).toEqual([]);
  });

  it("names the connector when the site refuses, and still answers from the public route", async () => {
    const notices: string[] = [];
    const refusal = "Reddit (me): the site wants you to log in again. Log in in Settings › Connectors.";
    const publicReddit = (await import("./sources/reddit")).redditAdapter;
    const adapter = socialAdapter("reddit", { id: "c1", label: "Reddit (me)", auth: "login-window" }, publicReddit, {
      call: recordingCall(new Error(refusal)),
      onNotice: (m) => notices.push(m),
    });
    expect((await adapter.search("tauri", ctx())).length).toBeGreaterThan(0);
    expect(notices).toEqual([refusal]);
  });

  it("asks X's API for 7 days at most and says so; X without a connector is skipped and named", async () => {
    const call = recordingCall(JSON.stringify({ auth: "api", items: [], warnings: [] }));
    const x = socialAdapter("x", { id: "c2", label: "X API", auth: "api" }, null, { call });
    await x.search("tauri", ctx({ sinceDays: 30 }));
    expect(call.asked[0]![3]).toBe(7);
    expect(x.coverage!(30)).toBe("X API searches back 7 days at most, so it covered 7 of the 30 days");
    const xAccount = socialAdapter("x", { id: "c3", label: "X (me)", auth: "login-window" }, null, { call });
    expect(xAccount.coverage!(30)).toBeNull();
    const refused = socialAdapter("x", { id: "c2", label: "X API", auth: "api" }, null, {
      call: recordingCall(new Error("X API: the API quota is used up for now.")),
    });
    await expect(refused.search("tauri", ctx())).rejects.toThrow("X API: the API quota is used up for now.");
  });

  it("drops items outside the window and addresses that aren't the web", () => {
    expect(parseSocial("reddit", ANSWER, "tauri", NOW, 30)).toHaveLength(1);
    expect(parseSocial("reddit", ANSWER, "tauri", NOW + 40 * 86_400_000, 30)).toHaveLength(0);
    expect(() => parseSocial("x", "<html>", "q", NOW, 30)).toThrow("Inbrowse did not answer with data");
  });
});

describe("which connectors research uses", () => {
  it("offers only Reddit, X and GitHub: LinkedIn, Facebook, Instagram and TikTok stay out", () => {
    expect([...CONNECTOR_SOURCES]).toEqual(["reddit", "x", "github"]);
  });

  it("uses the chosen connector, and none chosen leaves every site public", async () => {
    const list = async () => [connector(), connector({ id: "c9", kind: "linkedin", label: "LinkedIn" })];
    const none = await connectorAdapters({ settings: DEFAULT_RESEARCH_SETTINGS, connectorList: list });
    expect(none).toEqual({});
    const chosen = await connectorAdapters({
      settings: { ...DEFAULT_RESEARCH_SETTINGS, connectors: { reddit: "c1" } },
      connectorList: list,
    });
    expect(Object.keys(chosen)).toEqual(["reddit"]);
    // A chosen connector that was removed leaves its site public.
    const gone = await connectorAdapters({
      settings: { ...DEFAULT_RESEARCH_SETTINGS, connectors: { reddit: "c-removed" } },
      connectorList: list,
    });
    expect(gone).toEqual({});
  });

  it("runs the stage through the connector, and only ids ever reach the call", async () => {
    const call = recordingCall(ANSWER);
    const fetchRaw: RawFetcher = async (url) => {
      throw new Error(`public route asked for ${url}`);
    };
    const settings = {
      ...DEFAULT_RESEARCH_SETTINGS,
      sources: { web: false, reddit: true, hackernews: false, youtube: false, polymarket: false, github: false, x: false },
      connectors: { reddit: "c1" },
    };
    const { result } = await runCommunityStage({
      stage: { settings, fetchRaw, socialCall: call, connectorList: async () => [connector()], now: NOW },
      question: "Tauri",
      plannedTopic: "Tauri",
    });
    expect(result!.outcomes).toEqual([{ source: "reddit", status: "ok", items: 1 }]);
    expect(call.asked.every((args) => args[0] === "c1" && args[1] === "reddit")).toBe(true);
  });
});
