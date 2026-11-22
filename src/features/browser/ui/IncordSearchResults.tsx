// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { demoMarket, type MarketData } from "../model/marketData";
import { SEARCH_CATEGORIES, categoryColor } from "../model/searchHome";
import { TOP_COMMENTS, topComments, type SearchAnswer, type SocialResult, type WebResult } from "../model/searchResults";
import { GlassSearchBar, GlassWordmark } from "./IncordSearchHome";
import { MarketPanel } from "./MarketPanel";
import "./incordSearchHome.css";
import "./incordSearchResults.css";

/*
 * THE INCORD X RESULTS PAGE (the owner, 2026-11-22): a search for people and for AI alike, on the app's transparent
 * background.
 *   - Two tabs on top, Human and AI. AI shows the whole answer as JSON, exactly what the Human tab draws.
 *   - Human: the web results down the left like a search engine's (the site's badge, its name and address, the title as a
 *     link, a short text), each with an expand control on its right that opens what the page actually says (a news summary
 *     for news) and, as tabs, its comments, its conclusion and the questions it answers (why, what, ...).
 *   - The social sites down the right (X, YouTube, Reddit, LinkedIn, Facebook) the same way: title, description, and a
 *     slider that opens with the posts and their comments.
 *   - A Finance search has the market panel on top (`MarketPanel.tsx`): price, RSI, MACD, sentiment.
 * The answer is `model/searchResults.ts` SearchAnswer; previewed by dev/search-results-preview.html.
 */

type Tab = "human" | "ai";
type Detail = "summary" | "comments" | "conclusion" | "questions";

