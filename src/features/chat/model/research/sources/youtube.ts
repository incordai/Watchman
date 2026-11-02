import { hostOf, obj, arr } from "../fetcher";
import { cleanText, count, TEXT_CHARS, TITLE_CHARS } from "../text";
import type { ResearchItem, SourceAdapter } from "../types";
import { inWindow, relativeDate } from "../window";
import { countWord, log1p, logScale } from "./rating";
import { captionTranscript, TRANSCRIPT_SHOWN, TRANSCRIPT_SLOTS, type Transcriber } from "./youtubeTranscript";

/*
 * YouTube without a key: the results page, filtered by upload date, carries
 * its videos as JSON (`ytInitialData`); each `videoRenderer` there has the
 * title, channel, views, a description snippet and a relative age ("2w ago").
 * Enrichment turns the best videos into text through a `Transcriber`
 * (youtubeTranscript.ts: captions today; an audio path could take its place).
 * One `SourceAdapter` (types.ts) run by pipeline.ts.
 */

/** YouTube's upload-date filters (`sp`): this week, this month, this year. */
const UPLOAD_FILTER = { week: "EgIIAw==", month: "EgIIBA==", year: "EgIIBQ==" } as const;
/** Views run from ~1k (barely seen) to ~1M (very high). */
const VIEW_FLOOR = Math.log1p(1_000);
const VIEW_REF = Math.log1p(1_000_000);
const QUALITY = 0.8;

export function youtubeSearchUrl(query: string, days: number): string {
  const sp = days <= 7 ? UPLOAD_FILTER.week : days <= 31 ? UPLOAD_FILTER.month : UPLOAD_FILTER.year;
  return `https://www.youtube.com/results?${new URLSearchParams({ search_query: query, sp })}`;
}

/**
 * Each `"videoRenderer":{…}` object in the page, parsed on its own: the page
 * may be cut at the reader's size limit, which would break parsing the whole
 * `ytInitialData`, but leaves every complete video before the cut readable.
 */
export function videoRenderers(html: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const key = '"videoRenderer":';
  for (let at = html.indexOf(key); at >= 0; at = html.indexOf(key, at + key.length)) {
    const start = at + key.length;
    const end = objectEnd(html, start);
    if (end < 0) break;
    try {
      found.push(obj(JSON.parse(html.slice(start, end))));
    } catch {
      // A malformed object is skipped; the next one may still parse.
    }
  }
  return found;
}

/** Where the JSON object starting at `start` ends (exclusive), or -1 when it is cut off. */
function objectEnd(text: string, start: number): number {
  if (text[start] !== "{") return -1;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

function runsText(raw: unknown): string {
  const value = obj(raw);
  if (typeof value.simpleText === "string") return value.simpleText;
  return arr(value.runs)
    .map((run) => String(obj(run).text ?? ""))
    .join("");
}

/** Videos from one results page, inside the window only, each once. */
export function parseYouTube(html: string, query: string, now: number, days: number): ResearchItem[] {
  if (!html.includes("ytInitialData")) throw new Error("youtube.com answered without its results data");
  const items: ResearchItem[] = [];
  const seen = new Set<string>();
  for (const video of videoRenderers(html)) {
    const id = typeof video.videoId === "string" && /^[\w-]{11}$/.test(video.videoId) ? video.videoId : null;
    const title = cleanText(runsText(video.title), TITLE_CHARS);
    const date = relativeDate(runsText(video.publishedTimeText), now);
    if (!id || seen.has(id) || !title || !inWindow(date, now, days)) continue;
    seen.add(id);
    const snippet =
      runsText(video.descriptionSnippet) || runsText(obj(arr(video.detailedMetadataSnippets)[0]).snippetText);
    const views = count(/[\d,]+/.exec(runsText(video.viewCountText))?.[0]);
    const channel = cleanText(runsText(video.ownerText), 80);
    items.push({
      source: "youtube",
      url: `https://www.youtube.com/watch?v=${id}`,
      title,
      text: cleanText(snippet, TEXT_CHARS),
      date,
      engagement: { views },
      audience: views === undefined ? null : logScale(log1p(views), VIEW_REF, VIEW_FLOOR),
      quality: QUALITY,
      thread: false,
      stats: countWord(views, "views"),
      where: channel || undefined,
      native: id,
      query,
      rank: items.length,
    });
  }
  return items;
}

/** The YouTube adapter, turning videos into text with `transcribe` (captions by default). */
export function youtubeAdapter(transcribe: Transcriber = captionTranscript): SourceAdapter {
  return {
    id: "youtube",
    followUps: false,
    async search(query, ctx) {
      const url = youtubeSearchUrl(query, ctx.sinceDays);
      const html = await ctx.fetchRaw(url, ctx.signal);
      if (!html.trim()) throw new Error(`${hostOf(url)} answered with nothing`);
      return parseYouTube(html, query, ctx.now, ctx.sinceDays).slice(0, ctx.limit);
    },
    identity(url) {
      const m = /^https?:\/\/(?:(?:www|m)\.)?(?:youtube\.com\/watch\?(?:.*&)?v=|youtu\.be\/)([\w-]{11})/.exec(url);
      return m ? `youtube.com/watch?v=${m[1]}` : null;
    },
    enrichSlots: TRANSCRIPT_SLOTS,
    /** The videos' words; a video without readable captions is kept as found, and counted in the note. */
    async enrich(items, ctx) {
      const missing: string[] = [];
      const read = await Promise.all(
        items.map(async (item) => {
          const got = await transcribe(item.native ?? "", ctx.fetchRaw, ctx.signal).catch((e: unknown) => ({
            missing: e instanceof Error ? e.message : String(e),
          }));
          if ("missing" in got) {
            missing.push(got.missing);
            return item;
          }
          const transcript = got.text.length > TRANSCRIPT_SHOWN ? `${got.text.slice(0, TRANSCRIPT_SHOWN - 1)}…` : got.text;
          return { ...item, extras: [...(item.extras ?? []), { label: "Transcript (opening)", lines: [transcript] }] };
        }),
      );
      const note = missing.length
        ? `YouTube transcripts: ${missing.length} of ${items.length} videos skipped (${[...new Set(missing)].join("; ")})`
        : undefined;
      return { items: read, note };
    },
  };
}
