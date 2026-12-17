// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  callIncuReversible,
  callIncuTool,
  formatIncuSessionBlock,
  getIncuSession,
  isComputerUseRequest,
  setIncuTestDriver,
  setWatchmanBrowserTestDriver,
  tryFastIncuPlan,
  WATCHMAN_BROWSER_NAME,
} from "./incuClient";
import {
  clearPrewarmCacheForTests,
  consumePrewarmedKb,
  consumePrewarmedUmaTopic,
  prewarmQueuedTurn,
  stripDnaCuriosityForComputerUse,
} from "./haruQueuePrewarm";
import { DEFAULTS, PhraseSegmenter } from "../../voice/model/voiceSegmenter";

describe("chained FIFO Incu pipeline, quiet computer-use mode, Haru prewarm & VAD hysteresis", () => {
  afterEach(() => {
    setIncuTestDriver(null);
    clearPrewarmCacheForTests();
    vi.restoreAllMocks();
  });

  it("coalesces 'open Chrome, open YouTube, search xyz movie' and connects follow-up turns in the same browser/site", async () => {
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    setIncuTestDriver(async (tool, args) => {
      calls.push({ tool, args });
      return {
        ok: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              opened: true,
              browser: args.browser ?? "Google Chrome",
              url: "https://www.youtube.com/results?search_query=inception+movie",
            }),
          },
        ],
      };
    });

    // 1. Single chained utterance -> ONE coalesced Chrome YouTube search call (no 3 redundant launches!)
    const chained = await tryFastIncuPlan("open Chrome browser open YouTube search Inception movie");
    expect(chained.matched).toBe(true);
    expect(chained.ok).toBe(true);
    expect(chained.reply).toBe("Searching YouTube for Inception movie in Google Chrome.");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      tool: "open_url",
      args: { site: "youtube", query: "Inception movie", browser: "Google Chrome" },
    });

    // Active session remembers Google Chrome + YouTube
    expect(getIncuSession().activeBrowser).toBe("Google Chrome");
    expect(getIncuSession().activeSite).toBe("youtube");
    expect(formatIncuSessionBlock()).toContain('browser="Google Chrome"');
    expect(formatIncuSessionBlock()).toContain('site="youtube"');

    // 2. Next turn: user just says "search interstellar trailer" (with accent "sech") -> stays in YouTube inside Chrome!
    const followUp = await tryFastIncuPlan("sech interstellar trailer");
    expect(followUp.matched).toBe(true);
    expect(followUp.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({
      tool: "open_url",
      args: { site: "youtube", query: "interstellar trailer", browser: "Google Chrome" },
    });
  });

  it("executes back-to-back Incu calls in strict FIFO order without racing", async () => {
    const order: string[] = [];
    setIncuTestDriver(async (tool, args) => {
      const label = `${tool}:${String(args.name ?? args.site ?? "")}`;
      order.push(`start:${label}`);
      // First call deliberately slower than second -> FIFO queue MUST still finish first before starting second!
      await new Promise((r) => setTimeout(r, tool === "open_app" ? 35 : 5));
      order.push(`end:${label}`);
      return { ok: true, content: [{ type: "text", text: JSON.stringify({ opened: true }) }] };
    });

    const p1 = callIncuReversible("open_app", { name: "Google Chrome" });
    const p2 = callIncuReversible("open_url", { site: "youtube" });
    await Promise.all([p1, p2]);

    expect(order).toEqual([
      "start:open_app:Google Chrome",
      "end:open_app:Google Chrome",
      "start:open_url:youtube",
      "end:open_url:youtube",
    ]);
  });

  it("strips mandatory DNA curiosity questions and unsolicited suggestions during Computer Use", () => {
    const promptWithDna = [
      "Core assistant rules.",
      "Organic DNA curiosity cues & MANDATORY DNA FILLING TASK (5 User DNA fields still empty — MUST ask ONE natural question this turn):\n- THIS TURN'S TARGET DNA FIELD: Hobbies.\n- REQUIRED CLOSING MOVE: Ask a question.",
      "KEEP THE CONVERSATION ALIVE, BUILD DNA & CHECK IN ON YOUR BEHAVIOR:\n- Ask follow-up questions.",
      "Live inbox & today's activity feed:\n- 0 unread.",
    ].join("\n\n");

    const stripped = stripDnaCuriosityForComputerUse(promptWithDna);
    expect(stripped).toContain("Core assistant rules.");
    expect(stripped).toContain("Live inbox & today's activity feed:");
    expect(stripped).not.toContain("MANDATORY DNA FILLING TASK");
    expect(stripped).not.toContain("KEEP THE CONVERSATION ALIVE");
    expect(isComputerUseRequest("open Chrome and open YouTube")).toBe(true);
    expect(isComputerUseRequest("what is the weather in Mumbai?")).toBe(false);
  });

  it("pre-warms Haru KB & topic memory in the background for queued chat turns and skips KB for computer-use turns", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ ok: true, matches: [], prompt_block: "kb-ready", soul_anchor_block: "" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    prewarmQueuedTurn("explain quantum entanglement simply");
    expect(consumePrewarmedKb("explain quantum entanglement simply")).not.toBeNull();
    expect(consumePrewarmedUmaTopic("explain quantum entanglement simply")).not.toBeNull();
    // Consumed once -> second consume returns null
    expect(consumePrewarmedKb("explain quantum entanglement simply")).toBeNull();

    // Computer-use turns skip irrelevant life-coaching KB prewarm!
    prewarmQueuedTurn("open Chrome");
    expect(consumePrewarmedKb("open Chrome")).toBeNull();
  });

  it("PhraseSegmenter dual-threshold hysteresis sustains soft trailing syllables without clipping", () => {
    const rate = DEFAULTS.sampleRate;
    const tone = (ms: number, amp: number) =>
      Float32Array.from({ length: Math.round((rate * ms) / 1000) }, (_, i) => {
        const t = (2 * Math.PI * 160 * i) / rate;
        return amp * (Math.sin(t) + 0.4 * Math.sin(2 * t));
      });
    const silence = (ms: number) => new Float32Array(Math.round((rate * ms) / 1000));

    const seg = new PhraseSegmenter();
    // Start at normal level (0.04), drop to soft trailing syllable (0.0085 peak -> ~0.006 RMS, below start minLevel 0.008 but above sustain 0.0048!), then pause.
    const out = [
      ...seg.push(silence(400)),
      ...seg.push(tone(450, 0.04)),
      ...seg.push(tone(250, 0.0085)),
      ...seg.push(silence(800)),
    ];
    expect(out).toHaveLength(1);
    // Soft trailing 250ms syllable was sustained inside the phrase (speechMs >= 600ms, not cut at 450ms!)
    expect(out[0]!.speechMs).toBeGreaterThanOrEqual(600);
  });

  it("auto-resolves friendly app names like 'Google Chrome' to saved numeric window_id and remembers it for follow-ups", async () => {
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    setIncuTestDriver(async (tool, args) => {
      calls.push({ tool, args });
      if (tool === "list_windows") {
        return {
          ok: true,
          content: [
            {
              type: "text",
              text: JSON.stringify([
                { id: "36018.4211", app: "Google Chrome", title: "YouTube — Inception", focused: true },
              ]),
            },
          ],
        };
      }
      return { ok: true, content: [{ type: "text", text: "ok" }] };
    });

    const first = await callIncuTool("ui_tree", { window: "Google Chrome" });
    expect(first.ok).toBe(true);
    expect(calls.map((c) => c.tool)).toEqual(["list_windows", "ui_tree"]);
    expect(calls[1]?.args.window).toBe("36018.4211");
    expect(getIncuSession().activeWindowId).toBe("36018.4211");
    expect(formatIncuSessionBlock()).toContain('window_id="36018.4211"');

    // Follow-up ui_tree without explicit window automatically reuses saved activeWindowId without re-listing!
    await callIncuTool("ui_tree", {});
    expect(calls).toHaveLength(3);
    expect(calls[2]?.args.window).toBe("36018.4211");
  });

  it("fast-paths organize Downloads, open Gallery collection, open Downloads folder, and create New Note", async () => {
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    setIncuTestDriver(async (tool, args) => {
      calls.push({ tool, args });
      return { ok: true, content: [{ type: "text", text: JSON.stringify({ ok: true, moved_count: 5 }) }] };
    });

    const org = await tryFastIncuPlan("organize the download folder");
    expect(org.matched).toBe(true);
    expect(org.ok).toBe(true);
    expect(calls[0]).toEqual({
      tool: "file_organize",
      args: { mode: "sort_by_type", folder: "Downloads", copy: false, snapshot: true, dry_run: false },
    });

    const gal = await tryFastIncuPlan("open the gallery collection");
    expect(gal.matched).toBe(true);
    expect(calls[1]).toEqual({
      tool: "open_app",
      args: { name: "Photos", wait_ms: 400 },
    });

    const note = await tryFastIncuPlan("open notes and create a new note buy milk");
    expect(note.matched).toBe(true);
    expect(calls[2]).toEqual({
      tool: "open_app",
      args: { name: "Notes", new_note: true, note_title: "buy milk", note_body: "buy milk" },
    });

    const folder = await tryFastIncuPlan("open downloads folder");
    expect(folder.matched).toBe(true);
    expect(calls[3]).toEqual({
      tool: "file_open",
      args: { path: "Downloads" },
    });

    // Adding an appointment still delegates to LLM + writable create_calendar_event!
    const cal = await tryFastIncuPlan("open calendar and add an appointment tomorrow at 3pm");
    expect(cal.matched).toBe(false);
  });

  it("opens Watchman Browser directly inside Incu, reuses its tab for follow-ups, drives it via Operator Mode, and closes it on undo", async () => {
    const events: Array<{ op: string; args: unknown[] }> = [];
    setWatchmanBrowserTestDriver({
      open: async (url) => {
        events.push({ op: "open", args: [url] });
        return "wm-tab-1";
      },
      tabs: async () => [{ id: "wm-tab-1", url: "https://www.youtube.com/", title: "YouTube", active: true }],
      read: async (id) => {
        events.push({ op: "read", args: [id] });
        return { title: "YouTube", text: "Inception Trailer", controls: [{ ref: 1, text: "Play" }] };
      },
      act: async (id, action, target, text) => {
        events.push({ op: "act", args: [id, action, target, text] });
        return "clicked Play";
      },
      navigate: async (id, url) => {
        events.push({ op: "navigate", args: [id, url] });
      },
      reload: async (id) => {
        events.push({ op: "reload", args: [id] });
        return "reloaded";
      },
      close: async (id) => {
        events.push({ op: "close", args: [id] });
      },
    });

    // 1. "open watchman browser" opens Watchman's built-in browser directly
    const openHome = await tryFastIncuPlan("open watchman browser");
    expect(openHome.matched).toBe(true);
    expect(openHome.ok).toBe(true);
    expect(openHome.toolsUsed).toEqual(["watchman.browser_open"]);
    expect(getIncuSession().activeBrowser).toBe(WATCHMAN_BROWSER_NAME);
    expect(getIncuSession().activeBrowserTabId).toBe("wm-tab-1");
    expect(formatIncuSessionBlock()).toContain('watchman_browser_tab_id="wm-tab-1"');

    // 2. Follow-up site search navigates the SAME Watchman Browser tab via Operator Mode!
    const searchYt = await tryFastIncuPlan("open youtube search inception");
    expect(searchYt.matched).toBe(true);
    expect(searchYt.ok).toBe(true);
    expect(events[1]).toEqual({
      op: "navigate",
      args: ["wm-tab-1", "https://www.youtube.com/results?search_query=inception"],
    });

    // 3. Operator Mode DOM read & click automatically target wm-tab-1
    const pageRead = await callIncuTool("watchman_browser_read", {});
    expect(pageRead.ok).toBe(true);
    expect(pageRead.text).toContain("Inception Trailer");

    const clicked = await callIncuTool("watchman_browser_act", { action: "click", text: "Play" });
    expect(clicked.ok).toBe(true);
    expect(events.at(-1)).toEqual({
      op: "act",
      args: ["wm-tab-1", "click", { text: "Play" }, undefined],
    });

    // 4. Saying "close that" closes the exact Watchman Browser tab via browser_tab_close
    const undone = await tryFastIncuPlan("close that");
    expect(undone.matched).toBe(true);
    expect(undone.ok).toBe(true);
    expect(events.at(-1)).toEqual({ op: "close", args: ["wm-tab-1"] });
  });

  it("handles direct YouTube video play, 1st/2nd/next video, reading comments, commenting, and player controls", async () => {
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    setIncuTestDriver(async (tool, args) => {
      calls.push({ tool, args });
      if (tool === "web_action" && args.action === "read_comments") {
        return {
          ok: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ok: true,
                title: "Inception Trailer",
                comments: [
                  { author: "@nolanfan", likes: "11K", text: "Still a masterpiece!" },
                  { author: "@cinema", likes: "4K", text: "Hans Zimmer score hits hard." },
                ],
              }),
            },
          ],
        };
      }
      if (tool === "web_action" && args.action === "play_video") {
        return {
          ok: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ok: true,
                index: args.index ?? 2,
                title: "Inception Official Trailer #2",
                url: "https://www.youtube.com/watch?v=8hP9D6kZseM",
              }),
            },
          ],
        };
      }
      if (tool === "web_action" && args.action === "comment") {
        return {
          ok: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ok: true,
                method: "browser_js",
                submitted: args.submit === true,
                text: args.text,
              }),
            },
          ],
        };
      }
      return {
        ok: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              opened: true,
              played_video: args.play === true,
              video_id: "YoHD9XEInc0",
              video_title: "Inception (2010) Official Trailer #1",
              url: "https://www.youtube.com/watch?v=YoHD9XEInc0",
              browser: args.browser ?? "Google Chrome",
            }),
          },
        ],
      };
    });

    const playDirect = await tryFastIncuPlan("search and open video inception in youtube in chrome");
    expect(playDirect.matched).toBe(true);
    expect(playDirect.ok).toBe(true);
    expect(calls[0]).toEqual({
      tool: "open_url",
      args: { site: "youtube", query: "inception", play: true, browser: "Google Chrome" },
    });
    expect(playDirect.reply).toContain("Playing");

    const playSecond = await tryFastIncuPlan("play second video");
    expect(playSecond.matched).toBe(true);
    expect(calls[1]).toEqual({
      tool: "web_action",
      args: { action: "play_video", index: 2, browser: "Google Chrome" },
    });

    const playFirst = await tryFastIncuPlan("play first video");
    expect(playFirst.matched).toBe(true);
    expect(calls[2]).toEqual({
      tool: "web_action",
      args: { action: "play_video", index: 1, browser: "Google Chrome" },
    });

    const readComments = await tryFastIncuPlan("check comments of this video");
    expect(readComments.matched).toBe(true);
    expect(calls[3]).toEqual({
      tool: "web_action",
      args: { action: "read_comments", limit: 6, browser: "Google Chrome" },
    });
    expect(readComments.reply).toContain("@nolanfan");
    expect(readComments.reply).toContain("Still a masterpiece!");

    const postComment = await tryFastIncuPlan("post comment awesome video on this video");
    expect(postComment.matched).toBe(true);
    expect(calls[4]).toEqual({
      tool: "web_action",
      args: { action: "comment", text: "awesome video", submit: true, browser: "Google Chrome" },
    });
    expect(postComment.reply).toContain('Posted comment "awesome video"');

    const pause = await tryFastIncuPlan("pause video");
    expect(pause.matched).toBe(true);
    expect(calls[5]).toEqual({
      tool: "web_action",
      args: { action: "player_control", command: "pause", browser: "Google Chrome" },
    });
  });

  it("handles open + organize, date-wise sorting, copy mode, and snapshots", async () => {
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    setIncuTestDriver(async (tool, args) => {
      calls.push({ tool, args });
      if (args.mode === "snapshot") {
        return {
          ok: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ok: true,
                mode: "snapshot",
                folder: "/Users/test/Desktop",
                file_count: 5,
                snapshot_path: "/Users/test/.incord/folder-snapshots/desktop-20261215.json",
              }),
            },
          ],
        };
      }
      if (args.mode === "restore_snapshot") {
        return {
          ok: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ok: true,
                mode: "restore_snapshot",
                restored_count: 4,
              }),
            },
          ],
        };
      }
      return {
        ok: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ok: true,
              mode: args.mode,
              action: args.copy ? "copy" : "move",
              folder: `/Users/test/${String(args.folder ?? "Downloads")}`,
              processed_count: 3,
              moved_count: args.copy ? 0 : 3,
              copied_count: args.copy ? 3 : 0,
              folder_summary: args.mode === "sort_by_date" ? { "2026-12": 3 } : { Images: 2, Documents: 1 },
              snapshot_path: "/Users/test/.incord/folder-snapshots/downloads-20261215.json",
              opened: args.open_folder === true,
              moves: [],
            }),
          },
        ],
      };
    });

    const openAndOrg = await tryFastIncuPlan("open and organize the downloads folder");
    expect(openAndOrg.matched).toBe(true);
    expect(openAndOrg.ok).toBe(true);
    expect(calls[0]).toEqual({
      tool: "file_organize",
      args: {
        mode: "sort_by_type",
        folder: "Downloads",
        copy: false,
        snapshot: true,
        open_folder: true,
        dry_run: false,
      },
    });
    expect(openAndOrg.reply).toContain("Opened and organized Downloads");
    expect(openAndOrg.reply).toContain("Images (2), Documents (1)");
    expect(openAndOrg.reply).toContain("snapshot saved");

    const byDateCopy = await tryFastIncuPlan("organize downloads by date and copy all files");
    expect(byDateCopy.matched).toBe(true);
    expect(byDateCopy.ok).toBe(true);
    expect(calls[1]).toEqual({
      tool: "file_organize",
      args: {
        mode: "sort_by_date",
        folder: "Downloads",
        copy: true,
        snapshot: true,
        date_granularity: "month",
        dry_run: false,
      },
    });
    expect(byDateCopy.reply).toContain("copied 3 file(s)");
    expect(byDateCopy.reply).toContain("2026-12 (3)");

    const snap = await tryFastIncuPlan("take snapshot of desktop folder");
    expect(snap.matched).toBe(true);
    expect(calls[2]).toEqual({
      tool: "file_organize",
      args: {
        mode: "snapshot",
        folder: "Desktop",
        open_folder: false,
        dry_run: false,
      },
    });
    expect(snap.reply).toContain("Saved snapshot of Desktop (5 loose file(s))");

    const restore = await tryFastIncuPlan("restore downloads snapshot");
    expect(restore.matched).toBe(true);
    expect(calls[3]).toEqual({
      tool: "file_organize",
      args: {
        mode: "restore_snapshot",
        folder: "Downloads",
        dry_run: false,
      },
    });
    expect(restore.reply).toContain("Restored 4 file(s)");
  });

  it("converts spoken hashtags to #tags, pre-fills X posts, and reports unverified browser navigation honestly", async () => {
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    let verifyNav = true;
    setIncuTestDriver(async (tool, args) => {
      calls.push({ tool, args });
      return {
        ok: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              opened: true,
              verified: verifyNav,
              active_url: verifyNav ? "https://x.com/search?q=%23bitcoin" : "brave://newtab/",
              url: args.url ?? "https://x.com/search?q=%23bitcoin",
              browser: args.browser ?? "Brave Browser",
            }),
          },
        ],
      };
    });

    const hashSearch = await tryFastIncuPlan("search bitcoin hashtag on x in brave");
    expect(hashSearch.matched).toBe(true);
    expect(hashSearch.ok).toBe(true);
    expect(calls[0]).toEqual({
      tool: "open_url",
      args: { site: "x", query: "#bitcoin", browser: "Brave Browser" },
    });
    expect(hashSearch.reply).toContain("#bitcoin");

    // Pre-filled X compose intent URL (never blank compose/post)
    const { prepareSocialBrowserPost } = await import("./incuClient");
    const emptyRes = await prepareSocialBrowserPost({ platform: "x", text: "   ", browser: "Brave Browser" });
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.detail).toContain("blank");

    const postRes = await prepareSocialBrowserPost({
      platform: "x",
      text: "Shipping Watchman local AI desktop control bitcoin hashtag",
      browser: "Brave Browser",
    });
    expect(postRes.ok).toBe(true);
    expect(calls.at(-1)).toEqual({
      tool: "open_url",
      args: {
        site: "x_post",
        query: "Shipping Watchman local AI desktop control #bitcoin",
        browser: "Brave Browser",
      },
    });

    // Unverified Brave navigation must NEVER claim success
    verifyNav = false;
    const failedNav = await tryFastIncuPlan("open x.com in brave");
    expect(failedNav.matched).toBe(true);
    expect(failedNav.ok).toBe(false);
    expect(failedNav.reply).toContain("brave://newtab/");
  });

  it("closes Chrome/any app windows via close_window/quit_app and parses X/Twitter & social variants cleanly", async () => {
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    setIncuTestDriver(async (tool, args) => {
      calls.push({ tool, args });
      return {
        ok: true,
        content: [{ type: "text", text: JSON.stringify({ ok: true, verified: true, active_url: "https://x.com/home" }) }],
      };
    });

    // Closing Chrome window & quitting apps works even when the undo stack is empty
    const closeWin = await tryFastIncuPlan("close chrome window");
    expect(closeWin.matched).toBe(true);
    expect(closeWin.ok).toBe(true);
    expect(calls[0]).toEqual({ tool: "close_window", args: { app: "Google Chrome" } });

    const closeAllWin = await tryFastIncuPlan("close all chrome windows");
    expect(closeAllWin.matched).toBe(true);
    expect(calls[1]).toEqual({ tool: "close_window", args: { app: "Google Chrome", all: true } });

    const quitChrome = await tryFastIncuPlan("quit chrome");
    expect(quitChrome.matched).toBe(true);
    expect(calls[2]).toEqual({ tool: "quit_app", args: { name: "Google Chrome" } });

    const closeSpotify = await tryFastIncuPlan("close spotify");
    expect(closeSpotify.matched).toBe(true);
    expect(calls[3]).toEqual({ tool: "quit_app", args: { name: "Spotify" } });

    // Misparsed/accented Chrome window + X.com / Twitter variants
    const onlyX = await tryFastIncuPlan("open chrome window and only x.com");
    expect(onlyX.matched).toBe(true);
    expect(onlyX.ok).toBe(true);
    expect(calls[4]).toEqual({
      tool: "open_url",
      args: { site: "x", browser: "Google Chrome", new_window: true },
    });

    const accentedX = await tryFastIncuPlan("open chore windo and only x dot com");
    expect(accentedX.matched).toBe(true);
    expect(calls[5]).toEqual({
      tool: "open_url",
      args: { site: "x", browser: "Google Chrome", new_window: true },
    });

    const chromeAndX = await tryFastIncuPlan("open chrome window and x");
    expect(chromeAndX.matched).toBe(true);
    expect(calls[6]).toEqual({
      tool: "open_url",
      args: { site: "x", browser: "Google Chrome" },
    });

    const typoTwitter = await tryFastIncuPlan("open chrome and twtter");
    expect(typoTwitter.matched).toBe(true);
    expect(calls[7]).toEqual({
      tool: "open_url",
      args: { site: "x", browser: "Google Chrome" },
    });

    const bsky = await tryFastIncuPlan("open bluesky in chrome");
    expect(bsky.matched).toBe(true);
    expect(calls[8]).toEqual({
      tool: "open_url",
      args: { site: "bluesky", browser: "Google Chrome" },
    });

    // Surgical single-site tab close (NEVER quits the whole browser)
    const closeXInBrave = await tryFastIncuPlan("close x.com in brve");
    expect(closeXInBrave.matched).toBe(true);
    expect(closeXInBrave.ok).toBe(true);
    expect(calls[9]).toEqual({
      tool: "web_action",
      args: { action: "close_tab", browser: "Brave Browser", match: "x.com" },
    });

    // Social platform compose normalization across aliases
    const { resolveSocialComposeTarget } = await import("./incuClient");
    expect(resolveSocialComposeTarget("x.com").site).toBe("x_post");
    expect(resolveSocialComposeTarget("twitter.com").site).toBe("x_post");
    expect(resolveSocialComposeTarget("X (Twitter)").site).toBe("x_post");
    expect(resolveSocialComposeTarget("twtter").site).toBe("x_post");
    expect(resolveSocialComposeTarget("ig").site).toBe("instagram");
    expect(resolveSocialComposeTarget("fb.com").site).toBe("facebook");
    expect(resolveSocialComposeTarget("linkedin.com").site).toBe("linkedin_post");
    expect(resolveSocialComposeTarget("threads.net").site).toBe("threads_post");
    expect(resolveSocialComposeTarget("bsky.app").site).toBe("bluesky_post");
  });
});
