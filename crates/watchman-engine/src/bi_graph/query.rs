//! Sub-millisecond local `redb` query engine over `prospect_graph.redb` + idempotent
//! sync of top-scored Investors, Organizations, Opportunities, and edges into Inmem's
//! live Knowledge Graph (`POST /v1/memory/graph/nodes` on `:9180`).
//!
//! Topic: prospect intelligence graph

#![deny(unsafe_code)]

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{client_with_timeout, engine_api, post_json, read_owner_token};

use super::default_bi_db_path;
use super::schema::{
    BiGraphEdge, BiGraphStore, BiInvestor, BiOpportunity, BiOrganization, BiSegment, BiStats,
    BiSyncReport,
};

/// Filter parameters for querying `prospect_graph.redb`.
/// Topic: prospect intelligence graph
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BiQueryFilter {
    pub query: String,
    pub segment: Option<BiSegment>,
    pub hiring_only: bool,
    pub ai_only: bool,
    pub min_score: u32,
    pub limit: usize,
}

/// Combined query result packet returned to `watchman-cli bi query` and Uma tools.
/// Topic: prospect intelligence graph
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BiQueryHits {
    pub investors: Vec<BiInvestor>,
    pub organizations: Vec<BiOrganization>,
    pub opportunities: Vec<BiOpportunity>,
}

/// Opens `prospect_graph.redb` (custom path or default) and returns aggregate [`BiStats`].
/// Topic: prospect intelligence graph
pub fn bi_graph_stats(db_path: Option<&Path>) -> Result<BiStats, String> {
    let path = match db_path {
        Some(p) => p.to_path_buf(),
        None => default_bi_db_path()?,
    };
    if !path.exists() {
        return Ok(BiStats {
            db_path: path.to_string_lossy().to_string(),
            ..Default::default()
        });
    }
    let store = BiGraphStore::open(&path)?;
    store.stats()
}

/// Case-insensitive multi-token substring match helper.
/// Topic: prospect intelligence graph
fn matches_query_tokens(haystack: &str, query: &str) -> bool {
    let tokens: Vec<String> = query
        .split_whitespace()
        .map(|t| t.trim().to_ascii_lowercase())
        .filter(|t| t.len() >= 2)
        .collect();
    if tokens.is_empty() {
        return true;
    }
    let hay = haystack.to_ascii_lowercase();
    tokens.iter().all(|t| hay.contains(t))
}

/// Searches `prospect_graph.redb` for investors ranked by `funding_score`, excluding suppressed keys.
/// Topic: prospect intelligence graph
pub fn search_bi_investors(
    db_path: Option<&Path>,
    filter: &BiQueryFilter,
) -> Result<Vec<BiInvestor>, String> {
    let path = match db_path {
        Some(p) => p.to_path_buf(),
        None => default_bi_db_path()?,
    };
    if !path.exists() {
        return Ok(Vec::new());
    }
    let store = BiGraphStore::open(&path)?;
    let supps = store.list_suppressions()?;
    let limit = if filter.limit == 0 { 25 } else { filter.limit.clamp(1, 200) };

    let mut rows: Vec<BiInvestor> = store
        .list_investors()?
        .into_iter()
        .filter(|inv| {
            !supps.contains(&inv.id.to_ascii_lowercase())
                && (inv.domain.is_empty() || !supps.contains(&inv.domain.to_ascii_lowercase()))
        })
        .filter(|inv| inv.funding_score >= filter.min_score)
        .filter(|inv| {
            let hay = format!(
                "{} {} {} {} {} {} {}",
                inv.name,
                inv.domain,
                inv.geography,
                inv.stages.join(" "),
                inv.sectors.join(" "),
                inv.thesis,
                inv.partners.join(" ")
            );
            matches_query_tokens(&hay, &filter.query)
        })
        .collect();

    rows.sort_by(|a, b| {
        b.funding_score
            .cmp(&a.funding_score)
            .then_with(|| a.name.cmp(&b.name))
    });
    rows.truncate(limit);
    Ok(rows)
}

