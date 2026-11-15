import { arr, obj } from "../fetcher";
import { queryWords, rows, type ResearchRow, type RowFields } from "../lookupRow";
import { cleanText, decodeEntities } from "../text";

/*
 * Papers for `watchman app research` (agentResearch.ts): Hugging Face's daily
 * papers, Semantic Scholar, OpenAlex and arXiv. Each is an address builder and
 * a parser of the answer; src-tauri/src/research_api.rs makes the request,
 * adding the Semantic Scholar or OpenAlex key saved in Settings › Research.
 * Answers as read live on 2026-11-15:
 *   HF daily papers  `[{ paper: { id, title, summary, ai_summary, upvotes,
 *                    publishedAt }, title, summary, numComments }]`; it takes
 *                    no search words, so the day's list is matched here.
 *   Semantic Scholar `{ total, data: [{ paperId, url, title, abstract, year,
 *                    publicationDate, citationCount }] }`; keyless requests
 *                    answer 429 `{ message, code }`.
 *   OpenAlex         `{ meta, results: [{ id, doi, display_name,
 *                    publication_date, cited_by_count, primary_location: {
 *                    landing_page_url }, abstract_inverted_index }] }`.
 *   arXiv            Atom XML: `<entry>` with `<id>`, `<title>`, `<summary>`,
 *                    `<published>`, `<link rel="alternate" href>`; an error is
 *                    an entry whose id is under `/api/errors`.
 */

/** Daily papers asked for, to match the query against (the list holds a few days' papers). */
export const DAILY_PAPERS_ASKED = 100;

export function hfPapersUrl(): string {
  return `https://huggingface.co/api/daily_papers?limit=${DAILY_PAPERS_ASKED}`;
}

/** An arXiv id, as Hugging Face's papers are named. */
const ARXIV_ID = /^\d{4}\.\d{4,5}(v\d+)?$/;

/** The day's papers that share words with `query`, the most shared first, then the most upvoted. */
export function parseHfPapers(json: unknown, query: string, limit: number): ResearchRow[] {
  if (!Array.isArray(json)) throw new Error("Hugging Face did not answer with a list of papers");
  const words = queryWords(query);
  const scored = json.flatMap((raw) => {
    const entry = obj(raw);
    const paper = obj(entry.paper);
    const id = typeof paper.id === "string" && ARXIV_ID.test(paper.id) ? paper.id : null;
    const title = entry.title ?? paper.title;
    const summary = paper.ai_summary ?? entry.summary ?? paper.summary;
    const haystack = `${typeof title === "string" ? title : ""} ${typeof summary === "string" ? summary : ""}`.toLowerCase();
    const shared = words.filter((word) => haystack.includes(word)).length;
    if (!id || (words.length && !shared)) return [];
    const upvotes = typeof paper.upvotes === "number" ? paper.upvotes : 0;
    const fields: RowFields = {
      title,
      url: `https://huggingface.co/papers/${id}`,
      summary: typeof summary === "string" ? `${upvotes} upvotes. ${summary}` : `${upvotes} upvotes`,
      date: paper.publishedAt ?? entry.publishedAt,
    };
    return [{ fields, shared, upvotes }];
  });
  scored.sort((a, b) => b.shared - a.shared || b.upvotes - a.upvotes);
  return rows(
    scored.map((s) => s.fields),
    limit,
  );
}

const SCHOLAR_FIELDS = "title,url,abstract,year,publicationDate,citationCount";

export function semanticScholarUrl(query: string, limit: number): string {
  const params = new URLSearchParams({ query, limit: String(limit), fields: SCHOLAR_FIELDS });
  return `https://api.semanticscholar.org/graph/v1/paper/search?${params}`;
}

function citations(n: unknown): string {
  return typeof n === "number" ? `${n} citations. ` : "";
}