/** A site's badge: its first letter, so no other company's logo is copied into the app. */
function Badge({ name, className = "" }: { name: string; className?: string }) {
  return (
    <span className={`isr-badge ${className}`} aria-hidden="true">
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

function host(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return url;
  }
}

function ResultCard({ result }: { result: WebResult }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<Detail>("summary");
  const tabs: { id: Detail; label: string; empty: boolean }[] = [
    { id: "summary", label: result.kind === "news" ? "News summary" : "Summary", empty: false },
    { id: "comments", label: `Comments${result.comments.length ? ` ${result.comments.length}` : ""}`, empty: result.comments.length === 0 },
    { id: "conclusion", label: "Conclusion", empty: false },
    { id: "questions", label: "Q&A", empty: result.questions.length === 0 },
  ];
  return (
    <article className="isr-result" data-result={result.id} data-open={open}>
      <div className="isr-result-head">
        <div className="isr-result-main">
          <p className="isr-site">
            <Badge name={result.site} />
            <span>
              <span className="isr-site-name">{result.site}</span>
              <span className="isr-url">{host(result.url)}</span>
            </span>
            {result.kind === "news" ? <span className="isr-tag">News</span> : null}
          </p>
          <a className="isr-title" href={result.url}>
            {result.title}
          </a>
          <p className="isr-snippet">{result.snippet}</p>
        </div>
        <button
          type="button"
          className="btn btn-xs btn-icon isr-expand"
          aria-expanded={open}
          aria-label={open ? "Hide what this page says" : "Show what this page says"}
          data-result-expand
          onClick={() => setOpen((o) => !o)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      {open ? (
        <div className="isr-detail" data-result-detail>
          <div role="tablist" className="isr-tabs isr-tabs-small">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={detail === t.id}
                disabled={t.empty}
                className="isr-tab"
                data-detail-tab={t.id}
                onClick={() => setDetail(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div role="tabpanel" className="isr-detail-body">
            {detail === "summary" ? <p>{result.summary}</p> : null}
            {detail === "comments" ? (
              <ul className="isr-comments">
                {result.comments.map((c, i) => (
                  <li key={i}>
                    <span className="isr-author">{c.author}</span> {c.text}
                  </li>
                ))}
              </ul>
            ) : null}
            {detail === "conclusion" ? <p>{result.conclusion}</p> : null}
            {detail === "questions" ? (
              <dl className="isr-qa">
                {result.questions.map((q, i) => (
                  <div key={i}>
                    <dt>{q.question}</dt>
                    <dd>{q.answer}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        </div>
      ) : null}
    </article>
  );
}

function SocialCard({ social, onOpen }: { social: SocialResult; onOpen: () => void }) {
  return (
    <article className="isr-social" data-social={social.site}>
      <p className="isr-site">
        <Badge name={social.name} className={`isr-badge-${social.site}`} />
        <span className="isr-site-name">{social.name}</span>
      </p>
      <a className="isr-title isr-title-small" href={social.url}>
        {social.title}
      </a>
      <p className="isr-snippet">{social.description}</p>
      <button type="button" className="btn btn-xs isr-posts" onClick={onOpen} data-social-open>
        {social.posts.length} {social.posts.length === 1 ? "post" : "posts"} with comments
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </article>
  );
}

/** The slider: one social site's posts and their comments, sliding in from the right. */
function SocialSlider({ social, onClose }: { social: SocialResult; onClose: () => void }) {
  return (
    <div className="isr-slider-scrim" onClick={onClose} data-social-slider={social.site}>
      <aside className="isr-slider liquid-glass" role="dialog" aria-label={`${social.name} posts`} onClick={(e) => e.stopPropagation()}>
        <header className="isr-slider-head">
          <p className="isr-site">
            <Badge name={social.name} className={`isr-badge-${social.site}`} />
            <span className="isr-site-name">{social.title}</span>
          </p>
          <button type="button" className="btn btn-xs btn-icon isr-close" aria-label="Close" onClick={onClose}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <ul className="isr-post-list">
          {social.posts.map((p) => (
            <li key={p.id} className="isr-post">
              <p className="isr-post-meta">
                <span className="isr-author">{p.author}</span> · {p.age} · {p.reach}
              </p>
              <p className="isr-post-text">{p.text}</p>
              {p.comments.length ? (
                // ONLY THE TOP COMMENTS (the owner, 2026-11-22): the most liked few, and how many more are on the site.
                <ul className="isr-comments" data-top-comments>
                  {topComments(p.comments).map((c, i) => (
                    <li key={i}>
                      <span className="isr-author">{c.author}</span> {c.text}
                      {c.likes !== undefined ? <span className="isr-likes"> · {c.likes} likes</span> : null}
                    </li>
                  ))}
                  {p.comments.length > TOP_COMMENTS ? (
                    <li className="isr-none">
                      {p.comments.length - TOP_COMMENTS} more comments on {social.name}
                    </li>
                  ) : null}
                </ul>
              ) : (
                <p className="isr-none">No comments yet.</p>
              )}
            </li>
          ))}
        </ul>
        <a className="isr-more" href={social.url}>
          See more on {social.name}
        </a>
      </aside>
    </div>
  );
}

/** The results page for `answer`; a Finance answer may bring its `market` (a demo one is made when none is given). */
/** How many web results a page shows before "Show more". */
export const PAGE_SIZE = 20;

export function IncordSearchResults({
  answer,
  market,
  onSearch,
  onAsk,
  onCategory,
}: {
  answer: SearchAnswer;
  market?: MarketData;
  /** The words typed in the top search bar and sent with Enter: a new search. */
  onSearch?: (words: string) => void;
  /** The AI sparkle in the bar: the words go to the AI chat. */
  onAsk?: (words: string) => void;
  /** A main category picked on top: the page searches again in it. */
  onCategory?: (category: string) => void;
}) {
  const [tab, setTab] = useState<Tab>("human");
  const [slider, setSlider] = useState<SocialResult | null>(null);
  // THE MAIN CATEGORIES ON TOP, like a search engine's (the owner, 2026-11-22): the answer's own first; another one picked
  // here is told to the page (`onCategory`) and shown at once (the market panel for Finance).
  const [category, setCategory] = useState(answer.category);
  useEffect(() => setCategory(answer.category), [answer.category]);
  // 20 RESULTS A PAGE, then "Show more" for the next 20 (the owner, 2026-11-22).
  const [shown, setShown] = useState(PAGE_SIZE);
  useEffect(() => setShown(PAGE_SIZE), [answer]);
  const finance = category === "finance";
  const shownMarket = useMemo(() => (finance ? market ?? demoMarket() : undefined), [finance, market]);
  const asJson = useMemo(
    () => JSON.stringify({ ...answer, category, ...(shownMarket ? { market: shownMarket } : {}) }, null, 2),
    [answer, category, shownMarket],
  );
  // The AI tab's left column: the answer without its social sites, which have their own column on the right.
  const webJson = useMemo(() => {
    const { social: _social, ...web } = JSON.parse(asJson) as Record<string, unknown>;
    return JSON.stringify(web, null, 2);
  }, [asJson]);
  const [copied, setCopied] = useState(false);
  const pick = (id: string) => {
    setCategory(id);
    onCategory?.(id);
  };
  return (
    // The slider sits beside the scrolling page, not inside it, so it covers the view wherever the page is scrolled to.
    <div className="isr-shell" style={{ "--ixs-reflect": categoryColor(category) } as CSSProperties} data-search-results>
      <div className="ixs-page isr-page">
      <div className="isr-frame">
        {/* THE SEARCH BAR ON TOP, like a search engine's results page: a small INCORD X mark, the glass search bar holding the
            query (its edge in the category's colour, with its mic and AI sparkle), and the Human / AI switch on the right. */}
        <header className="isr-top" data-results-top>
          <div className="isr-mark" aria-hidden={false}>
            <GlassWordmark solid />
          </div>
          <div className="isr-bar">
            <GlassSearchBar initial={answer.query} compact onSubmit={(words) => onSearch?.(words)} onAsk={onAsk} />
            {answer.demo ? <span className="isr-demo">Demo</span> : null}
          </div>
          <div role="tablist" aria-label="Who reads the results" className="isr-switch">
            {(["human", "ai"] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                className="btn isr-switch-btn"
                data-results-tab={t}
                onClick={() => setTab(t)}
              >
                {t === "human" ? (
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="12" cy="8" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
                    <path d="M5 20c.8-3.6 3.6-5.6 7-5.6s6.2 2 7 5.6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 2.5c.6 4.9 3.7 8 8.6 8.6-4.9.6-8 3.7-8.6 8.6-.6-4.9-3.7-8-8.6-8.6 4.9-.6 8-3.7 8.6-8.6Z" fill="currentColor" />
                  </svg>
                )}
                {t === "human" ? "Human" : "AI"}
              </button>
            ))}
          </div>
        </header>
        <nav role="radiogroup" aria-label="What to search" className="isr-categories" data-results-categories>
          {SEARCH_CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              role="radio"
              aria-checked={category === c.id}
              data-results-category={c.id}
              className="isr-category"
              style={{ "--ixs-word-color": c.color } as CSSProperties}
              onClick={() => pick(c.id)}
            >
              {c.label}
            </button>
          ))}
        </nav>

        {/* THE PAGE NEVER MOVES (the owner, 2026-11-22): AI and Human share one layout. The JSON takes the results' own
            column, starting where the results start, and the social column on the right keeps its place. */}
        {tab === "human" && shownMarket ? <MarketPanel market={shownMarket} /> : null}
        <div className="isr-columns">
        {tab === "ai" ? (
          <section className="isr-json" data-results-json>
            <button
              type="button"
              className="btn btn-xs isr-copy"
              onClick={() => {
                void navigator.clipboard?.writeText(asJson).then(() => setCopied(true));
              }}
            >
              {copied ? "Copied" : "Copy JSON"}
            </button>
            <pre>{webJson}</pre>
          </section>
        ) : (
              <section className="isr-results" aria-label="Web results">
                {answer.results.slice(0, shown).map((r) => (
                  <ResultCard key={r.id} result={r} />
                ))}
                {shown < answer.results.length ? (
                  // Only a load icon (the owner, 2026-11-22); its name says what it does for a screen reader and the tooltip.
                  <button
                    type="button"
                    className="btn isr-more-results"
                    data-results-more
                    aria-label={`Show ${Math.min(PAGE_SIZE, answer.results.length - shown)} more results`}
                    title="Show more"
                    onClick={() => setShown((n) => n + PAGE_SIZE)}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M20 12a8 8 0 1 1-2.34-5.66" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
                      <path d="M20 4v4.5h-4.5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M12 8.5v7M8.5 12.5 12 16l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                ) : null}
              </section>
        )}
              {/* The social sites in their own column on BOTH tabs (the owner, 2026-11-22): drawn for a person, JSON for an AI.
                  Copy JSON copies the web results and the social sites together, one answer. */}
              <aside className="isr-socials" aria-label="On social media">
                <p className="isr-side-title">On social media</p>
                {tab === "ai" ? (
                  <pre className="isr-json-social" data-results-social-json>
                    {JSON.stringify(answer.social, null, 2)}
                  </pre>
                ) : (
                  answer.social.map((s) => <SocialCard key={s.site} social={s} onOpen={() => setSlider(s)} />)
                )}
              </aside>
        </div>
      </div>
      </div>
      {slider ? <SocialSlider social={slider} onClose={() => setSlider(null)} /> : null}
    </div>
  );
}
