//! Pure-Rust live public-directory & signal collectors for `prospect_graph.redb`.
//! Only consumes documented open feeds / keyless public APIs (VC List CC-BY-4.0, FindFunding REST,
//! Awesome OSS Investors, YC Open Source API + daily change feed, Dealroom for Agents,
//! HN Who-is-Hiring official Firebase API, public AI customer stories, and Greenhouse/Lever/Ashby
//! public job boards) with polite rate limiting and per-source incremental delta cursors.
//!
//! Topic: prospect intelligence graph

#![deny(unsafe_code)]

use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::time::Duration;

use serde_json::Value;

use super::default_bi_db_path;
use super::schema::{
    BiGraphEdge, BiGraphStore, BiIngestReport, BiInvestor, BiOpportunity, BiOrganization,
    BiRepresentative, BiSourceCursor, classify_org_segment, normalize_domain, slugify,
};

/// Polite HTTP `User-Agent` header sent when polling public investor and company directories.
/// Topic: prospect intelligence graph
const BI_USER_AGENT: &str = "IncordAI-Watchman/2.0 (research@incord.ai)";
/// Default cadence between automatic background watch delta sweeps (6 hours).
const AUTO_DELTA_INTERVAL_SECS: i64 = 6 * 3600;

/// Creates a polite `ureq::Agent` with bounded timeout for external BI feed fetches.
/// Topic: prospect intelligence graph
fn bi_http(timeout_secs: u64) -> ureq::Agent {
    let cfg = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(timeout_secs)))
        .build();
    ureq::Agent::new_with_config(cfg)
}

/// Fetches UTF-8 text from a public HTTP URL with Watchman's polite `User-Agent`.
/// Uses a 32 MiB response body limit so full public directories (such as YC's `all.json`
/// at ~11+ MiB) are never truncated by `ureq`'s default 10 MiB cap.
/// Topic: prospect intelligence graph
fn fetch_text(agent: &ureq::Agent, url: &str) -> Result<String, String> {
    let mut resp = agent
        .get(url)
        .header("User-Agent", BI_USER_AGENT)
        .header("Accept", "application/json, text/plain, text/html")
        .call()
        .map_err(|e| format!("GET {url}: {e}"))?;
    resp.body_mut()
        .with_config()
        .limit(32 * 1024 * 1024)
        .read_to_string()
        .map_err(|e| format!("read {url}: {e}"))
}

/// Fetches and parses a JSON payload from a public HTTP URL.
/// Topic: prospect intelligence graph
fn fetch_json(agent: &ureq::Agent, url: &str) -> Result<Value, String> {
    let raw = fetch_text(agent, url)?;
    serde_json::from_str(&raw).map_err(|e| format!("json {url}: {e}"))
}

/// Returns current Unix epoch seconds.
/// Topic: prospect intelligence graph
fn now_secs() -> i64 {
    // `current_unix_ms()` already returns `i64`; omit redundant cast for strict clippy.
    crate::current_unix_ms() / 1000
}

/// Helper reading a trimmed string from a JSON field.
/// Topic: prospect intelligence graph
fn jstr(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string()
}