export function parseSemanticScholar(json: unknown, limit: number): ResearchRow[] {
  const answer = obj(json);
  if (!Array.isArray(answer.data)) {
    const why = typeof answer.message === "string" ? cleanText(answer.message, 160) : "did not answer with papers";
    throw new Error(`Semantic Scholar: ${why}`);
  }
  return rows(
    answer.data.map((raw) => {
      const paper = obj(raw);
      const id = typeof paper.paperId === "string" && /^[0-9a-f]{40}$/.test(paper.paperId) ? paper.paperId : null;
      return {
        title: paper.title,
        url: paper.url ?? (id ? `https://www.semanticscholar.org/paper/${id}` : null),
        summary: `${citations(paper.citationCount)}${typeof paper.abstract === "string" ? paper.abstract : ""}`,
        date: paper.publicationDate ?? (typeof paper.year === "number" ? String(paper.year) : null),
      };
    }),
    limit,
  );
}

const OPENALEX_FIELDS = "id,doi,display_name,publication_date,cited_by_count,primary_location,abstract_inverted_index";

export function openAlexUrl(query: string, limit: number): string {
  const params = new URLSearchParams({ search: query, "per-page": String(limit), select: OPENALEX_FIELDS });
  return `https://api.openalex.org/works?${params}`;
}

/**
 * The first `words` words of an abstract OpenAlex keeps as word → positions,
 * up to the first position no word holds: past a gap the words would not read
 * as a sentence.
 */
export function invertedAbstract(index: unknown, words = 60): string {
  const placed = new Map<number, string>();
  for (const [word, positions] of Object.entries(obj(index))) {
    for (const at of arr(positions)) {
      if (typeof at === "number" && Number.isInteger(at) && at >= 0 && at < words) placed.set(at, word);
    }
  }
  const text: string[] = [];
  for (let at = 0; placed.has(at); at++) text.push(placed.get(at)!);
  return text.join(" ");
}

export function parseOpenAlex(json: unknown, limit: number): ResearchRow[] {
  const answer = obj(json);
  if (!Array.isArray(answer.results)) {
    const why = answer.message ?? answer.error;
    throw new Error(`OpenAlex: ${typeof why === "string" ? cleanText(why, 160) : "did not answer with works"}`);
  }
  return rows(
    answer.results.map((raw) => {
      const work = obj(raw);
      return {
        title: work.display_name ?? work.title,
        url: work.doi ?? obj(work.primary_location).landing_page_url ?? work.id,
        summary: `${citations(work.cited_by_count)}${invertedAbstract(work.abstract_inverted_index)}`,
        date: work.publication_date,
      };
    }),
    limit,
  );
}

/** arXiv's query: every word of the question in any field. */
export function arxivUrl(query: string, limit: number): string {
  const terms = (query.match(/[\p{L}\p{N}][\p{L}\p{N}.-]*/gu) ?? []).slice(0, 8);
  const params = new URLSearchParams({
    search_query: terms.map((term) => `all:${term}`).join(" AND "),
    start: "0",
    max_results: String(limit),
    sortBy: "relevance",
    sortOrder: "descending",
  });
  return `https://export.arxiv.org/api/query?${params}`;
}

/** The text of the first `<name>` element in `xml` (no attributes read), or "". */
function element(xml: string, name: string): string {
  const found = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return found ? decodeEntities(found[1]!.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")) : "";
}

/** The `href` of the entry's `rel="alternate"` link, whatever order its attributes are in. */
function alternateLink(entry: string): string | null {
  for (const tag of entry.match(/<link\b[^>]*>/g) ?? []) {
    if (!/\brel=["']alternate["']/.test(tag)) continue;
    const href = /\bhref=["']([^"']+)["']/.exec(tag)?.[1];
    if (href) return decodeEntities(href);
  }
  return null;
}

export function parseArxiv(xml: string, limit: number): ResearchRow[] {
  if (!/<feed[\s>]/.test(xml)) throw new Error("arXiv did not answer with a feed");
  const entries = xml.match(/<entry[\s>][\s\S]*?<\/entry>/g) ?? [];
  const fields: RowFields[] = [];
  for (const entry of entries) {
    const id = element(entry, "id").trim();
    if (id.includes("/api/errors")) throw new Error(`arXiv: ${cleanText(element(entry, "summary"), 160)}`);
    fields.push({
      title: element(entry, "title"),
      url: alternateLink(entry) ?? id,
      summary: element(entry, "summary"),
      date: element(entry, "published").trim(),
    });
  }
  return rows(fields, limit);
}
