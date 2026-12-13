// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { buildChatPrompt } from "./chatPrompt";
import {
  detectChatRelationshipAndMedia,
  detectPersonalToolNeeds,
  extractWatchmanActionCalls,
  fetchPersonalContextBlock,
  slugInterestId,
} from "./personalTools";

describe("detectPersonalToolNeeds", () => {
  const none = {
    weather: false,
    calendar: false,
    email: false,
    whatsapp: false,
    github: false,
    social: false,
    connectors: false,
    feed: false,
    research: false,
    interests: false,
    relationships: false,
    mediaSharing: false,
    coding: false,
  };

  it("detects email, calendar (including typos), whatsapp, feed, research, interests, relationships, and media sharing", () => {
    expect(detectPersonalToolNeeds("chek email or clader")).toEqual({
      ...none,
      calendar: true,
      email: true,
    });
    expect(detectPersonalToolNeeds("any unread mail in my inbox?")).toEqual({
      ...none,
      email: true,
    });
    expect(detectPersonalToolNeeds("what meetings are on my schedule today?")).toEqual({
      ...none,
      calendar: true,
    });
    expect(detectPersonalToolNeeds("check my whatsapp messages")).toEqual({
      ...none,
      whatsapp: true,
    });
    expect(detectPersonalToolNeeds("show pending drafts and alerts")).toEqual({
      ...none,
      feed: true,
    });
    expect(detectPersonalToolNeeds("reserch latest news on Rust AI agents")).toEqual({
      ...none,
      research: true,
    });
    expect(detectPersonalToolNeeds("I'm interested in Hindi cinema, keep me updated")).toEqual({
      ...none,
      interests: true,
    });
    expect(detectPersonalToolNeeds("Priya is my wife, allow sharing family photos with her")).toEqual({
      ...none,
      relationships: true,
      mediaSharing: true,
    });
  });

  it("detects GitHub, X/social, and connected accounts queries", () => {
    expect(detectPersonalToolNeeds("check my github issues and repos")).toEqual({
      ...none,
      github: true,
    });
    expect(detectPersonalToolNeeds("any new notifications on my X account?")).toEqual({
      ...none,
      social: true,
      feed: true,
    });
    expect(detectPersonalToolNeeds("check my linkedin and reddit")).toEqual({
      ...none,
      social: true,
    });
    expect(detectPersonalToolNeeds("which accounts are connected right now?")).toEqual({
      ...none,
      connectors: true,
    });
  });

  it("detects live Inveda domains (crypto, stocks, EDGAR, macro, dev docs, web search) while staying silent on static questions", () => {
    expect(detectPersonalToolNeeds("What is Bitcoin price today?").research).toBe(true);
    expect(detectPersonalToolNeeds("Check NVDA stock price and earnings report").research).toBe(true);
    expect(detectPersonalToolNeeds("Read AAPL 10-K SEC filings").research).toBe(true);
    expect(detectPersonalToolNeeds("Any FOMC interest rates news today?").research).toBe(true);
    expect(detectPersonalToolNeeds("Look up Tauri v2 official docs for tray icon").research).toBe(true);
    expect(detectPersonalToolNeeds("Search the web for Rust local embeddings").research).toBe(true);
    expect(detectPersonalToolNeeds("explain photosynthesis in simple words")).toEqual(none);
  });

  it("stays silent for ordinary non-personal prompts", () => {
    expect(detectPersonalToolNeeds("hi")).toEqual(none);
    expect(detectPersonalToolNeeds("explain photosynthesis in simple words")).toEqual(none);
  });
});

describe("detectChatRelationshipAndMedia", () => {
  it("extracts relationships and media sharing rules from casual chat messages", () => {
    expect(detectChatRelationshipAndMedia("Priya is my wife")).toEqual({
      displayName: "Priya",
      relation: "wife",
    });
    expect(detectChatRelationshipAndMedia("My brother is Rahul, allow sharing photos with him")).toEqual({
      displayName: "Rahul",
      relation: "brother",
      mediaSharing: "allow",
    });
    expect(detectChatRelationshipAndMedia("Don't share photos with Alex")).toEqual({
      displayName: "Alex",
      mediaSharing: "deny",
    });
    expect(detectChatRelationshipAndMedia("Tag Sarah as business partner")).toEqual({
      displayName: "Sarah",
      relation: "business_partner",
    });
    expect(detectChatRelationshipAndMedia("What is 2 + 2?")).toBeNull();
  });
});

