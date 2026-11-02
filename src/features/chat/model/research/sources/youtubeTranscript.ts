import { arr, obj } from "../fetcher";
import { cleanText, decodeEntities, safeUrl } from "../text";
import type { RawFetcher } from "../types";

/*
 * A video's words, as text: its caption track (uploaded, else YouTube's
 * automatic one), read through the same fetch path as every source (no
 * yt-dlp, no other tool), timestamps dropped and size capped. `Transcriber`
 * is the one step the YouTube adapter (youtube.ts `enrich`) calls for it, so
 * a later path (audio to text) can fill the same slot without touching the
 * adapter's search.
 *
 * Seen live on 2026-11-02: a watch page names its caption tracks, but each
 * track's address answered with an empty body to a client without YouTube's
 * proof-of-origin token, so in practice videos are skipped and named as
 * having no readable captions; the parsing below takes effect wherever a
 * track does answer.
 */

/** A transcript is cut here when read… */
export const TRANSCRIPT_CHARS = 1_500;
/** …and here when shown in a finding. */
export const TRANSCRIPT_SHOWN = 800;
/** Videos whose captions are read, by depth. */
export const TRANSCRIPT_SLOTS = { quick: 2, default: 3, deep: 5 } as const;

/** One video's transcript, or why there is none. */
export type Transcript = { text: string } | { missing: string };
export type Transcriber = (videoId: string, fetchRaw: RawFetcher, signal?: AbortSignal) => Promise<Transcript>;

type Track = { url: string; lang: string; auto: boolean };

/** The caption tracks a watch page names: uploaded English first, then automatic English, then the rest. */
export function captionTracks(page: string): Track[] {
  const key = '"captionTracks":';
  const at = page.indexOf(key);
  if (at < 0) return [];
  const end = page.indexOf("]", at);
  let list: unknown;
  try {
    list = JSON.parse(page.slice(at + key.length, end + 1));
  } catch {
    return [];
  }
  const tracks = arr(list)
    .map(obj)
    .map((t) => ({
      url: safeUrl(t.baseUrl, "https://www.youtube.com") ?? "",
      lang: String(t.languageCode ?? ""),
      auto: t.kind === "asr",
    }))
    .filter((t) => t.url.startsWith("https://www.youtube.com/api/timedtext"));
  const rank = (t: Track) => (t.lang.startsWith("en") ? 0 : 2) + (t.auto ? 1 : 0);
  return tracks.sort((a, b) => rank(a) - rank(b));
}

/** Plain text from a caption body: YouTube's JSON (`fmt=json3`) or its XML (`<text start=…>`). */
export function captionText(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("{")) {
    try {
      return cleanText(
        arr(obj(JSON.parse(trimmed)).events)
          .flatMap((event) => arr(obj(event).segs).map((seg) => String(obj(seg).utf8 ?? "")))
          .join(""),
        TRANSCRIPT_CHARS,
      );
    } catch {
      return "";
    }
  }
  const lines = [...trimmed.matchAll(/<(?:text|p)\b[^>]*>([\s\S]*?)<\/(?:text|p)>/g)].map((m) => decodeEntities(m[1]!));
  return cleanText(lines.join(" "), TRANSCRIPT_CHARS);
}

/** The default transcriber: the watch page's best caption track, as text. */
export const captionTranscript: Transcriber = async (videoId, fetchRaw, signal) => {
  if (!/^[\w-]{11}$/.test(videoId)) return { missing: "not a video id" };
  const tracks = captionTracks(await fetchRaw(`https://www.youtube.com/watch?v=${videoId}`, signal));
  if (!tracks.length) return { missing: "no captions" };
  const track = tracks[0]!;
  const text = captionText(await fetchRaw(`${track.url}&fmt=json3`, signal));
  return text ? { text } : { missing: "captions not readable without YouTube's token" };
};