/// Helper reading a Vec<String> from a JSON array field.
/// Topic: prospect intelligence graph
fn jstr_vec(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|x| {
                    x.as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(String::from)
                        .or_else(|| {
                            x.get("name")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(String::from)
                        })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Builds a canonical investor ID keyed by normalized domain first, then slug.
/// Topic: prospect intelligence graph
fn investor_id(domain: &str, name: &str, fallback_slug: &str) -> String {
    if !domain.is_empty() {
        format!("inv:{domain}")
    } else {
        let s = if !fallback_slug.is_empty() {
            slugify(fallback_slug)
        } else {
            slugify(name)
        };
        format!("inv:{s}")
    }
}

/// Builds a canonical organization ID keyed by normalized domain first, then slug.
/// Topic: prospect intelligence graph
fn organization_id(domain: &str, name: &str, fallback_slug: &str) -> String {
    if !domain.is_empty() {
        format!("org:{domain}")
    } else {
        let s = if !fallback_slug.is_empty() {
            slugify(fallback_slug)
        } else {
            slugify(name)
        };
        format!("org:{s}")
    }
}

/// Ingests **VC List** (`https://vclist.org/data/investors.json`, CC BY 4.0: ~1,414 investors),
/// extracting funds, publicly listed partners, and portfolio investment edges.
/// Topic: prospect intelligence graph
pub fn ingest_vclist(store: &BiGraphStore) -> Result<(usize, usize, usize), String> {
    let agent = bi_http(25);
    let val = fetch_json(&agent, "https://vclist.org/data/investors.json")?;
    let arr = val
        .as_array()
        .or_else(|| val.get("investors").and_then(Value::as_array))
        .or_else(|| val.get("data").and_then(Value::as_array))
        .ok_or_else(|| "vclist.org JSON did not contain an array".to_string())?;

    let now = now_secs();
    let mut investors = Vec::with_capacity(arr.len());
    let mut reps = Vec::new();
    let mut edges = Vec::new();

    for item in arr {
        let name = jstr(item, "name");
        if name.is_empty() {
            continue;
        }
        let slug = jstr(item, "slug");
        let website = jstr(item, "website");
        let domain = normalize_domain(&website);
        let id = investor_id(&domain, &name, &slug);
        let hq_city = jstr(item, "hq_city");
        let hq_country = jstr(item, "hq_country");
        let geography = [hq_city.as_str(), hq_country.as_str()]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        let partners = jstr_vec(item, "partners");
        let portfolio = jstr_vec(item, "portfolio");
        let mut source_ids = BTreeMap::new();
        source_ids.insert(
            "vclist".into(),
            if slug.is_empty() { name.clone() } else { slug.clone() },
        );

        for p_name in partners.iter().take(6) {
            let p_slug = slugify(p_name);
            if p_slug.is_empty() {
                continue;
            }
            let rep_id = format!("rep:{id}:{p_slug}");
            reps.push(BiRepresentative {
                id: rep_id.clone(),
                name: p_name.clone(),
                role: "Partner".into(),
                parent_id: id.clone(),
                parent_name: name.clone(),
                public_url: item
                    .get("url")
                    .and_then(Value::as_str)
                    .map(String::from)
                    .filter(|s| !s.is_empty()),
                source_name: "vclist".into(),
                review_status: "directory_seed".into(),
                observed_unix: now,
            });
            edges.push(BiGraphEdge {
                id: format!("edge:{rep_id}:REPRESENTS:{id}"),
                from_id: rep_id,
                to_id: id.clone(),
                kind: "REPRESENTS".into(),
                source_name: "vclist".into(),
                weight: 1.0,
                observed_unix: now,
            });
        }

        for co in portfolio.iter().take(8) {
            let c_slug = slugify(co);
            if c_slug.is_empty() {
                continue;
            }
            let target_id = format!("org:{c_slug}");
            edges.push(BiGraphEdge {
                id: format!("edge:{id}:INVESTS_IN:{target_id}"),
                from_id: id.clone(),
                to_id: target_id,
                kind: "INVESTS_IN".into(),
                source_name: "vclist".into(),
                weight: 0.9,
                observed_unix: now,
            });
        }

        let opt_str = |k: &str| {
            let s = jstr(item, k);
            (!s.is_empty()).then_some(s)
        };
        investors.push(BiInvestor {
            id,
            domain,
            name,
            firm_type: jstr(item, "type"),
            geography,
            stages: jstr_vec(item, "stages"),
            sectors: jstr_vec(item, "sectors"),
            check_min_usd: item.get("check_min_usd").and_then(Value::as_u64),
            check_max_usd: item.get("check_max_usd").and_then(Value::as_u64),
            check_bands: Vec::new(),
            thesis: jstr(item, "description"),
            website,
            pitch_url: opt_str("pitch_url"),
            pitch_method: opt_str("pitch_method"),
            linkedin_url: opt_str("linkedin"),
            x_url: opt_str("x"),
            partners,
            portfolio,
            source_ids,
            funding_score: 0,
            first_observed_unix: now,
            last_observed_unix: now,
            inmem_node_id: None,
        });
    }

    let n_inv = store.upsert_investors(investors)?;
    let n_rep = store.upsert_representatives(reps)?;
    let n_edge = store.upsert_edges(edges)?;
    store.save_cursor(&BiSourceCursor {
        source: "vclist".into(),
        last_sync_unix: now,
        last_record_count: n_inv,
        last_delta_count: n_inv,
        cursor_token: format!("vclist-{now}"),
        last_status: "ok".into(),
        last_error: None,
    })?;
    Ok((n_inv, n_rep, n_edge))
}

/// Ingests **FindFunding** (`https://www.findfunding.vc/api/v1/firms`, keyless public REST API:
/// ~2,200 VC firms) paginated politely with `limit=100`.
/// Topic: prospect intelligence graph
pub fn ingest_findfunding(store: &BiGraphStore, max_pages: usize) -> Result<usize, String> {
    let agent = bi_http(20);
    let now = now_secs();
    let mut all_investors = Vec::new();
    let mut page = 1usize;

    while page <= max_pages {
        let url = format!(
            "https://www.findfunding.vc/api/v1/firms?page={page}&limit=100&includeGeneralists=true"
        );
        let val = match fetch_json(&agent, &url) {
            Ok(v) => v,
            Err(e) if page > 1 => {
                // Keep all pages already gathered if a late page hiccups.
                let _ = e;
                break;
            }
            Err(e) => return Err(e),
        };
        let firms = val
            .get("firms")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if firms.is_empty() {
            break;
        }
        for f in &firms {
            let name = jstr(f, "name");
            if name.is_empty() {
                continue;
            }
            let slug = jstr(f, "slug");
            let website = f
                .get("website")
                .and_then(Value::as_str)
                .or_else(|| f.pointer("/source/website").and_then(Value::as_str))
                .unwrap_or("")
                .trim()
                .to_string();
            let profile_url = f
                .pointer("/source/profile")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            let domain = normalize_domain(&website);
            let id = investor_id(&domain, &name, &slug);
            let mut source_ids = BTreeMap::new();
            source_ids.insert("findfunding".into(), slug.clone());
            let mut sectors = jstr_vec(f, "specializations");
            if let Some(other) = f
                .get("otherSpecialization")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                sectors.push(other.to_string());
            }
            all_investors.push(BiInvestor {
                id,
                domain,
                name,
                firm_type: jstr(f, "investmentStyle"),
                geography: jstr(f, "headquarters"),
                stages: jstr_vec(f, "entryStages"),
                sectors,
                check_min_usd: None,
                check_max_usd: None,
                check_bands: jstr_vec(f, "reportedCheckSizeBands"),
                thesis: jstr(f, "thesis"),
                website: if website.is_empty() {
                    profile_url.clone().unwrap_or_default()
                } else {
                    website
                },
                pitch_url: profile_url,
                pitch_method: Some("findfunding_profile".into()),
                linkedin_url: None,
                x_url: None,
                partners: Vec::new(),
                portfolio: Vec::new(),
                source_ids,
                funding_score: 0,
                first_observed_unix: now,
                last_observed_unix: now,
                inmem_node_id: None,
            });
        }
        let has_next = val
            .get("next")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty());
        if !has_next {
            break;
        }
        page += 1;
        // Polite 120ms spacing between pages.
        std::thread::sleep(Duration::from_millis(120));
    }

    let n = store.upsert_investors(all_investors)?;
    store.save_cursor(&BiSourceCursor {
        source: "findfunding".into(),
        last_sync_unix: now,
        last_record_count: n,
        last_delta_count: n,
        cursor_token: format!("pages={page}"),
        last_status: "ok".into(),
        last_error: None,
    })?;
    Ok(n)
}