describe("fetchPersonalContextBlock", () => {
  it("injects live GitHub repos/issues and X/social activity when asked", async () => {
    const block = await fetchPersonalContextBlock("check my github issues and my X account", undefined, {
      fetchFeed: async () => [],
      fetchConnectorsContext: async (scope) => ({
        scope,
        connected_accounts: [
          { connector: "github", connected: true, account: "blockmandev", auth: "oauth", mode: "draft" },
          { connector: "x", connected: true, account: "Ravi", auth: "browser_cookies", mode: "draft" },
        ],
        github: {
          connected: true,
          auth_source: "oauth",
          login: "blockmandev",
          orgs: ["incordai"],
          repos: [
            { full_name: "incordai/Watchman", private: false, open_issues_count: 2, html_url: "https://github.com/incordai/Watchman" },
          ],
          open_issues_and_prs: [
            {
              id: "1",
              repo: "incordai/Watchman",
              number: 42,
              is_pr: false,
              title: "Add Linux tray icon",
              author: "contributor1",
              state: "open",
              html_url: "https://github.com/incordai/Watchman/issues/42",
            },
          ],
          notifications: [],
        },
        x: {
          connected: true,
          has_session_cookie: true,
          account: "Ravi",
          items: [
            {
              id: "notif:1",
              kind: "notification",
              author_handle: "samir_kotak",
              author_name: "Samir",
              text: "Liked your Watchman 1.0.5 announcement",
              url: "https://x.com/i/web/status/123",
            },
          ],
        },
      }),
    });

    expect(block).toContain("Connected Accounts & Connectors Status:");
    expect(block).toContain("github (blockmandev): CONNECTED");
    expect(block).toContain("x (Ravi): CONNECTED");
    expect(block).toContain("[Issue #42 · incordai/Watchman] Add Linux tray icon (by @contributor1)");
    expect(block).toContain("Live X (Twitter) Account, Niche Trends & Growth Copilot:");
    expect(block).toContain("@samir_kotak: Liked your Watchman 1.0.5 announcement");
  });

  it("injects X niche trending hashtags, own-post deltas, reply opportunities, drafts, and growth playbook", async () => {
    expect(detectPersonalToolNeeds("what hashtags are trending in my niche and what happened to my posts for more visibility").social).toBe(true);

    const block = await fetchPersonalContextBlock(
      "what's trending in my niche on twitter and what happened to my recent posts?",
      undefined,
      {
        fetchFeed: async () => [],
        fetchConnectorsContext: async (scope) => ({
          scope,
          connected_accounts: [
            { connector: "x", connected: true, account: "ravik", auth: "browser_cookies", mode: "draft" },
          ],
          x: {
            connected: true,
            has_session_cookie: true,
            account: "ravik",
            items: [],
            growth: {
              generated_at_unix: 1796515000,
              account: "ravik",
              auth_mode: "browser_cookies",
              niche_topics: ["AI agents", "Rust"],
              monitored_accounts: ["levelsio"],
              trends: [
                {
                  name: "#AIAgents",
                  query: "#AIAgents",
                  tweet_volume: 42000,
                  is_new: true,
                  is_niche_match: true,
                  why_trending: "Builders shipping local-first Rust agents",
                  url: "https://x.com/search?q=%23AIAgents",
                },
              ],
              trending_hashtags: [
                {
                  tag: "#aiagents",
                  mentions: 14,
                  engagement_score: 480,
                  is_new: true,
                  niche_match: true,
                  sample_topic: "Local-first AI agents in Rust",
                },
              ],
              niche_stats: {
                post_count: 14,
                duplicates_collapsed: 2,
                velocity_per_hour: 7.5,
                total_likes: 620,
                median_likes: 22,
                total_replies: 84,
                total_reposts: 110,
                total_views: 45000,
                verified_share_pct: 64,
                sentiment_label: "positive",
                sentiment_score: 0.72,
                top_voices: [{ handle: "builder_a", posts: 2, score: 310 }],
                top_domains: [{ domain: "incord.ai", count: 3 }],
              },
              my_posts: [
                {
                  id: "p1",
                  text: "Shipped local-first Watchman Research with 24h timing",
                  url: "https://x.com/ravik/status/p1",
                  likes: 28,
                  replies: 5,
                  retweets: 6,
                  quotes: 1,
                  bookmarks: 9,
                  views: 2100,
                  engagement_score: 105,
                  delta_likes: 18,
                  delta_replies: 4,
                  delta_reposts: 3,
                  delta_views: 1500,
                  status_note: "+4 new replies — reply quickly to boost reach",
                },
              ],
              account_health: {
                posts_tracked: 1,
                posts_last_7d: 3,
                hours_since_last_post: 14,
                avg_engagement_score: 105,
                unanswered_mentions: 2,
                best_post_url: "https://x.com/ravik/status/p1",
              },
              post_changes: [
                'Your post "Shipped local-first Watchman Research" got +18 likes, +4 replies (https://x.com/ravik/status/p1)',
              ],
              reply_opportunities: [
                {
                  tweet_id: "r1",
                  author_handle: "founder_x",
                  author_verified: true,
                  text: "Looking for a fast local-first AI agents toolkit in Rust — recommendations?",
                  url: "https://x.com/founder_x/status/r1",
                  engagement_score: 140,
                  relevance_score: 85,
                  hashtags: ["#aiagents"],
                  why_reply: "Active question in your niche (relevance 85/100)",
                },
              ],
              draft_suggestions: [
                {
                  style: "trend_ride",
                  hook_topic: "#aiagents",
                  hashtags: ["#aiagents"],
                  draft_text: "Everyone is talking about #aiagents today. Shipping fast local-first workflows wins.",
                  char_count: 84,
                  policy_ok: true,
                  why_it_works: "Rides your #1 trending niche hashtag",
                },
              ],
              growth_recommendations: [
                "Answer 2 recent replies/mentions on your posts first.",
              ],
              warnings: [],
            },
          },
          social_growth: {
            generated_at_unix: 1796515000,
            niche_topics: ["AI agents", "Rust"],
            platforms_covered: ["x", "reddit", "linkedin", "youtube", "hackernews"],
            platform_pulses: [],
            cross_platform_trends: [
              {
                topic: "AI agents",
                platforms: ["x", "reddit", "hackernews"],
                signal_count: 6,
                total_engagement: 520,
                why_trending: "Surging across x + reddit + hackernews",
              },
            ],
            opportunities: [
              {
                platform: "reddit",
                community_or_handle: "r/LocalLLaMA",
                title: "Best local-first AI agents written in Rust?",
                summary: "Looking for local memory tools",
                url: "https://reddit.com/r/LocalLLaMA/comments/abc",
                engagement_score: 95,
                relevance_score: 90,
                hashtags_or_tags: [],
                why_engage: "Active thread in r/LocalLLaMA",
              },
            ],
            cross_platform_drafts: [
              {
                platform: "linkedin",
                style: "founder_insight",
                hook_topic: "AI agents",
                draft_text: "Something clear is happening around local-first AI agents.",
                char_count: 58,
                policy_ok: true,
                assisted_submit_required: true,
                why_it_works: "Structured founder takeaway",
              },
            ],
            growth_playbook: [
              "[Cross-Platform Multiplier] Ship 1 takeaway across X + LinkedIn + YouTube Short.",
            ],
          },
        }),
      },
    );

    expect(block).toContain("Trending Niche #Hashtags:");
    expect(block).toContain("#aiagents [NEW]");
    expect(block).toContain("What Happened to Your Posts Since Last Check:");
    expect(block).toContain("+18 likes, +4 replies");
    expect(block).toContain("High-Leverage Niche Threads to Reply To (for Reach):");
    expect(block).toContain("@founder_x [verified]");
    expect(block).toContain("Ready-to-Post Visibility Drafts");
    expect(block).toContain("What More You Need to Grow Visibility:");
    expect(block).toContain("Cross-Platform Social Media Growth Copilot:");
    expect(block).toContain("[x + reddit + hackernews]");
    expect(block).toContain("[reddit · r/LocalLLaMA]");
    expect(block).toContain("[linkedin/founder_insight · assisted human submit]");
  });

  it("combines Apple Calendar, Inagent feed, and newest-first DnaEpisodicEvent rows", async () => {
    const block = await fetchPersonalContextBlock("check my email and clader and whatsapp", undefined, {
      fetchCalendar: async () => [
        {
          id: "ev-1",
          title: "Design Review",
          calendarName: "Work",
          startIso: "2026-12-04T15:00:00Z",
          endIso: "2026-12-04T15:30:00Z",
          location: "Zoom",
        },
      ],
      fetchFeed: async () => [
        {
          id: "card-1",
          kind: "watch",
          connector: "gmail",
          status: "open",
          title: "Invoice from Acme",
          body: "Please confirm receipt by Friday.",
          created_at_unix: 1796340000,
        },
      ],
      fetchEpisodic: async () => [
        {
          event_id: "ep-old",
          ts: "2026-12-01T10:00:00Z",
          platform: "gmail",
          action_kind: "received",
          contact_id: "alex@example.com",
          distilled_signal: "Older email thread about launch",
        },
        {
          event_id: "ep-new",
          ts: "2026-12-03T20:00:00Z",
          platform: "gmail",
          action_kind: "received",
          contact_id: "sam@example.com",
          distilled_signal: "Latest contract ready to sign",
        },
        {
          event_id: "ep-wa",
          ts: "2026-12-03T21:00:00Z",
          platform: "whatsapp",
          action_kind: "received",
          contact_id: "Mom",
          distilled_signal: "Call me after dinner",
        },
      ],
    });

    expect(block).toContain("<watchman_live_personal_data>");
    expect(block).toContain("NEVER claim you lack tools or access");
    expect(block).toContain("Design Review");
    expect(block).toContain("Invoice from Acme");
    expect(block).toContain("Latest contract ready to sign");
    expect(block).toContain("Call me after dinner");
    expect(block.indexOf("Latest contract ready to sign")).toBeLessThan(
      block.indexOf("Older email thread about launch"),
    );
  });

  it("includes live multi-source research, tracked interests, proactive updates, and connected relationships", async () => {
    const block = await fetchPersonalContextBlock(
      "research latest updates on my interests and show my family relationships",
      undefined,
      {
        fetchInterests: async () => [
          {
            id: "interest:ai-agents",
            kind: "topic",
            name: "AI Agents",
            status: "watching",
            watch_rules: { breaking_news_alerts: true },
          },
        ],
        fetchWatchAlerts: async () => [
          {
            title: "New open-weights agent model released",
            summary: "Benchmarks show 2x tool-calling speed.",
            ts: "2026-12-04T06:00:00Z",
          },
        ],
        fetchResearch: async () => [
          {
            source: "hackernews",
            title: "Show HN: Local Rust Agent Runtime",
            url: "https://news.ycombinator.com/item?id=12345",
            summary: "Fast native tool loop for any API model.",
            date: "2026-12-03",
          },
        ],
        fetchRelationships: async () => [
          {
            contact_id: "contact:priya",
            display_name: "Priya",
            relation: "wife",
            tier: "vip",
            channels: { whatsapp: "+5040000", email: "priya@example.com" },
            tone_notes: "warm | media_sharing: allow",
          },
        ],
      },
    );

    expect(block).toContain("Tracked Interests & Watchlist");
    expect(block).toContain("AI Agents");
    expect(block).toContain("New open-weights agent model released");
    expect(block).toContain("Show HN: Local Rust Agent Runtime");
    expect(block).toContain("Priya (Wife, tier: vip, media_sharing: allow · channels: whatsapp, email)");
  });

  it("reports explicit empty results instead of claiming missing tools", async () => {
    const block = await fetchPersonalContextBlock("check my email and calendar", undefined, {
      fetchCalendar: async () => [],
      fetchFeed: async () => [],
      fetchEpisodic: async () => [],
    });

    expect(block).toContain("0 upcoming events found");
    expect(block).toContain("0 recent inbox alert cards or episodic emails found");
  });

  it("injects Watchman Inveda + Inbrowse live data with zero-AI-search-token guidance", async () => {
    const block = await fetchPersonalContextBlock("What is Bitcoin price today?", undefined, {
      fetchResearch: async () => [
        {
          source: "crypto/funding",
          title: "BTC Perpetual Funding Rate",
          url: "https://www.binance.com/en/futures/BTCUSDT",
          summary: "Funding Rate -0.0042%, balanced market",
          date: "2026-12-08T17:18:41Z",
        },
      ],
      fetchResearchTemplate: async () => null,
    });
    expect(block).toContain("Watchman embedded Inveda + Inbrowse via local Inmem");
    expect(block).toContain("DO NOT invoke paid external AI WebSearch tools");
    expect(block).toContain("[crypto/funding] BTC Perpetual Funding Rate");
  });

  it("returns empty string when prompt does not ask for personal data", async () => {
    const block = await fetchPersonalContextBlock("what is the quadratic formula?");
    expect(block).toBe("");
  });
});

