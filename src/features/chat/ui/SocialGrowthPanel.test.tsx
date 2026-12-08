// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SocialGrowthPanel } from "./SocialGrowthPanel";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockRejectedValue(new Error("non-tauri test env")),
}));

function makeSnapshotResponse() {
  return {
    ok: true,
    config: {
      niche_topics: ["AI agents", "Rust"],
      monitored_accounts: ["karpathy"],
      semantic_criteria: ["developers looking for local-first AI agents"],
      location_woeid: 1,
      interval_secs: 14400,
      reddit_username: "ravik_dev",
      youtube_channel: "@incordai",
    },
    x_growth: {
      generated_at_unix: 1796600000,
      account: "ravik",
      auth_mode: "browser_cookies",
      niche_topics: ["AI agents", "Rust"],
      monitored_accounts: ["karpathy"],
      trends: [],
      trending_hashtags: [
        {
          tag: "#aiagents",
          mentions: 18,
          engagement_score: 520,
          is_new: true,
          niche_match: true,
          sample_topic: "Local-first AI agents in Rust",
        },
      ],
      niche_stats: {
        post_count: 18,
        duplicates_collapsed: 2,
        velocity_per_hour: 9.2,
        total_likes: 800,
        median_likes: 25,
        total_replies: 95,
        total_reposts: 140,
        verified_share_pct: 68,
        sentiment_label: "positive",
        sentiment_score: 0.78,
        top_voices: [],
        top_domains: [],
      },
      my_posts: [],
      account_health: {
        posts_tracked: 2,
        posts_last_7d: 2,
        avg_engagement_score: 60,
        unanswered_mentions: 1,
      },
      post_changes: [],
      reply_opportunities: [],
      draft_suggestions: [],
      growth_recommendations: [],
      warnings: [],
    },
    social_growth: {
      generated_at_unix: 1796600000,
      niche_topics: ["AI agents", "Rust"],
      platforms_covered: ["x", "reddit", "linkedin", "youtube", "hackernews"],
      platform_pulses: [],
      cross_platform_trends: [
        {
          topic: "AI agents",
          platforms: ["x", "reddit", "hackernews"],
          signal_count: 7,
          total_engagement: 610,
          why_trending: "Surging across x + reddit + hackernews",
        },
      ],
      opportunities: [
        {
          platform: "reddit",
          community_or_handle: "r/LocalLLaMA",
          title: "Best local-first AI agents written in Rust?",
          summary: "Looking for fast local tools",
          url: "https://reddit.com/r/LocalLLaMA/comments/abc",
          engagement_score: 95,
          relevance_score: 92,
          hashtags_or_tags: [],
          why_engage: "Active thread in r/LocalLLaMA",
        },
      ],
      cross_platform_drafts: [
        {
          platform: "linkedin",
          style: "founder_insight",
          hook_topic: "AI agents",
          draft_text: "Local-first AI workflows beat stitched cloud dashboards every day.",
          char_count: 66,
          policy_ok: true,
          assisted_submit_required: true,
          why_it_works: "Structured builder takeaway",
        },
      ],
      own_posts: [
        {
          platform: "reddit",
          id: "t3_abc",
          community: "r/LocalLLaMA",
          title: "Benchmarked local-first Rust research engine",
          url: "https://reddit.com/r/LocalLLaMA/comments/abc",
          likes_or_score: 84,
          comments_or_replies: 19,
          reposts_or_shares: 0,
          delta_likes_or_score: 44,
          delta_comments_or_replies: 11,
          delta_views: 0,
          status_note: "+11 new comments — reply quickly",
        },
      ],
      own_post_changes: ['[REDDIT] "Benchmarked local-first Rust research engine" got +44 upvotes/likes, +11 comments'],
      activity_heatmap: Array.from({ length: 28 }, (_, i) => ({
        date: `2026-11-${String((i % 28) + 1).padStart(2, "0")}`,
        total_posts: i >= 26 ? 2 : 0,
        total_engagement: i >= 26 ? 40 : 0,
        by_platform: i >= 26 ? { x: 1, reddit: 1 } : {},
        level: i >= 26 ? 2 : 0,
      })),
      current_streak_days: 2,
      longest_streak_days: 5,
      scheduled_posts: [
        {
          id: "sched-1",
          platform: "linkedin",
          body: "Scheduled founder insight post.",
          target: "feed",
          scheduled_at_unix: 1800000000,
          created_at_unix: 1796600000,
          status: "scheduled",
          assisted_submit_required: true,
          approved: true,
          note: "Assisted human submit",
        },
      ],
      growth_playbook: ["[Cross-Platform Multiplier] Ship 1 core takeaway across X + LinkedIn + YouTube Short."],
    },
  };
}

describe("SocialGrowthPanel", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    vi.restoreAllMocks();
  });

  it("renders 28-day heatmap, cross-platform post deltas, drafts, and schedule queue", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/v1/personal/social/growth") && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify(makeSnapshotResponse()), { status: 200 });
      }
      if (String(url).includes("/v1/personal/social/schedule") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            ok: true,
            post: {
              id: "sched-2",
              platform: "linkedin",
              body: "Local-first AI workflows beat stitched cloud dashboards every day.",
              target: "feed",
              scheduled_at_unix: 1800007200,
              created_at_unix: 1796600000,
              status: "scheduled",
              assisted_submit_required: true,
              approved: true,
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(<SocialGrowthPanel onClose={vi.fn()} />);
    });

    // 1. Pulse & Trends tab: 28-day heatmap, streak, #aiagents [NEW], and converging wave
    const heatmap = host.querySelector("[data-social-growth-heatmap]");
    expect(heatmap?.children.length).toBe(28);
    expect(host.textContent).toContain("2d");
    expect(host.textContent).toContain("#aiagents");
    expect(host.textContent).toContain("Surging across x + reddit + hackernews");

    // 2. My Posts tab: cross-platform Reddit delta
    const postsTab = host.querySelector('[data-social-growth-tab="posts"]') as HTMLButtonElement;
    await act(async () => {
      postsTab.click();
    });
    expect(host.textContent).toContain("Benchmarked local-first Rust research engine");
    expect(host.textContent).toContain("+44");
    expect(host.textContent).toContain("+11");

    // 3. Engage & Drafts tab: quick schedule +2h
    const engageTab = host.querySelector('[data-social-growth-tab="engage"]') as HTMLButtonElement;
    await act(async () => {
      engageTab.click();
    });
    expect(host.textContent).toContain("r/LocalLLaMA");
    const schedBtn = host.querySelector('[data-social-draft-schedule="linkedin"]') as HTMLButtonElement;
    await act(async () => {
      schedBtn.click();
    });
    expect(host.textContent).toContain("Scheduled LINKEDIN post");

    // 4. Schedule & Rules tab
    const schedTab = host.querySelector('[data-social-growth-tab="schedule"]') as HTMLButtonElement;
    await act(async () => {
      schedTab.click();
    });
    expect(host.textContent).toContain("Scheduled founder insight post.");
    expect(host.textContent).toContain("Watch Rules, Niche Topics & Own Handles");
  });
});