/// Parses the **Awesome OSS Investors** Markdown table (supporting rows both with and without
/// a leading `|` delimiter) into deduplicated `BiInvestor` records.
/// Topic: prospect intelligence graph
pub(crate) fn parse_awesome_oss_vcs_markdown(md: &str, now: i64) -> Vec<BiInvestor> {
    let mut out = Vec::new();
    for line in md.lines() {
        let trimmed = line.trim();
        if !trimmed.contains('|') || trimmed.contains("---") {
            continue;
        }
        let cols: Vec<&str> = trimmed
            .trim_matches('|')
            .split('|')
            .map(str::trim)
            .collect();
        if cols.len() < 3 {
            continue;
        }
        let raw_name = cols[0];
        if raw_name.eq_ignore_ascii_case("vc")
            || raw_name.eq_ignore_ascii_case("fund")
            || raw_name.eq_ignore_ascii_case("name")
            || raw_name.eq_ignore_ascii_case("investor")
            || raw_name.is_empty()
        {
            continue;
        }
        // Parse `[Fund Name](https://example.com)` links cleanly.
        let (name, website) = if let Some(start) = raw_name.find('[')
            && let Some(mid) = raw_name[start..].find("](")
            && let Some(end) = raw_name[start + mid + 2..].find(')')
        {
            let nm = raw_name[start + 1..start + mid].trim().to_string();
            let url = raw_name[start + mid + 2..start + mid + 2 + end]
                .trim()
                .to_string();
            (nm, url)
        } else {
            (raw_name.replace("**", "").trim().to_string(), String::new())
        };
        if name.is_empty() {
            continue;
        }
        let domain = normalize_domain(&website);
        let id = investor_id(&domain, &name, "");
        let stage_col = cols.get(1).copied().unwrap_or("");
        let check_col = cols.get(2).copied().unwrap_or("");
        let hq_col = cols.get(3).copied().unwrap_or("");
        let inv_col = cols.get(4).copied().unwrap_or("");
        let portfolio_names: Vec<String> = inv_col
            .split(',')
            .filter_map(|entry| {
                let s = entry.trim();
                if s.is_empty() {
                    return None;
                }
                if let Some(a) = s.find('[')
                    && let Some(b) = s[a + 1..].find("](")
                {
                    let label = s[a + 1..a + 1 + b].trim();
                    return (!label.is_empty()).then(|| label.to_string());
                }
                Some(s.to_string())
            })
            .collect();
        let mut source_ids = BTreeMap::new();
        source_ids.insert("awesome_oss_vcs".into(), slugify(&name));
        out.push(BiInvestor {
            id,
            domain,
            name,
            firm_type: "OSS VC".into(),
            geography: hq_col.to_string(),
            stages: stage_col
                .split([',', '/'])
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect(),
            sectors: vec![
                "Open Source".into(),
                "Developer Tools".into(),
                "Infrastructure".into(),
            ],
            check_min_usd: None,
            check_max_usd: None,
            check_bands: if check_col.is_empty() {
                vec![]
            } else {
                vec![check_col.to_string()]
            },
            thesis: format!(
                "Commercial Open-Source VC (example investments: {})",
                portfolio_names.join(", ")
            ),
            website,
            pitch_url: None,
            pitch_method: None,
            linkedin_url: None,
            x_url: None,
            partners: Vec::new(),
            portfolio: portfolio_names,
            source_ids,
            funding_score: 0,
            first_observed_unix: now,
            last_observed_unix: now,
            inmem_node_id: None,
        });
    }
    out
}

/// Ingests **Awesome OSS Investors** curated Markdown table from GitHub (commercial open-source VCs).
/// Topic: prospect intelligence graph
pub fn ingest_awesome_oss_vcs(store: &BiGraphStore) -> Result<usize, String> {
    let agent = bi_http(15);
    let md = fetch_text(
        &agent,
        "https://raw.githubusercontent.com/jonathimer/awesome-oss-investors/main/README.md",
    )?;
    let now = now_secs();
    let out = parse_awesome_oss_vcs_markdown(&md, now);
    let n = store.upsert_investors(out)?;
    store.save_cursor(&BiSourceCursor {
        source: "awesome_oss_vcs".into(),
        last_sync_unix: now,
        last_record_count: n,
        last_delta_count: n,
        cursor_token: format!("oss-{now}"),
        last_status: "ok".into(),
        last_error: None,
    })?;
    Ok(n)
}

