//! Unit tests for `prospect_graph.redb` schema, strict Investor vs. User/Company separation,
//! deduplicating merges, 3-axis scoring, and suppression filtering.
//!
//! Topic: tests

use super::*;

/// Verifies domain normalization, deduplicating merges, strict separation between `bi_investors`
/// and `bi_organizations` (users/customers), 3-axis scoring, and suppression filtering.
/// Topic: tests
#[test]
fn separates_investors_from_users_and_dedupes_prospect_graph_redb() {
    assert_eq!(normalize_domain("https://www.Anthropic.com/about"), "anthropic.com");
    assert_eq!(normalize_domain("https://linkedin.com/company/acme"), "");
    assert_eq!(slugify(".406 Ventures!"), "406-ventures");

    let tmp = std::env::temp_dir().join(format!(
        "watchman-bi-graph-test-{}.redb",
        crate::current_unix_ms()
    ));
    let store = BiGraphStore::open(&tmp).expect("open bi redb");

    // 1. Insert a User/Customer company into `bi_organizations` across two sources.
    let mut org1 = BiOrganization {
        id: "org:acme.ai".into(),
        domain: "acme.ai".into(),
        name: "Acme AI".into(),
        segment: "ai_infra".into(),
        industry: "AI Infrastructure".into(),
        description: "GPU orchestration for coding agents".into(),
        website: "https://acme.ai".into(),
        is_hiring: true,
        ..Default::default()
    };
    org1.source_ids.insert("yc_oss".into(), "123".into());
    let mut org2 = BiOrganization {
        id: "org:acme.ai".into(),
        domain: "acme.ai".into(),
        name: "Acme AI".into(),
        ai_adopted: true,
        ..Default::default()
    };
    org2.source_ids.insert("dealroom".into(), "acme".into());

    store.upsert_organizations(vec![org1]).expect("insert org1");
    store.upsert_organizations(vec![org2]).expect("merge org2");

    // 2. Insert a VC into `bi_investors` (strictly separate pool from users/customers).
    let inv = BiInvestor {
        id: "inv:seedvc.com".into(),
        domain: "seedvc.com".into(),
        name: "Seed DevTools Ventures".into(),
        firm_type: "VC".into(),
        stages: vec!["Seed".into()],
        sectors: vec!["AI".into(), "Developer Tools".into()],
        thesis: "Backing developer tools and AI infrastructure at seed.".into(),
        pitch_url: Some("https://seedvc.com/pitch".into()),
        ..Default::default()
    };
    store.upsert_investors(vec![inv]).expect("insert investor");

    // Verify strict separation: investor search never returns user companies and vice versa.
    let inv_hits = search_bi_investors(Some(&tmp), &BiQueryFilter::default()).expect("inv search");
    let org_hits =
        search_bi_organizations(Some(&tmp), &BiQueryFilter::default()).expect("org search");
    assert_eq!(inv_hits.len(), 1);
    assert_eq!(inv_hits[0].id, "inv:seedvc.com");
    assert!(inv_hits[0].funding_score >= 60);

    assert_eq!(org_hits.len(), 1);
    assert_eq!(org_hits[0].id, "org:acme.ai");
    assert!(org_hits[0].is_hiring && org_hits[0].ai_adopted);
    assert_eq!(org_hits[0].source_ids.len(), 2);
    assert!(org_hits[0].sales_score >= 80);

    // Verify opt-out suppression excludes suppressed domains cleanly.
    store.add_suppression("acme.ai", "owner opt-out").expect("suppress");
    let after_supp =
        search_bi_organizations(Some(&tmp), &BiQueryFilter::default()).expect("after supp");
    assert!(after_supp.is_empty());

    drop(store);
    let _ = std::fs::remove_file(&tmp);
}

/// Verifies `parse_awesome_oss_vcs_markdown` parses rows without leading `|` delimiters,
/// skips header/separator lines, and extracts clean portfolio company names.
/// Topic: tests
#[test]
fn parses_awesome_oss_vcs_markdown_rows_without_leading_pipe() {
    let md = "\
|VC|Stage|Ticket size|HQ|Exemplary investments|
|:-------|:------|:----------|:----------:|:------------:|
[Abstraction Capital](https://abstraction.vc/) | Pre-Seed/Seed | $0.1-4M | US | [Buf](https://buf.build/), [Wasp](https://wasp.sh/) |
[OSS Capital](https://oss.capital/)* | Pre-Seed/Seed | $0.1-6M | US | [Cal.com](https://cal.com/), [MindsDB](https://mindsdb.com/) |
";
    let parsed = super::ingest::parse_awesome_oss_vcs_markdown(md, 1_700_000_000);
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].id, "inv:abstraction.vc");
    assert_eq!(parsed[0].name, "Abstraction Capital");
    assert_eq!(parsed[0].portfolio, vec!["Buf".to_string(), "Wasp".to_string()]);
    assert_eq!(parsed[1].id, "inv:oss.capital");
    assert_eq!(parsed[1].name, "OSS Capital");
}

/// Verifies `build_bi_campaign_import_payload` strictly separates Investors (`inv:*`) from
/// Users/Customer Companies (`org:*`) and rejects invalid/mixed pool selectors.
/// Topic: tests
#[test]
fn builds_strictly_separated_bi_campaign_import_payloads() {
    let tmp = std::env::temp_dir().join(format!(
        "watchman-bi-campaign-sep-{}.redb",
        crate::current_unix_ms()
    ));
    let store = BiGraphStore::open(&tmp).expect("open tmp bi redb");
    store
        .upsert_investors(vec![BiInvestor {
            id: "inv:accel.com".into(),
            domain: "accel.com".into(),
            name: "Accel".into(),
            firm_type: "VC".into(),
            portfolio: vec!["Anthropic".into(), "Snyk".into()],
            ..Default::default()
        }])
        .expect("insert inv");
    store
        .upsert_organizations(vec![BiOrganization {
            id: "org:browser-use.com".into(),
            domain: "browser-use.com".into(),
            name: "Browser Use".into(),
            segment: "ai_infra".into(),
            is_hiring: true,
            ai_adopted: true,
            ..Default::default()
        }])
        .expect("insert org");

    let inv_payload = build_bi_campaign_import_payload(
        Some(&tmp),
        &BiCampaignQueueOptions {
            pool: "investors".into(),
            project_name: "Watchman-RUST".into(),
            limit: 10,
            ..Default::default()
        },
    )
    .expect("inv campaign payload");
    assert_eq!(inv_payload["pool"], "investors");
    let inv_items = inv_payload["items"].as_array().unwrap();
    assert_eq!(inv_items.len(), 1);
    assert_eq!(inv_items[0]["bi_id"], "inv:accel.com");

    let usr_payload = build_bi_campaign_import_payload(
        Some(&tmp),
        &BiCampaignQueueOptions {
            pool: "users".into(),
            project_name: "Watchman-RUST".into(),
            limit: 10,
            ..Default::default()
        },
    )
    .expect("usr campaign payload");
    assert_eq!(usr_payload["pool"], "users_customers");
    let usr_items = usr_payload["items"].as_array().unwrap();
    assert_eq!(usr_items.len(), 1);
    assert_eq!(usr_items[0]["bi_id"], "org:browser-use.com");

    assert!(
        build_bi_campaign_import_payload(
            Some(&tmp),
            &BiCampaignQueueOptions {
                pool: "mixed".into(),
                ..Default::default()
            }
        )
        .is_err()
    );

    drop(store);
    let _ = std::fs::remove_file(&tmp);
}
