//! Local-first Business Intelligence & Prospect Knowledge Graph (`prospect_graph.redb`)
//! built from open/documented public directories and live opportunity feeds, synced with
//! Inmem's Knowledge Graph (`POST /v1/memory/graph/nodes`) and kept fresh via scheduled
//! incremental delta refreshes.
//!
//! Topic: prospect intelligence graph

#![deny(unsafe_code)]

pub mod ingest;
pub mod query;
pub mod schema;
// Dedicated unit tests verifying Investor vs. User/Company table separation & redb roundtrip.
#[cfg(test)]
mod tests;

use std::path::PathBuf;

pub use ingest::{
    ingest_ats_job_boards, run_bi_delta_refresh, run_bi_full_build,
    run_bi_delta_refresh_if_due,
};
// Re-export Prospect Intelligence Graph queries, Inmem Graph sync, and strictly separated
// Inagent campaign queue / playbook / reply-on-reply / follow-up / outcome helpers.
pub use query::{
    BiCampaignQueueOptions, BiQueryFilter, BiQueryHits, bi_edges_for, bi_graph_stats,
    build_bi_campaign_import_payload, list_outreach_playbooks, process_outreach_reply,
    queue_bi_campaign_to_inagent, record_outreach_outcome, run_outreach_followups,
    search_bi_investors, search_bi_opportunities, search_bi_organizations, sync_bi_to_inmem_graph,
    upsert_outreach_playbook,
};
pub use schema::{
    BiGraphEdge, BiGraphStore, BiIngestReport, BiInvestor, BiOpportunity, BiOrganization,
    BiRepresentative, BiSegment, BiSourceCursor, BiStats, BiSyncReport, normalize_domain,
    score_investor_funding, score_organization_partnerships, score_organization_sales, slugify,
};

/// Default filename for the portable Business Intelligence prospect graph `redb` database.
/// Topic: prospect intelligence graph
pub const BI_DB_FILENAME: &str = "prospect_graph.redb";

/// Resolves the active `prospect_graph.redb` file path, honoring `WATCHMAN_BI_DB_PATH` override
/// or defaulting to `<watchman_data_dir>/prospect_graph.redb`.
/// Topic: prospect intelligence graph
pub fn default_bi_db_path() -> Result<PathBuf, String> {
    if let Ok(raw) = std::env::var("WATCHMAN_BI_DB_PATH") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }
    let dir = crate::providers::watchman_data_dir()
        .ok_or_else(|| "Unable to resolve Watchman data directory for prospect_graph.redb".to_string())?;
    Ok(dir.join(BI_DB_FILENAME))
}