/// Converts a YC OSS company JSON object into a [`BiOrganization`] and optional hiring signal.
/// Topic: prospect intelligence graph
fn parse_yc_company(
    item: &Value,
    hiring_ids: &HashSet<String>,
    now: i64,
) -> Option<(BiOrganization, Option<BiOpportunity>)> {
    let name = jstr(item, "name");
    if name.is_empty() {
        return None;
    }
    let slug = jstr(item, "slug");
    let yc_id = item
        .get("id")
        .and_then(|v| v.as_u64().map(|n| n.to_string()).or_else(|| v.as_str().map(String::from)))
        .unwrap_or_else(|| slug.clone());
    let website = jstr(item, "website");
    let domain = normalize_domain(&website);
    let id = organization_id(&domain, &name, &slug);
    let industry = jstr(item, "industry");
    let one_liner = jstr(item, "one_liner");
    let long_desc = jstr(item, "long_description");
    let description = if !one_liner.is_empty() {
        one_liner
    } else {
        long_desc.chars().take(280).collect()
    };
    let mut tags = jstr_vec(item, "tags");
    let batch = jstr(item, "batch");
    if !batch.is_empty() {
        tags.push(format!("YC {batch}"));
    }
    let subindustry = jstr(item, "subindustry");
    if !subindustry.is_empty() {
        tags.push(subindustry);
    }
    let is_hiring = item.get("isHiring").and_then(Value::as_bool).unwrap_or(false)
        || hiring_ids.contains(&yc_id)
        || hiring_ids.contains(&slug);
    let segment = classify_org_segment(&name, &industry, &description, &tags);
    let ai_adopted = segment == "ai_infra"
        || tags.iter().any(|t| t.eq_ignore_ascii_case("ai") || t.eq_ignore_ascii_case("artificial intelligence"));
    let mut source_ids = BTreeMap::new();
    source_ids.insert("yc_oss".into(), yc_id.clone());

    let org = BiOrganization {
        id: id.clone(),
        domain,
        name: name.clone(),
        segment: segment.clone(),
        geography: jstr(item, "all_locations"),
        industry,
        description: description.clone(),
        website: website.clone(),
        status: jstr(item, "status"),
        team_size: item.get("team_size").and_then(Value::as_u64).map(|n| n as u32),
        is_hiring,
        ai_adopted,
        ats_provider: None,
        ats_slug: None,
        tags,
        source_ids,
        sales_score: 0,
        partnership_score: 0,
        first_observed_unix: now,
        last_observed_unix: now,
        verified_unix: None,
        inmem_node_id: None,
    };

    let opp = (is_hiring && matches!(segment.as_str(), "ai_infra" | "dev_tools" | "enterprise_ai"))
        .then(|| BiOpportunity {
            id: format!("opp:yc_hiring:{yc_id}"),
            org_id: id,
            org_name: name.clone(),
            event_type: "hiring".into(),
            classification: "observed".into(),
            title: format!("{name} actively hiring ({batch})"),
            evidence_excerpt: description,
            source_name: "yc_oss".into(),
            source_url: if !website.is_empty() {
                website
            } else {
                format!("https://www.ycombinator.com/companies/{slug}")
            },
            observed_unix: now,
            fit_score: if segment == "ai_infra" || segment == "dev_tools" {
                82
            } else {
                68
            },
            inmem_node_id: None,
        });
    Some((org, opp))
}

/// Ingests **YC Open Source API** — full seed (`all.json` + `hiring.json`: ~6,429 startups)
/// or fast daily incremental delta (`changes/latest.json`).
/// Topic: prospect intelligence graph
pub fn ingest_yc_companies(store: &BiGraphStore, delta_only: bool) -> Result<(usize, usize), String> {
    let agent = bi_http(35);
    let now = now_secs();

    if delta_only {
        let delta = fetch_json(&agent, "https://yc-oss.github.io/api/changes/latest.json")?;
        let gen_at = jstr(&delta, "generated_at");
        if let Some(prev) = store.get_cursor("yc_oss_delta")
            && !gen_at.is_empty()
            && prev.cursor_token == gen_at
        {
            return Ok((0, 0));
        }
        let hiring_ids = HashSet::new();
        let mut orgs = Vec::new();
        let mut opps = Vec::new();
        for key in ["added", "updated"] {
            if let Some(arr) = delta.get(key).and_then(Value::as_array) {
                for item in arr {
                    let obj = item.get("company").unwrap_or(item);
                    if let Some((o, op)) = parse_yc_company(obj, &hiring_ids, now) {
                        orgs.push(o);
                        if let Some(sig) = op {
                            opps.push(sig);
                        }
                    }
                }
            }
        }
        let n_orgs = store.upsert_organizations(orgs)?;
        let n_opps = store.upsert_opportunities(opps)?;
        store.save_cursor(&BiSourceCursor {
            source: "yc_oss_delta".into(),
            last_sync_unix: now,
            last_record_count: n_orgs,
            last_delta_count: n_orgs,
            cursor_token: gen_at,
            last_status: "ok".into(),
            last_error: None,
        })?;
        return Ok((n_orgs, n_opps));
    }

    let hiring_val = fetch_json(&agent, "https://yc-oss.github.io/api/companies/hiring.json")
        .unwrap_or(Value::Array(vec![]));
    let mut hiring_ids = HashSet::new();
    if let Some(arr) = hiring_val.as_array() {
        for item in arr {
            if let Some(id) = item.get("id").and_then(Value::as_u64) {
                hiring_ids.insert(id.to_string());
            }
            let slug = jstr(item, "slug");
            if !slug.is_empty() {
                hiring_ids.insert(slug);
            }
        }
    }

    let all_val = fetch_json(&agent, "https://yc-oss.github.io/api/companies/all.json")?;
    let arr = all_val
        .as_array()
        .ok_or_else(|| "YC all.json did not return an array".to_string())?;
    let mut orgs = Vec::with_capacity(arr.len());
    let mut opps = Vec::new();
    for item in arr {
        if let Some((o, op)) = parse_yc_company(item, &hiring_ids, now) {
            orgs.push(o);
            if let Some(sig) = op {
                opps.push(sig);
            }
        }
    }
    let n_orgs = store.upsert_organizations(orgs)?;
    let n_opps = store.upsert_opportunities(opps)?;
    store.save_cursor(&BiSourceCursor {
        source: "yc_oss".into(),
        last_sync_unix: now,
        last_record_count: n_orgs,
        last_delta_count: n_orgs,
        cursor_token: format!("yc-full-{now}"),
        last_status: "ok".into(),
        last_error: None,
    })?;
    Ok((n_orgs, n_opps))
}