/// Searches `prospect_graph.redb` for organizations ranked by Sales or Partnerships fit score.
/// Topic: prospect intelligence graph
pub fn search_bi_organizations(
    db_path: Option<&Path>,
    filter: &BiQueryFilter,
) -> Result<Vec<BiOrganization>, String> {
    let path = match db_path {
        Some(p) => p.to_path_buf(),
        None => default_bi_db_path()?,
    };
    if !path.exists() {
        return Ok(Vec::new());
    }
    let store = BiGraphStore::open(&path)?;
    let supps = store.list_suppressions()?;
    let limit = if filter.limit == 0 { 25 } else { filter.limit.clamp(1, 200) };
    let partner_mode = filter.segment == Some(BiSegment::Partnerships);

    let mut rows: Vec<BiOrganization> = store
        .list_organizations()?
        .into_iter()
        .filter(|o| {
            !supps.contains(&o.id.to_ascii_lowercase())
                && (o.domain.is_empty() || !supps.contains(&o.domain.to_ascii_lowercase()))
        })
        .filter(|o| !filter.hiring_only || o.is_hiring)
        .filter(|o| !filter.ai_only || o.ai_adopted)
        .filter(|o| {
            let sc = if partner_mode {
                o.partnership_score
            } else {
                o.sales_score
            };
            sc >= filter.min_score
        })
        .filter(|o| {
            let hay = format!(
                "{} {} {} {} {} {} {}",
                o.name,
                o.domain,
                o.segment,
                o.geography,
                o.industry,
                o.description,
                o.tags.join(" ")
            );
            matches_query_tokens(&hay, &filter.query)
        })
        .collect();

    rows.sort_by(|a, b| {
        let sa = if partner_mode { a.partnership_score } else { a.sales_score };
        let sb = if partner_mode { b.partnership_score } else { b.sales_score };
        sb.cmp(&sa).then_with(|| a.name.cmp(&b.name))
    });
    rows.truncate(limit);
    Ok(rows)
}

/// Searches `prospect_graph.redb` for live hiring, funding, and AI adoption opportunities.
/// Topic: prospect intelligence graph
pub fn search_bi_opportunities(
    db_path: Option<&Path>,
    filter: &BiQueryFilter,
) -> Result<Vec<BiOpportunity>, String> {
    let path = match db_path {
        Some(p) => p.to_path_buf(),
        None => default_bi_db_path()?,
    };
    if !path.exists() {
        return Ok(Vec::new());
    }
    let store = BiGraphStore::open(&path)?;
    let limit = if filter.limit == 0 { 25 } else { filter.limit.clamp(1, 200) };

    let mut rows: Vec<BiOpportunity> = store
        .list_opportunities()?
        .into_iter()
        .filter(|o| o.fit_score >= filter.min_score)
        .filter(|o| {
            let hay = format!(
                "{} {} {} {} {}",
                o.org_name, o.event_type, o.title, o.evidence_excerpt, o.source_name
            );
            matches_query_tokens(&hay, &filter.query)
        })
        .collect();

    rows.sort_by(|a, b| {
        b.fit_score
            .cmp(&a.fit_score)
            .then_with(|| b.observed_unix.cmp(&a.observed_unix))
    });
    rows.truncate(limit);
    Ok(rows)
}

/// Returns all directed graph edges touching `entity_id`.
/// Topic: prospect intelligence graph
pub fn bi_edges_for(db_path: Option<&Path>, entity_id: &str) -> Result<Vec<BiGraphEdge>, String> {
    let path = match db_path {
        Some(p) => p.to_path_buf(),
        None => default_bi_db_path()?,
    };
    if !path.exists() {
        return Ok(Vec::new());
    }
    let store = BiGraphStore::open(&path)?;
    let needle = entity_id.trim();
    Ok(store
        .list_edges()?
        .into_iter()
        .filter(|e| e.from_id == needle || e.to_id == needle)
        .collect())
}

