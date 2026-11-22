// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * THE INCORD X RESULTS (the owner, 2026-11-22): one search answer, for a person and for an AI alike. The Human tab draws it
 * (`ui/IncordSearchResults.tsx`); the AI tab shows this very object as JSON, so an agent reads exactly what a person sees.
 *   - `results`: the web results, each a title, its address and a short text; opened, its summary of what the page actually
 *     says (a news summary for news), and its comments, conclusion and questions answered (why, what, how...).
 *   - `social`: the same search on the social sites (X, YouTube, Facebook, LinkedIn, Reddit), each with its posts and their
 *     comments, opened in a slider.
 * Real results come from Watchman's web reader (`src-tauri/src/web_reader.rs` web_search, web_page_text) and the social
 * search; until that is wired, `demoResults` gives the page something true-shaped to show, marked as a demo.
 */

export type ResultKind = "web" | "news" | "docs" | "video";

export type QuestionAnswer = { question: string; answer: string };

export type WebResult = {
  id: string;
  kind: ResultKind;
  title: string;
  url: string;
  /** The site's name as people know it ("NVIDIA", "Wikipedia"). */
  site: string;
  /** The page's own description: one or two lines. */
  snippet: string;
  /** What the page actually says, read and summarised: a few sentences. */
  summary: string;
  /** What readers said about it, when it has comments. */
  comments: { author: string; text: string }[];
  conclusion: string;
  questions: QuestionAnswer[];
  /** When the page was published or last changed, as it says it (news). */
  date?: string;
};

export type SocialSite = "x" | "youtube" | "facebook" | "linkedin" | "reddit";

export type SocialPost = {
  id: string;
  author: string;
  text: string;
  /** "2h", "3d": how long ago. */
  age: string;
  /** Likes, views, upvotes: as the site counts it. */
  reach: string;
  /** Its comments; `likes` ranks them, and the slider shows only the top ones (`TOP_COMMENTS`). */
  comments: { author: string; text: string; likes?: number }[];
};

/** How many of a post's comments the social slider shows: the most liked (the owner, 2026-11-22: "only top comments"). */
export const TOP_COMMENTS = 3;

/** A post's top comments, most liked first (a comment with no count ranks after those with one, in its own order). */
export function topComments<T extends { likes?: number }>(comments: readonly T[], n = TOP_COMMENTS): T[] {
  return comments
    .map((c, i) => ({ c, i }))
    .sort((a, b) => (b.c.likes ?? -1) - (a.c.likes ?? -1) || a.i - b.i)
    .slice(0, n)
    .map(({ c }) => c);
}

export type SocialResult = {
  site: SocialSite;
  /** The site's name, shown on the card. */
  name: string;
  title: string;
  url: string;
  description: string;
  posts: SocialPost[];
};

export type SearchAnswer = {
  query: string;
  category: string;
  /** True for the demo set, so neither a person nor an AI takes it for a live answer. */
  demo: boolean;
  results: WebResult[];
  social: SocialResult[];
};

/**
 * A demo answer for `query` (the owner, 2026-11-22: "add some demo content, like for NVIDIA"): the shape of a real one,
 * marked `demo: true`, with general facts only, never figures or news presented as current.
 */
/** How many demo results in all, so a page of 20 and two "Show more" steps can be seen. */
const DEMO_RESULT_COUNT = 46;

/** Plain demo pages after the hand-written ones: generic, at the reserved example.com, never presented as real. */
function moreDemoResults(q: string, from: number): WebResult[] {
  const topics = ["guide", "overview", "tutorial", "comparison", "history", "glossary", "FAQ", "case study", "benchmarks", "forum thread"];
  return Array.from({ length: DEMO_RESULT_COUNT - from }, (_, k) => {
    const n = from + k + 1;
    const topic = topics[k % topics.length]!;
    return {
      id: `r${n}`,
      kind: "web" as const,
      title: `${q}: ${topic} (demo result ${n})`,
      url: `https://example.com/${encodeURIComponent(q)}/${topic.replace(/\s+/g, "-").toLowerCase()}-${n}`,
      site: "Example",
      snippet: `A demo ${topic} page about ${q}, there to show how a long list of results reads and pages.`,
      summary: `Demo summary of a ${topic} page about ${q}. Real results show what the page itself says.`,
      comments: [],
      conclusion: `A demo ${topic}; real results replace it.`,
      questions: [{ question: "Is this real?", answer: "No, it is a demo result." }],
    };
  });
}