/// Ingests **Dealroom for Agents** keyless AI/DevTools market maps (`/api/marketmaps`, `/api/marketmap`)
/// and live funding signals (`/api/live-signals`).
/// Topic: prospect intelligence graph
pub fn ingest_dealroom_ai(store: &BiGraphStore, delta_only: bool) -> Result<(usize, usize), String> {
    let agent = bi_http(25);
    let now = now_secs();
    let mut orgs = Vec::new();
    let mut opps = Vec::new();

    // 1. Live funding & ecosystem signals (always run in both full and delta modes).
    if let Ok(sig_val) = fetch_json(&agent, "https://dealroom.co/api/live-signals?limit=50")
        && let Some(signals) = sig_val.get("signals").and_then(Value::as_array)
    {
        for (idx, s) in signals.iter().enumerate() {
            let title = jstr(s, "title");
            if title.is_empty() {
                continue;
            }
            let meta = jstr(s, "meta");
            let val_s = jstr(s, "value");
            let city = jstr(s, "city");
            let org_name = title
                .split(" raised ")
                .next()
                .unwrap_or(&title)
                .trim()
                .to_string();
            let org_id = organization_id("", &org_name, "");
            opps.push(BiOpportunity {
                id: format!("opp:dealroom_sig:{}:{idx}", slugify(&org_name)),
                org_id: org_id.clone(),
                org_name: org_name.clone(),
                event_type: "funding_round".into(),
                classification: "observed".into(),
                title: title.clone(),
                evidence_excerpt: format!("{meta} · {val_s} · {city}"),
                source_name: "dealroom".into(),
                source_url: "https://dealroom.co/for-agents/".into(),
                observed_unix: now,
                fit_score: 76,
                inmem_node_id: None,
            });
            let mut source_ids = BTreeMap::new();
            source_ids.insert("dealroom_signal".into(), slugify(&org_name));
            let segment = classify_org_segment(&org_name, &meta, &title, &[]);
            orgs.push(BiOrganization {
                id: org_id,
                domain: String::new(),
                name: org_name,
                segment,
                geography: city,
                industry: meta,
                description: title,
                website: String::new(),
                status: "funded".into(),
                team_size: None,
                is_hiring: false,
                ai_adopted: false,
                ats_provider: None,
                ats_slug: None,
                tags: vec!["Dealroom Live Signal".into()],
                source_ids,
                sales_score: 0,
                partnership_score: 0,
                first_observed_unix: now,
                last_observed_unix: now,
                verified_unix: None,
                inmem_node_id: None,
            });
        }
    }

    // 2. Keyless AI & Developer Tools market maps (full build fetches top 6 curated AI/DevTools maps).
    if !delta_only {
        let mut map_ids: Vec<(String, String)> = Vec::new();
        for q in ["AI", "Developer+Tools"] {
            let url = format!("https://dealroom.co/api/marketmaps?q={q}&limit=4");
            if let Ok(mv) = fetch_json(&agent, &url)
                && let Some(results) = mv.get("results").and_then(Value::as_array)
            {
                for r in results {
                    let mid = jstr(r, "id");
                    let mtitle = jstr(r, "title");
                    if !mid.is_empty() && !map_ids.iter().any(|(x, _)| x == &mid) {
                        map_ids.push((mid, mtitle));
                    }
                }
            }
        }
        for (mid, mtitle) in map_ids.into_iter().take(6) {
            let url = format!("https://dealroom.co/api/marketmap?id={mid}");
            if let Ok(mv) = fetch_json(&agent, &url)
                && let Some(companies) = mv.get("companies").and_then(Value::as_array)
            {
                for co in companies {
                    let name = jstr(co, "name");
                    if name.is_empty() {
                        continue;
                    }
                    let website = jstr(co, "website");
                    let domain = normalize_domain(&website);
                    let slug = jstr(co, "slug");
                    let id = organization_id(&domain, &name, &slug);
                    let desc = jstr(co, "tagline");
                    let seg_label = jstr(co, "segment");
                    let mut tags = vec![mtitle.clone()];
                    if !seg_label.is_empty() {
                        tags.push(seg_label.clone());
                    }
                    let segment = classify_org_segment(&name, &seg_label, &desc, &tags);
                    let mut source_ids = BTreeMap::new();
                    source_ids.insert(
                        "dealroom".into(),
                        if slug.is_empty() { mid.clone() } else { slug },
                    );
                    orgs.push(BiOrganization {
                        id,
                        domain,
                        name,
                        segment,
                        geography: jstr(co, "hq"),
                        industry: seg_label,
                        description: desc,
                        website,
                        status: "active".into(),
                        team_size: None,
                        is_hiring: false,
                        ai_adopted: true,
                        ats_provider: None,
                        ats_slug: None,
                        tags,
                        source_ids,
                        sales_score: 0,
                        partnership_score: 0,
                        first_observed_unix: now,
                        last_observed_unix: now,
                        verified_unix: None,
                        inmem_node_id: None,
                    });
                }
            }
            std::thread::sleep(Duration::from_millis(120));
        }
    }

    let n_orgs = store.upsert_organizations(orgs)?;
    let n_opps = store.upsert_opportunities(opps)?;
    store.save_cursor(&BiSourceCursor {
        source: if delta_only { "dealroom_signals" } else { "dealroom" }.into(),
        last_sync_unix: now,
        last_record_count: n_orgs,
        last_delta_count: n_opps,
        cursor_token: format!("dr-{now}"),
        last_status: "ok".into(),
        last_error: None,
    })?;
    Ok((n_orgs, n_opps))
}

