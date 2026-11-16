import { arr, obj } from "../fetcher";
import { row, rows, type ResearchRow } from "../lookupRow";
import { cleanText } from "../text";

/*
 * Packages for `watchman app research` (agentResearch.ts): crates.io and npm
 * search, and PyPI's JSON for named projects. Each is an address builder and
 * a parser of the answer; src-tauri/src/research_api.rs makes the request
 * (crates.io refuses one without a User-Agent, which it sends). Answers as
 * read live on 2026-11-15:
 *   crates.io `{ crates: [{ name, description, max_stable_version,
 *             default_version, downloads, recent_downloads, updated_at }] }`,
 *             or `{ errors: [{ detail }] }`; no licence in a search.
 *   npm       `{ objects: [{ package: { name, version, description, license,
 *             date, links: { npm } }, downloads: { monthly } }] }`.
 *   PyPI      `{ info: { name, version, summary, license, license_expression,
 *             classifiers, package_url }, urls: [{ upload_time_iso_8601 }] }`.
 */

export function cratesUrl(query: string, limit: number): string {
  return `https://crates.io/api/v1/crates?${new URLSearchParams({ q: query, per_page: String(limit) })}`;
}

/** A crate's name as crates.io allows it. */
const CRATE_NAME = /^[A-Za-z][\w-]{0,63}$/;

export function parseCrates(json: unknown, limit: number): ResearchRow[] {
  const answer = obj(json);
  if (!Array.isArray(answer.crates)) {
    const detail = obj(arr(answer.errors)[0]).detail;
    throw new Error(`crates.io: ${typeof detail === "string" ? cleanText(detail, 160) : "did not answer with crates"}`);
  }
  return rows(
    answer.crates.map((raw) => {
      const crate = obj(raw);
      const name = typeof crate.name === "string" && CRATE_NAME.test(crate.name) ? crate.name : null;
      const recent = typeof crate.recent_downloads === "number" ? ` ${crate.recent_downloads} downloads in the last 90 days.` : "";
      return {
        title: name,
        url: name ? `https://crates.io/crates/${name}` : null,
        summary: `${typeof crate.description === "string" ? crate.description.trim() : ""}${recent}`,
        date: crate.updated_at,
        downloads: crate.downloads,
        version: crate.max_stable_version ?? crate.default_version ?? crate.max_version,
      };
    }),
    limit,
  );
}

export function npmUrl(query: string, limit: number): string {
  return `https://registry.npmjs.org/-/v1/search?${new URLSearchParams({ text: query, size: String(limit) })}`;
}

/** A package's name as npm allows it, scoped or not. */
const NPM_NAME = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;

export function parseNpm(json: unknown, limit: number): ResearchRow[] {
  const answer = obj(json);
  if (!Array.isArray(answer.objects)) {
    const why = answer.error ?? answer.message;
    throw new Error(`npm: ${typeof why === "string" ? cleanText(why, 160) : "did not answer with packages"}`);
  }
  return rows(
    answer.objects.map((raw) => {
      const found = obj(raw);
      const pkg = obj(found.package);
      const name = typeof pkg.name === "string" && NPM_NAME.test(pkg.name) ? pkg.name : null;
      const page = obj(pkg.links).npm;
      return {
        title: name,
        url: typeof page === "string" && page.startsWith("https://www.npmjs.com/") ? page : name ? `https://www.npmjs.com/package/${name}` : null,
        summary: pkg.description,
        date: pkg.date,
        // Downloads in the last month, as npm's search reports them.
        downloads: obj(found.downloads).monthly,
        version: pkg.version,
        licence: pkg.license,
      };
    }),
    limit,
  );
}

/** At most this many PyPI projects per call. */
export const PYPI_NAMES_MAX = 5;
/** A project's name as PyPI allows it (PEP 508). */
const PYPI_NAME = /^[A-Za-z0-9]([A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/;

/** The projects a PyPI query names, or why it names none: exact names, separated by spaces or commas. */
export function pypiNames(query: string): string[] {
  const names = [...new Set(query.split(/[\s,]+/).filter(Boolean))];
  const bad = names.find((name) => !PYPI_NAME.test(name));
  if (bad !== undefined || !names.length) {
    throw new Error(
      `pypi looks projects up by their exact names (letters, digits, . _ -), separated by spaces: ${bad === undefined ? "none given" : `"${cleanText(bad, 60)}" is not one`}`,
    );
  }
  if (names.length > PYPI_NAMES_MAX) throw new Error(`pypi looks up at most ${PYPI_NAMES_MAX} projects at once`);
  return names;
}

export function pypiUrl(name: string): string {
  return `https://pypi.org/pypi/${encodeURIComponent(name)}/json`;
}

/** The licence a project states: the SPDX expression, a one-line licence field, or its OSI classifier. */
function pypiLicence(info: Record<string, unknown>): string | undefined {
  if (typeof info.license_expression === "string" && info.license_expression.trim()) return info.license_expression;
  if (typeof info.license === "string" && info.license.trim() && !info.license.includes("\n") && info.license.length <= 80) {
    return info.license;
  }
  const classifier = arr(info.classifiers).find((c): c is string => typeof c === "string" && c.startsWith("License :: "));
  return classifier?.split(" :: ").pop();
}

export function parsePypi(json: unknown): ResearchRow {
  const answer = obj(json);
  const info = obj(answer.info);
  const uploaded = arr(answer.urls)
    .map((file) => obj(file).upload_time_iso_8601)
    .find((at): at is string => typeof at === "string");
  const name = typeof info.name === "string" ? info.name : null;
  const page = typeof info.package_url === "string" && info.package_url.startsWith("https://pypi.org/") ? info.package_url : null;
  const found = row({
    title: name,
    url: page ?? (name ? `https://pypi.org/project/${encodeURIComponent(name)}/` : null),
    summary: info.summary,
    date: uploaded,
    version: info.version,
    licence: pypiLicence(info),
  });
  if (!found) throw new Error("PyPI did not answer with a project");
  return found;
}
