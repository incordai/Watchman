import { COMMENT_CHARS, cleanText } from "../text";

/*
 * Reddit comment enrichment, for the Reddit adapter (reddit.ts `enrich`): a
 * thread's best comments, read from the server-rendered comment fragment
 * Reddit's site loads (`/svc/shreddit/comments/r/<sub>/t3_<id>`; the thread
 * `.json` answers 403 keyless). Only a few threads per run get it
 * (`ENRICH_SLOTS`), handed over by pipeline.ts on-entity first, then most
 * discussed.
 */

export type Comment = { text: string; score: number };

/** Threads whose comments are read, by depth. */
export const ENRICH_SLOTS = { quick: 3, default: 5, deep: 8 } as const;
/** Comments kept per thread. */
export const COMMENTS_SHOWN = 3;
/** A comment shorter than this says nothing ("this", "+1"). */
const MIN_COMMENT_CHARS = 12;

export function redditCommentsUrl(subreddit: string, postId: string): string | null {
  if (!/^[A-Za-z0-9_]{2,32}$/.test(subreddit) || !/^[a-z0-9]+$/i.test(postId)) return null;
  return `https://www.reddit.com/svc/shreddit/comments/r/${subreddit}/t3_${postId}`;
}

const COMMENT_TAG = /<shreddit-comment\s[^>]*>/g;
const attr = (name: string) => new RegExp(`\\s${name}="([^"]*)"`);

/** The fragment's comments, best score first, with text. */
export function parseRedditComments(html: string): Comment[] {
  const comments: Comment[] = [];
  for (const match of html.matchAll(COMMENT_TAG)) {
    const tag = match[0];
    const thing = attr("thingId").exec(tag)?.[1];
    const score = Number(attr("score").exec(tag)?.[1]);
    if (!thing || !/^t1_[a-z0-9]+$/i.test(thing)) continue;
    const start = html.indexOf(`id="${thing}-comment-rtjson-content"`);
    if (start < 0) continue;
    const open = html.indexOf(">", start);
    const close = html.slice(open).search(/<\/div>\s*<\/div>/);
    if (open < 0 || close < 0) continue;
    const text = cleanText(html.slice(open + 1, open + close), COMMENT_CHARS);
    if (text.length < MIN_COMMENT_CHARS) continue;
    comments.push({ text, score: Number.isFinite(score) ? score : 0 });
  }
  return comments.sort((a, b) => b.score - a.score);
}