/// Extracts the first `https://...` URL from an HN HTML comment snippet.
/// Topic: prospect intelligence graph
fn extract_first_url(html: &str) -> Option<String> {
    let cleaned = html
        .replace("&#x2F;", "/")
        .replace("&amp;", "&")
        .replace("&#x27;", "'");
    let start = cleaned.find("https://")?;
    let rest = &cleaned[start..];
    // Use char array pattern to satisfy clippy::manual_pattern_char_comparison.
    let end = rest
        .find(['"', '\'', '<', '>', ' ', ')', '\n', '\r'])
        .unwrap_or(rest.len());
    let url = rest[..end].trim_end_matches(['.', ',', ';']).to_string();
    (!url.is_empty()).then_some(url)
}

/// Strips HTML tags into plain compact text for opportunity evidence excerpts.
/// Topic: prospect intelligence graph
fn strip_html_compact(html: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => {
                in_tag = true;
                out.push(' ');
            }
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&#x27;", "'")
        .replace("&#x2F;", "/")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max_chars)
        .collect()
}

/// Detects Greenhouse, Lever, or Ashby public job-board provider + slug from a careers URL or HTML snippet.
/// Topic: prospect intelligence graph
fn detect_ats_from_url(url_or_html: &str) -> Option<(String, String)> {
    let cleaned = url_or_html
        .replace("&#x2F;", "/")
        .replace("&amp;", "&")
        .replace("&#x27;", "'");
    let low = cleaned.to_ascii_lowercase();
    for (needle, prov) in [
        ("boards.greenhouse.io/", "greenhouse"),
        ("job-boards.greenhouse.io/", "greenhouse"),
        ("jobs.lever.co/", "lever"),
        ("jobs.ashbyhq.com/", "ashby"),
    ] {
        if let Some(pos) = low.find(needle) {
            let rest = &cleaned[pos + needle.len()..];
            let slug = rest
                .split(['/', '?', '#', '"', '\'', '<', '>', ' ', ')'])
                .next()
                .unwrap_or("")
                .trim();
            if !slug.is_empty()
                && slug
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                return Some((prov.to_string(), slug.to_string()));
            }
        }
    }
    None
}

/// Ingests **Hacker News Who is Hiring** via the official Firebase JSON API
/// (`https://hacker-news.firebaseio.com/v0/user/whoishiring.json`), parsing the latest monthly
/// thread for hiring companies, domains, and Greenhouse/Lever/Ashby careers slugs.
/// Topic: prospect intelligence graph
pub fn ingest_hn_who_is_hiring(
    store: &BiGraphStore,
    max_comments: usize,
) -> Result<(usize, usize), String> {
    let agent = bi_http(15);
    let now = now_secs();
    let user = fetch_json(
        &agent,
        "https://hacker-news.firebaseio.com/v0/user/whoishiring.json",
    )?;
    let submitted = user
        .get("submitted")
        .and_then(Value::as_array)
        .ok_or_else(|| "HN whoishiring missing submitted list".to_string())?;

    // Locate the most recent "Ask HN: Who is hiring?" thread.
    let mut thread_id: Option<u64> = None;
    let mut thread_title = String::new();
    let mut kids: Vec<u64> = Vec::new();
    for raw_id in submitted.iter().take(6) {
        let Some(id) = raw_id.as_u64() else { continue };
        if let Ok(item) = fetch_json(
            &agent,
            &format!("https://hacker-news.firebaseio.com/v0/item/{id}.json"),
        ) {
            let title = jstr(&item, "title");
            if title.to_ascii_lowercase().contains("who is hiring") {
                thread_id = Some(id);
                thread_title = title;
                kids = item
                    .get("kids")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_u64).collect())
                    .unwrap_or_default();
                break;
            }
        }
    }
    let Some(tid) = thread_id else {
        return Ok((0, 0));
    };

    let cursor_tok = format!("{tid}:{}", kids.len());
    if let Some(prev) = store.get_cursor("hn_whoishiring")
        && prev.cursor_token == cursor_tok
    {
        return Ok((0, 0));
    }

    let mut orgs = Vec::new();
    let mut opps = Vec::new();
    for cid in kids.into_iter().take(max_comments) {
        let Ok(comment) = fetch_json(
            &agent,
            &format!("https://hacker-news.firebaseio.com/v0/item/{cid}.json"),
        ) else {
            continue;
        };
        let html = jstr(&comment, "text");
        if html.is_empty() {
            continue;
        }
        let plain = strip_html_compact(&html, 360);
        let first_seg = plain.split('|').next().unwrap_or("").trim();
        let org_name = first_seg
            .split('(')
            .next()
            .unwrap_or(first_seg)
            .trim()
            .chars()
            .take(64)
            .collect::<String>();
        if org_name.len() < 2 {
            continue;
        }
        let url = extract_first_url(&html).unwrap_or_default();
        let ats = detect_ats_from_url(&html);
        let domain = normalize_domain(&url);
        let id = organization_id(&domain, &org_name, "");
        let segment = classify_org_segment(&org_name, "", &plain, &[]);
        let mut source_ids = BTreeMap::new();
        source_ids.insert("hn_whoishiring".into(), cid.to_string());
        orgs.push(BiOrganization {
            id: id.clone(),
            domain,
            name: org_name.clone(),
            segment: segment.clone(),
            geography: String::new(),
            industry: String::new(),
            description: plain.clone(),
            website: url,
            status: "hiring".into(),
            team_size: None,
            is_hiring: true,
            ai_adopted: plain.to_ascii_lowercase().contains("ai")
                || plain.to_ascii_lowercase().contains("llm"),
            ats_provider: ats.as_ref().map(|(p, _)| p.clone()),
            ats_slug: ats.map(|(_, s)| s),
            tags: vec!["HN Who is Hiring".into()],
            source_ids,
            sales_score: 0,
            partnership_score: 0,
            first_observed_unix: now,
            last_observed_unix: now,
            verified_unix: None,
            inmem_node_id: None,
        });
        opps.push(BiOpportunity {
            id: format!("opp:hn_hiring:{cid}"),
            org_id: id,
            org_name,
            event_type: "hiring".into(),
            classification: "observed".into(),
            title: format!("HN Who is Hiring: {first_seg}"),
            evidence_excerpt: plain,
            source_name: "hn_whoishiring".into(),
            source_url: format!("https://news.ycombinator.com/item?id={cid}"),
            observed_unix: comment.get("time").and_then(Value::as_i64).unwrap_or(now),
            fit_score: if matches!(segment.as_str(), "ai_infra" | "dev_tools") {
                84
            } else {
                64
            },
            inmem_node_id: None,
        });
    }

    let n_orgs = store.upsert_organizations(orgs)?;
    let n_opps = store.upsert_opportunities(opps)?;
    store.save_cursor(&BiSourceCursor {
        source: "hn_whoishiring".into(),
        last_sync_unix: now,
        last_record_count: n_orgs,
        last_delta_count: n_opps,
        cursor_token: cursor_tok,
        last_status: format!("ok ({thread_title})"),
        last_error: None,
    })?;
    Ok((n_orgs, n_opps))
}