export function demoResults(query: string, category = "general"): SearchAnswer {
  const q = query.trim() || "nvidia";
  const answer: SearchAnswer = {
    query: q,
    category,
    demo: true,
    results: [
      {
        id: "r1",
        kind: "web",
        title: "NVIDIA: World leader in AI computing",
        url: "https://nvidia.example/",
        site: "NVIDIA",
        snippet: "NVIDIA designs GPUs, systems and software for gaming, data centres, AI and professional visualisation.",
        summary:
          "NVIDIA's own site. It presents the company's products by area: GeForce graphics cards for gaming, data-centre GPUs and networking for AI training and inference, the CUDA software platform developers build on, and platforms for robotics and self-driving cars.",
        comments: [],
        conclusion: "The official starting point: products, developer tools and company news, straight from NVIDIA.",
        questions: [
          { question: "What is it?", answer: "The company's official website." },
          { question: "Why read it?", answer: "Product details and announcements come here first." },
        ],
      },
      {
        id: "r2",
        kind: "docs",
        title: "Nvidia - Wikipedia",
        url: "https://wikipedia.example/wiki/Nvidia",
        site: "Wikipedia",
        snippet: "Nvidia Corporation is an American technology company headquartered in Santa Clara, California, founded in 1993.",
        summary:
          "An encyclopedia article on the company: founded in 1993 by Jensen Huang, Chris Malachowsky and Curtis Priem, it began with graphics chips for PCs, introduced the GPU name with the GeForce 256, and grew into a major supplier of hardware and software for AI and high-performance computing.",
        comments: [],
        conclusion: "A neutral overview of NVIDIA's history, products and business, with sources to follow.",
        questions: [
          { question: "When was it founded?", answer: "In 1993." },
          { question: "Who founded it?", answer: "Jensen Huang, Chris Malachowsky and Curtis Priem." },
          { question: "Where is it based?", answer: "Santa Clara, California." },
        ],
      },
      {
        id: "r3",
        kind: "news",
        title: "What a GPU does, and why AI runs on it",
        url: "https://example.com/news/what-a-gpu-does",
        site: "Example News",
        snippet: "Graphics processors do thousands of small calculations at once, which is what training neural networks needs.",
        summary:
          "NEWS SUMMARY (demo): an explainer on why AI training moved from CPUs to GPUs. A CPU runs a few complex tasks quickly; a GPU runs thousands of simple ones in parallel. Training a neural network is mostly large matrix multiplication, which splits into exactly that kind of parallel work.",
        comments: [
          { author: "dev_kai", text: "Clear explanation of parallelism. The matrix example helped." },
          { author: "mlstudent", text: "Would have liked a section on memory bandwidth too." },
        ],
        conclusion: "GPUs suit AI because the maths splits into many small, identical calculations done at once.",
        questions: [
          { question: "Why GPUs for AI?", answer: "Neural networks are mostly parallel matrix maths, which GPUs do well." },
          { question: "What is the difference from a CPU?", answer: "A CPU has few strong cores; a GPU has thousands of simple ones." },
        ],
        date: "Demo article",
      },
      {
        id: "r4",
        kind: "docs",
        title: "CUDA Toolkit - NVIDIA Developer",
        url: "https://developer.nvidia.example/cuda-toolkit",
        site: "NVIDIA Developer",
        snippet: "The CUDA Toolkit provides a development environment for creating GPU-accelerated applications.",
        summary:
          "The download and documentation page for CUDA, NVIDIA's platform for running general-purpose code on its GPUs: a compiler, libraries for maths, deep learning and image processing, debugging and profiling tools, and guides.",
        comments: [],
        conclusion: "Where developers start when they want their own code to run on an NVIDIA GPU.",
        questions: [
          { question: "What is CUDA?", answer: "NVIDIA's platform and tools for programming its GPUs." },
          { question: "Who is it for?", answer: "Developers writing GPU-accelerated software." },
        ],
      },
      {
        id: "r5",
        kind: "video",
        title: "How GPUs work, explained",
        url: "https://youtube.example/results?search_query=how+gpus+work",
        site: "YouTube",
        snippet: "Video explainers on GPU architecture: cores, memory and how a frame or a model is computed.",
        summary: "A search of video explainers on how GPUs are built and why they are fast at graphics and AI.",
        comments: [],
        conclusion: "Good for a visual introduction before reading the documentation.",
        questions: [{ question: "Why watch?", answer: "Diagrams and animations make the architecture easier to follow." }],
      },
    ],
    social: [
      {
        site: "x",
        name: "X",
        title: `Posts about ${q} on X`,
        url: `https://x.example/search?q=${encodeURIComponent(q)}`,
        description: "What people post right now: launches, opinions and reactions.",
        posts: [
          { id: "x1", author: "@gpu_watch", text: "Benchmarks for the new cards are in. Efficiency is the story this time.", age: "2h", reach: "1.2k likes", comments: [{ author: "@pcbuilder", text: "Waiting for the mid-range ones." }] },
          { id: "x2", author: "@ai_daily", text: "Most AI training still runs on GPUs. Here is why parallel maths matters.", age: "5h", reach: "860 likes", comments: [] },
        ],
      },
      {
        site: "youtube",
        name: "YouTube",
        title: `${q} videos`,
        url: `https://youtube.example/results?search_query=${encodeURIComponent(q)}`,
        description: "Reviews, explainers and keynotes.",
        posts: [
          { id: "y1", author: "Tech Explained", text: "How a GPU really works, in 12 minutes", age: "3d", reach: "240k views", comments: [{ author: "viewer21", text: "Best explanation I've seen." }] },
        ],
      },
      {
        site: "reddit",
        name: "Reddit",
        title: `r/hardware: ${q}`,
        url: `https://reddit.example/search/?q=${encodeURIComponent(q)}`,
        description: "Long discussions, buying advice and benchmarks from the community.",
        posts: [
          { id: "rd1", author: "u/benchmarker", text: "Measured power use across three generations: results inside.", age: "1d", reach: "3.4k upvotes", comments: [
          { author: "u/quietfan", text: "Undervolting numbers would be great.", likes: 212 },
          { author: "u/benchmarker", text: "Coming in the follow-up.", likes: 140 },
          { author: "u/fanless", text: "Which driver version was this on?", likes: 18 },
          { author: "u/coolerguy", text: "Great work, saved.", likes: 402 },
          { author: "u/lurker", text: "Interesting.", likes: 3 },
        ] },
        ],
      },
      {
        site: "linkedin",
        name: "LinkedIn",
        title: `${q} on LinkedIn`,
        url: `https://linkedin.example/search/results/all/?keywords=${encodeURIComponent(q)}`,
        description: "Company updates, hiring and industry commentary.",
        posts: [{ id: "l1", author: "Industry analyst", text: "Why AI infrastructure spending keeps rising, and what it means for teams.", age: "2d", reach: "512 reactions", comments: [] }],
      },
      {
        site: "facebook",
        name: "Facebook",
        title: `${q} on Facebook`,
        url: `https://facebook.example/search/top?q=${encodeURIComponent(q)}`,
        description: "Pages, groups and community posts.",
        posts: [{ id: "f1", author: "PC Gaming Group", text: "Show your builds! Which card are you running?", age: "6h", reach: "320 reactions", comments: [{ author: "Sam", text: "Still on my old card, works fine." }] }],
      },
    ],
  };
  answer.results.push(...moreDemoResults(q, answer.results.length));
  return answer;
}
