import { arr, obj } from "../fetcher";
import { rows, type ResearchRow } from "../lookupRow";
import { cleanText } from "../text";

/*
 * Code and models for `watchman app research` (agentResearch.ts): GitHub
 * repository search and Hugging Face's model list. Each is an address builder
 * and a parser of the answer; src-tauri/src/research_api.rs makes the request,
 * with the owner's GitHub sign-in when there is one (30 searches a minute
 * instead of 10). Answers as read live on 2026-11-15:
 *   GitHub  `{ total_count, items: [{ full_name, html_url, description,
 *           stargazers_count, pushed_at, license: { spdx_id } }] }`, or
 *           `{ message }` when refused.
 *   HF      `[{ id, likes, downloads, tags: ["license:mit", ...],
 *           pipeline_tag, library_name, createdAt }]`, or `{ error }`.
 */

export function githubReposUrl(query: string, limit: number): string {
  return `https://api.github.com/search/repositories?${new URLSearchParams({ q: query, per_page: String(limit) })}`;
}

export function parseGithubRepos(json: unknown, limit: number): ResearchRow[] {
  const answer = obj(json);
  if (typeof answer.message === "string" && !Array.isArray(answer.items)) {
    throw new Error(`GitHub: ${cleanText(answer.message, 160)}`);
  }
  return rows(
    arr(answer.items).map((raw) => {
      const repo = obj(raw);
      const url = typeof repo.html_url === "string" && repo.html_url.startsWith("https://github.com/") ? repo.html_url : null;
      const spdx = obj(repo.license).spdx_id;
      return {
        title: repo.full_name,
        url,
        summary: repo.description,
        date: repo.pushed_at,
        stars: repo.stargazers_count,
        licence: spdx === "NOASSERTION" ? "other (see the repository)" : spdx,
      };
    }),
    limit,
  );
}

/** A model's id as the Hub writes it: `owner/name` or `name`. */
const MODEL_ID = /^[A-Za-z0-9][\w.-]*(\/[\w.-]+)?$/;

export function hfModelsUrl(query: string, limit: number): string {
  const params = new URLSearchParams({ search: query, limit: String(limit), sort: "downloads", direction: "-1" });
  return `https://huggingface.co/api/models?${params}`;
}

export function parseHfModels(json: unknown, limit: number): ResearchRow[] {
  if (!Array.isArray(json)) {
    const why = obj(json).error;
    throw new Error(`Hugging Face: ${typeof why === "string" ? cleanText(why, 160) : "did not answer with a model list"}`);
  }
  return rows(
    json.map((raw) => {
      const model = obj(raw);
      const id = typeof model.id === "string" && MODEL_ID.test(model.id) ? model.id : null;
      const tags = arr(model.tags).filter((tag): tag is string => typeof tag === "string");
      const licence = tags.find((tag) => tag.startsWith("license:"))?.slice("license:".length);
      const likes = typeof model.likes === "number" ? `${model.likes} likes` : "";
      return {
        title: id,
        url: id ? `https://huggingface.co/${id}` : null,
        summary: [model.pipeline_tag, model.library_name, likes].filter((part) => typeof part === "string" && part).join(", "),
        date: model.lastModified ?? model.createdAt,
        downloads: model.downloads,
        licence,
      };
    }),
    limit,
  );
}