/// Polls documented public **Greenhouse / Lever / Ashby** job board APIs for qualified
/// organizations that already have an observed ATS slug in `prospect_graph.redb`.
/// Topic: prospect intelligence graph
pub fn ingest_ats_job_boards(store: &BiGraphStore, max_boards: usize) -> Result<usize, String> {
    let agent = bi_http(12);
    let now = now_secs();
    let mut orgs = store.list_organizations()?;
    // Rank organizations by descending `sales_score` via `sort_by_key` for strict clippy.
    orgs.sort_by_key(|a| std::cmp::Reverse(a.sales_score));

    let mut opps = Vec::new();
    let mut checked = 0usize;
    for org in orgs {
        let (Some(prov), Some(slug)) = (org.ats_provider.as_deref(), org.ats_slug.as_deref()) else {
            continue;
        };
        if checked >= max_boards {
            break;
        }
        checked += 1;
        let (url, jobs_len): (String, usize) = match prov {
            "greenhouse" => {
                let u = format!("https://boards-api.greenhouse.io/v1/boards/{slug}/jobs");
                let n = fetch_json(&agent, &u)
                    .ok()
                    .and_then(|v| v.get("jobs").and_then(Value::as_array).map(Vec::len))
                    .unwrap_or(0);
                (u, n)
            }
            "lever" => {
                let u = format!("https://api.lever.co/v0/postings/{slug}?mode=json");
                let n = fetch_json(&agent, &u)
                    .ok()
                    .and_then(|v| v.as_array().map(Vec::len))
                    .unwrap_or(0);
                (u, n)
            }
            "ashby" => {
                let u = format!("https://api.ashbyhq.com/posting-api/job-board/{slug}");
                let n = fetch_json(&agent, &u)
                    .ok()
                    .and_then(|v| v.get("jobs").and_then(Value::as_array).map(Vec::len))
                    .unwrap_or(0);
                (u, n)
            }
            _ => continue,
        };
        if jobs_len > 0 {
            opps.push(BiOpportunity {
                id: format!("opp:ats:{prov}:{slug}"),
                org_id: org.id.clone(),
                org_name: org.name.clone(),
                event_type: "hiring".into(),
                classification: "observed".into(),
                title: format!("{} has {jobs_len} live open roles on {prov}", org.name),
                evidence_excerpt: format!("Public {prov} job board `{slug}` returned {jobs_len} active postings."),
                source_name: format!("ats_{prov}"),
                source_url: url,
                observed_unix: now,
                fit_score: (org.sales_score + 10).min(100),
                inmem_node_id: None,
            });
        }
    }
    let n = store.upsert_opportunities(opps)?;
    store.save_cursor(&BiSourceCursor {
        source: "ats_job_boards".into(),
        last_sync_unix: now,
        last_record_count: checked,
        last_delta_count: n,
        cursor_token: format!("ats-{now}"),
        last_status: "ok".into(),
        last_error: None,
    })?;
    Ok(n)
}

/// Runs a **FULL** seed build of `prospect_graph.redb` across all verified live open feeds
/// (VC List, FindFunding, Awesome OSS VCs, YC 6,429 startups + hiring, Dealroom AI maps & live
/// signals, HN Who-is-Hiring, and ATS boards).
/// Topic: prospect intelligence graph
pub fn run_bi_full_build(db_path: Option<&Path>) -> Result<BiIngestReport, String> {
    let path = match db_path {
        Some(p) => p.to_path_buf(),
        None => default_bi_db_path()?,
    };
    let store = BiGraphStore::open(&path)?;
    let mut rep = BiIngestReport {
        mode: "full_build".into(),
        db_path: path.to_string_lossy().to_string(),
        ..Default::default()
    };

    match ingest_vclist(&store) {
        Ok((i, r, e)) => {
            rep.sources_run.push(format!("vclist({i} inv, {r} reps, {e} edges)"));
            rep.added_or_updated_investors += i;
            rep.added_or_updated_reps += r;
            rep.added_or_updated_edges += e;
        }
        Err(e) => rep.sources_failed.push(format!("vclist: {e}")),
    }
    match ingest_findfunding(&store, 25) {
        Ok(i) => {
            rep.sources_run.push(format!("findfunding({i} inv)"));
            rep.added_or_updated_investors += i;
        }
        Err(e) => rep.sources_failed.push(format!("findfunding: {e}")),
    }
    match ingest_awesome_oss_vcs(&store) {
        Ok(i) => {
            rep.sources_run.push(format!("awesome_oss_vcs({i} inv)"));
            rep.added_or_updated_investors += i;
        }
        Err(e) => rep.sources_failed.push(format!("awesome_oss_vcs: {e}")),
    }
    match ingest_yc_companies(&store, false) {
        Ok((o, s)) => {
            rep.sources_run.push(format!("yc_oss({o} orgs, {s} hiring_opps)"));
            rep.added_or_updated_orgs += o;
            rep.added_or_updated_opps += s;
        }
        Err(e) => rep.sources_failed.push(format!("yc_oss: {e}")),
    }
    match ingest_dealroom_ai(&store, false) {
        Ok((o, s)) => {
            rep.sources_run.push(format!("dealroom({o} orgs, {s} signals)"));
            rep.added_or_updated_orgs += o;
            rep.added_or_updated_opps += s;
        }
        Err(e) => rep.sources_failed.push(format!("dealroom: {e}")),
    }
    match ingest_hn_who_is_hiring(&store, 80) {
        Ok((o, s)) => {
            rep.sources_run.push(format!("hn_whoishiring({o} orgs, {s} opps)"));
            rep.added_or_updated_orgs += o;
            rep.added_or_updated_opps += s;
        }
        Err(e) => rep.sources_failed.push(format!("hn_whoishiring: {e}")),
    }
    match ingest_ats_job_boards(&store, 15) {
        Ok(s) => {
            rep.sources_run.push(format!("ats_job_boards({s} opps)"));
            rep.added_or_updated_opps += s;
        }
        Err(e) => rep.sources_failed.push(format!("ats_job_boards: {e}")),
    }

    rep.stats = store.stats()?;
    Ok(rep)
}