/// Puts one `NodeKind::Tag` (`kind: "tag"`) entity node into Inmem's live Knowledge Graph on `:9180`.
/// Topic: prospect intelligence graph
fn put_inmem_graph_node(
    client: &ureq::Agent,
    tok: Option<&str>,
    scope: &str,
    title: &str,
    payload: Value,
    edges: Vec<Value>,
) -> Result<String, String> {
    // Use canonical `engine_api::memory::graph_nodes()` instead of non-existent `engine_api::inmem::BASE`.
    let url = engine_api::memory::graph_nodes();
    let mut body = serde_json::Map::new();
    body.insert("scope".into(), json!(scope));
    body.insert("kind".into(), json!("tag"));
    body.insert("title".into(), json!(title));
    body.insert("payload".into(), payload);
    if !edges.is_empty() {
        body.insert("edges".into(), Value::Array(edges));
    }
    let resp = post_json(client, &url, Value::Object(body), tok)?;
    resp.get("node_id")
        .and_then(Value::as_str)
        .map(String::from)
        .ok_or_else(|| format!("graph/nodes did not return node_id: {resp}"))
}

/// Idempotently syncs the highest-scoring Investors, Organizations, and Live Opportunities
/// (plus `EdgeKind::RelatedTo = 9` links) from `prospect_graph.redb` into Inmem's live Knowledge
/// Graph (`POST /v1/memory/graph/nodes`) so Uma and Memory › Graph can traverse them natively.
/// Topic: prospect intelligence graph
pub fn sync_bi_to_inmem_graph(
    db_path: Option<&Path>,
    scope: &str,
    max_investors: usize,
    max_orgs: usize,
    max_opps: usize,
) -> Result<BiSyncReport, String> {
    let path = match db_path {
        Some(p) => p.to_path_buf(),
        None => default_bi_db_path()?,
    };
    let store = BiGraphStore::open(&path)?;
    let client = client_with_timeout(10_000);
    let tok = read_owner_token();
    let scope_clean = if scope.trim().is_empty() {
        "personal"
    } else {
        scope.trim()
    };

    let mut report = BiSyncReport {
        scope: scope_clean.to_string(),
        ..Default::default()
    };
    let mut bi_to_node: HashMap<String, String> = HashMap::new();

    // 1. Sync top-scored Investors into Inmem Knowledge Graph (using `sort_by_key` for strict clippy).
    let mut investors = store.list_investors()?;
    investors.sort_by_key(|a| std::cmp::Reverse(a.funding_score));
    let mut updated_invs = Vec::new();
    for mut inv in investors.into_iter().take(max_investors) {
        if let Some(ref existing_nid) = inv.inmem_node_id {
            bi_to_node.insert(inv.id.clone(), existing_nid.clone());
            report.skipped_existing += 1;
            continue;
        }
        let content = format!(
            "Investor {} ({}) | Stages: {} | Sectors: {} | Pitch: {} | Thesis: {}",
            inv.name,
            inv.geography,
            inv.stages.join(", "),
            inv.sectors.join(", "),
            inv.pitch_url.as_deref().unwrap_or(&inv.website),
            inv.thesis.chars().take(240).collect::<String>()
        );
        let payload = json!({
            "bi_id": inv.id,
            "pool": "investors",
            "entity_type": "investor",
            "domain": inv.domain,
            "funding_score": inv.funding_score,
            "stages": inv.stages,
            "sectors": inv.sectors,
            "pitch_url": inv.pitch_url,
            "website": inv.website,
            "content": content,
        });
        match put_inmem_graph_node(
            &client,
            tok.as_deref(),
            scope_clean,
            &format!("Investor: {}", inv.name),
            payload,
            vec![],
        ) {
            Ok(nid) => {
                bi_to_node.insert(inv.id.clone(), nid.clone());
                inv.inmem_node_id = Some(nid);
                updated_invs.push(inv);
                report.investors_synced += 1;
            }
            Err(e) => {
                report.errors.push(format!("{}: {e}", inv.id));
                if report.errors.len() >= 10 {
                    break;
                }
            }
        }
    }
    let _ = store.upsert_investors(updated_invs);

    // 2. Sync top-scored Organizations into Inmem Knowledge Graph (using `sort_by_key` for strict clippy).
    let mut orgs = store.list_organizations()?;
    orgs.sort_by_key(|a| std::cmp::Reverse(a.sales_score));
    let mut updated_orgs = Vec::new();
    for mut org in orgs.into_iter().take(max_orgs) {
        if let Some(ref existing_nid) = org.inmem_node_id {
            bi_to_node.insert(org.id.clone(), existing_nid.clone());
            report.skipped_existing += 1;
            continue;
        }
        let content = format!(
            "Company {} ({}) | Segment: {} | Hiring: {} | AI: {} | Website: {} | {}",
            org.name,
            org.geography,
            org.segment,
            org.is_hiring,
            org.ai_adopted,
            org.website,
            org.description.chars().take(240).collect::<String>()
        );
        let payload = json!({
            "bi_id": org.id,
            "pool": "users_customers",
            "entity_type": "organization",
            "domain": org.domain,
            "segment": org.segment,
            "sales_score": org.sales_score,
            "partnership_score": org.partnership_score,
            "is_hiring": org.is_hiring,
            "ai_adopted": org.ai_adopted,
            "website": org.website,
            "content": content,
        });
        match put_inmem_graph_node(
            &client,
            tok.as_deref(),
            scope_clean,
            &format!("User/Company: {}", org.name),
            payload,
            vec![],
        ) {
            Ok(nid) => {
                bi_to_node.insert(org.id.clone(), nid.clone());
                org.inmem_node_id = Some(nid);
                updated_orgs.push(org);
                report.organizations_synced += 1;
            }
            Err(e) => {
                report.errors.push(format!("{}: {e}", org.id));
                if report.errors.len() >= 10 {
                    break;
                }
            }
        }
    }
    let _ = store.upsert_organizations(updated_orgs);

    // 3. Sync top-scored Opportunities linked to their parent organization node via `EdgeKind::RelatedTo = 9`.
    let mut opps = store.list_opportunities()?;
    opps.sort_by_key(|a| std::cmp::Reverse(a.fit_score));
    let mut updated_opps = Vec::new();
    for mut opp in opps.into_iter().take(max_opps) {
        if opp.inmem_node_id.is_some() {
            report.skipped_existing += 1;
            continue;
        }
        let mut edges = Vec::new();
        if let Some(parent_nid) = bi_to_node.get(&opp.org_id) {
            edges.push(json!({ "to": parent_nid, "kind": 9, "weight": 1.0 }));
        }
        let content = format!(
            "Signal [{}] {} ({}) | Source: {} | {}",
            opp.event_type, opp.title, opp.org_name, opp.source_name, opp.evidence_excerpt
        );
        let payload = json!({
            "bi_id": opp.id,
            "entity_type": "opportunity",
            "event_type": opp.event_type,
            "org_id": opp.org_id,
            "fit_score": opp.fit_score,
            "source_url": opp.source_url,
            "content": content,
        });
        let had_edge = !edges.is_empty();
        match put_inmem_graph_node(
            &client,
            tok.as_deref(),
            scope_clean,
            &format!("Signal: {}", opp.title.chars().take(80).collect::<String>()),
            payload,
            edges,
        ) {
            Ok(nid) => {
                opp.inmem_node_id = Some(nid);
                updated_opps.push(opp);
                report.opportunities_synced += 1;
                if had_edge {
                    report.edges_linked += 1;
                }
            }
            Err(e) => {
                report.errors.push(format!("{}: {e}", opp.id));
                if report.errors.len() >= 10 {
                    break;
                }
            }
        }
    }
    let _ = store.upsert_opportunities(updated_opps);

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies multi-token matching and missing-DB graceful zero stats / empty query behavior
    /// without mixing investors and user companies.
    /// Topic: tests
    #[test]
    fn query_handles_missing_db_and_token_filtering() {
        assert!(matches_query_tokens("Seed AI Developer Tools VC", "ai developer"));
        assert!(!matches_query_tokens("Seed Bio VC", "ai developer"));

        let missing = std::env::temp_dir().join("watchman-bi-does-not-exist-test.redb");
        let _ = std::fs::remove_file(&missing);
        let st = bi_graph_stats(Some(&missing)).expect("missing stats ok");
        assert_eq!(st.investors, 0);
        assert_eq!(st.organizations, 0);
        assert!(search_bi_investors(Some(&missing), &BiQueryFilter::default()).expect("inv").is_empty());
        assert!(search_bi_organizations(Some(&missing), &BiQueryFilter::default()).expect("org").is_empty());
    }
}