describe("extractWatchmanActionCalls & slugInterestId", () => {
  it("normalizes interest ids cleanly", () => {
    expect(slugInterestId("Rust & AI Agents!")).toBe("interest:rust-ai-agents");
    expect(slugInterestId("   ")).toBe("interest-item");
  });

  it("parses valid watchman HTTP actions including track_interest, set_relationship, and deep_research", () => {
    const raw = [
      "I will refresh your inbox, track that interest, and update Priya's relationship.",
      "```watchman",
      '{"tool":"sync_inbox","args":{}}',
      '{"tool":"track_interest","args":{"name":"Rust AI","kind":"topic","breaking_news_alerts":true}}',
      '{"tool":"set_relationship","args":{"display_name":"Priya","relation":"wife","media_sharing":"allow"}}',
      '{"tool":"deep_research","args":{"query":"Rust agent frameworks","source":"auto"}}',
      '{"tool":"save_dna_field","args":{"field_id":"food.food_likes","group":"food","value":"Spicy Indian food"}}',
      '{"tool":"rm_rf","args":{"path":"/"}}',
      "not json",
      "```",
      "Done!",
    ].join("\n");

    const { calls, cleanText } = extractWatchmanActionCalls(raw);
    expect(calls).toEqual([
      { tool: "sync_inbox", args: {} },
      {
        tool: "track_interest",
        args: { name: "Rust AI", kind: "topic", breaking_news_alerts: true },
      },
      {
        tool: "set_relationship",
        args: { display_name: "Priya", relation: "wife", media_sharing: "allow" },
      },
      {
        tool: "deep_research",
        args: { query: "Rust agent frameworks", source: "auto" },
      },
      {
        tool: "save_dna_field",
        args: { field_id: "food.food_likes", group: "food", value: "Spicy Indian food" },
      },
    ]);
    expect(cleanText).not.toContain("```watchman");
    expect(cleanText).toContain("Done!");
  });
});

describe("buildChatPrompt universal tools across API (Z.AI) and CLI models", () => {
  it("never tells API / Z.AI models 'You cannot run tools' when Watchman HTTP tools are active", () => {
    const prompt = buildChatPrompt({
      history: [],
      message: "check my email or clader",
      memory: [],
      agentTools: false,
      watchmanTools: true,
      personalContext: "<watchman_live_personal_data>\n0 upcoming events found\n</watchman_live_personal_data>",
    });
    expect(prompt).not.toContain("You cannot run tools");
    expect(prompt).toContain("Watchman connects you to live local tools over HTTP");
    expect(prompt).toContain("<watchman_live_personal_data>");
  });
});