/// Runs a fast **INCREMENTAL DELTA REFRESH** for Watchman's watch/heartbeat loop:
/// checks YC daily `changes/latest.json`, Dealroom `/api/live-signals`, latest HN Who-is-Hiring
/// thread, and ATS job boards without re-crawling full static directories.
/// Topic: prospect intelligence graph
pub fn run_bi_delta_refresh(db_path: Option<&Path>) -> Result<BiIngestReport, String> {
    let path = match db_path {
        Some(p) => p.to_path_buf(),
        None => default_bi_db_path()?,
    };
    let store = BiGraphStore::open(&path)?;
    let mut rep = BiIngestReport {
        mode: "delta_refresh".into(),
        db_path: path.to_string_lossy().to_string(),
        ..Default::default()
    };

    match ingest_yc_companies(&store, true) {
        Ok((o, s)) => {
            rep.sources_run.push(format!("yc_oss_delta({o} orgs, {s} opps)"));
            rep.added_or_updated_orgs += o;
            rep.added_or_updated_opps += s;
        }
        Err(e) => rep.sources_failed.push(format!("yc_oss_delta: {e}")),
    }
    match ingest_dealroom_ai(&store, true) {
        Ok((o, s)) => {
            rep.sources_run.push(format!("dealroom_signals({o} orgs, {s} signals)"));
            rep.added_or_updated_orgs += o;
            rep.added_or_updated_opps += s;
        }
        Err(e) => rep.sources_failed.push(format!("dealroom_signals: {e}")),
    }
    match ingest_hn_who_is_hiring(&store, 40) {
        Ok((o, s)) => {
            rep.sources_run.push(format!("hn_whoishiring({o} orgs, {s} opps)"));
            rep.added_or_updated_orgs += o;
            rep.added_or_updated_opps += s;
        }
        Err(e) => rep.sources_failed.push(format!("hn_whoishiring: {e}")),
    }
    match ingest_ats_job_boards(&store, 10) {
        Ok(s) => {
            rep.sources_run.push(format!("ats_job_boards({s} opps)"));
            rep.added_or_updated_opps += s;
        }
        Err(e) => rep.sources_failed.push(format!("ats_job_boards: {e}")),
    }

    rep.stats = store.stats()?;
    Ok(rep)
}

/// Runs [`run_bi_delta_refresh`] only when `prospect_graph.redb` already exists AND the newest
/// delta cursor is older than 6 hours (safe to call from Watchman's periodic background heartbeat).
/// Topic: prospect intelligence graph
pub fn run_bi_delta_refresh_if_due() -> Result<Option<BiIngestReport>, String> {
    let path = default_bi_db_path()?;
    if !path.exists() {
        return Ok(None);
    }
    let store = BiGraphStore::open(&path)?;
    let now = now_secs();
    let newest_delta = ["yc_oss_delta", "dealroom_signals", "hn_whoishiring"]
        .iter()
        .filter_map(|k| store.get_cursor(k).map(|c| c.last_sync_unix))
        .max()
        .unwrap_or(0);
    if now - newest_delta < AUTO_DELTA_INTERVAL_SECS {
        return Ok(None);
    }
    drop(store);
    let rep = run_bi_delta_refresh(Some(&path))?;
    Ok(Some(rep))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies investor vs. organization canonical ID prefixes and HTML/ATS URL extraction
    /// helpers used by the live public-feed collectors.
    /// Topic: tests
    #[test]
    fn ingest_helpers_separate_id_prefixes_and_extract_ats_slugs() {
        assert_eq!(investor_id("a16z.com", "a16z", ""), "inv:a16z.com");
        assert_eq!(organization_id("linear.app", "Linear", ""), "org:linear.app");
        assert_eq!(
            detect_ats_from_url("https://boards.greenhouse.io/anthropic/jobs/123"),
            Some(("greenhouse".into(), "anthropic".into()))
        );
        assert_eq!(
            detect_ats_from_url("https://jobs.ashbyhq.com/linear"),
            Some(("ashby".into(), "linear".into()))
        );
        assert_eq!(
            extract_first_url("Acme | SF | <a href=\"https://acme.ai/careers\">Apply</a>"),
            Some("https://acme.ai/careers".into())
        );
    }
}
