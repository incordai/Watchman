//! Exact 1:1 Rust HTTP client for `D:\Projects\watchman\src\features\team\model\teamEngine.ts`.
//! Every endpoint comes from `engine_api::{teams, p2p, owner}` — zero hardcoded `/v1/` paths, zero mocks.

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::engine_api;
use crate::http::{
    b64_decode, b64_encode, client_with_timeout, delete_json, get_json, post_json, read_owner_token,
};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TeamRecord {
    pub id: String,
    pub name: String,
    pub owner_id: String,
    pub role: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TeamMemberRecord {
    pub user_id: String,
    pub email: String,
    pub role: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TeamInviteCode {
    pub code: String,
    pub uses: u64,
    pub expires_in_hours: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TeamJoinedRecord {
    pub team_id: String,
    pub name: String,
    pub role: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TeamGrantsRecord {
    pub chat: bool,
    pub memory: bool,
    pub decisions: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct P2pBindingRecord {
    pub team_id: String,
    pub folder: String,
    pub project: String,
    pub bound_at: u64,
    pub has_key: bool,
    pub code_match: Option<u64>,
    pub code_mismatch: bool,
    pub removed: bool,
    pub grants: Option<TeamGrantsRecord>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct P2pBindingsSnapshot {
    pub node_id: String,
    pub member_id: String,
    pub bindings: Vec<P2pBindingRecord>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TeamPeerRecord {
    pub node_id: String,
    pub addr: String,
    pub scope: String,
    pub country: Option<String>,
    pub relay_only: bool,
    pub role: String,
    pub can_write: bool,
    pub compatible: bool,
    pub healthy: bool,
    pub last_seen_ms: u64,
    pub paused: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SelfNodeRecord {
    pub node_id: String,
    pub addr: String,
    pub relay_only: bool,
    pub scope: String,
    pub country: Option<String>,
    pub country_from: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TeamPeersSnapshot {
    pub team_id: String,
    pub bound: bool,
    pub geo_enabled: bool,
    pub self_node: Option<SelfNodeRecord>,
    pub peers: Vec<TeamPeerRecord>,
}

impl TeamPeersSnapshot {
    pub fn device_syncing(&self, node_id: &str) -> bool {
        if !self.bound || node_id.is_empty() {
            return false;
        }
        if self.self_node.as_ref().map(|s| s.node_id.as_str()) != Some(node_id) {
            return false;
        }
        self.peers.is_empty()
            || self
                .peers
                .iter()
                .any(|p| p.compatible && (p.relay_only || p.healthy))
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MergeCandidateRecord {
    pub conv_id: String,
    pub file: String,
    pub versions: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CodeVersionRecord {
    pub chunk: String,
    pub symbol: String,
    pub author_id: String,
    pub mine: bool,
    pub at: u64,
    pub preview: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MergeProposalRecord {
    pub id: String,
    pub file: String,
    pub by: String,
    pub at: u64,
    pub keep: Vec<String>,
    pub effective: bool,
    pub approved_by: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MergeStateSnapshot {
    pub policy: String, // "owner" | "all"
    pub owner_id: String,
    pub writers: Vec<String>,
    pub proposals: Vec<MergeProposalRecord>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OwnerKeySnapshot {
    pub has_key: bool,
    pub key: String,
    pub withheld: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InviteBundle {
    pub kind: Option<String>, // "crew" | "owner"
    pub code: String,
    pub team_key: String,
    pub owner_key: String,
}

fn s_field(v: &Value, k: &str) -> String {
    v.get(k)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn u_field(v: &Value, k: &str) -> u64 {
    v.get(k).and_then(Value::as_u64).unwrap_or(0)
}

fn b_field(v: &Value, k: &str) -> bool {
    v.get(k).and_then(Value::as_bool).unwrap_or(false)
}

fn team_tok() -> Option<String> {
    read_owner_token()
}

/// A team key: 32 bytes base64 — 44 characters ending in `=`.
pub fn looks_like_team_key(s: &str) -> bool {
    let t = s.trim();
    t.len() == 44
        && t.ends_with('=')
        && t[..43]
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
}

/// An owner's node key: 64 hex characters.
pub fn looks_like_node_key(s: &str) -> bool {
    let t = s.trim();
    t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Packs an invite code + team key (+ optional owner key) into the exact same base64 JSON bundle
/// as `teamEngine.ts`'s `makeBundle`, so codes interoperate across apps.
pub fn make_invite_bundle(code: &str, team_key: &str, kind: &str, owner_key: &str) -> String {
    if team_key.is_empty() {
        return code.to_string();
    }
    let mut obj = json!({
        "t": kind,
        "c": code,
        "k": team_key,
    });
    if !owner_key.is_empty() {
        obj["o"] = Value::String(owner_key.to_string());
    }
    b64_encode(obj.to_string().as_bytes())
}

/// Decodes a bundle produced by `make_invite_bundle` (stripping optional `INCORD-CREW-`/`INCORD-OWNER-` prefix)
/// or returns a bare code.
pub fn read_invite_bundle(raw: &str) -> InviteBundle {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix("INCORD-CREW-")
        .or_else(|| trimmed.strip_prefix("INCORD-OWNER-"))
        .or_else(|| trimmed.strip_prefix("incord-crew-"))
        .or_else(|| trimmed.strip_prefix("incord-owner-"))
        .unwrap_or(trimmed);
    if let Ok(bytes) = b64_decode(stripped)
        && let Ok(v) = serde_json::from_slice::<Value>(&bytes) {
            let code = s_field(&v, "c");
            if !code.is_empty() {
                let t = s_field(&v, "t");
                let kind = if t == "crew" || t == "owner" {
                    Some(t)
                } else {
                    None
                };
                return InviteBundle {
                    kind,
                    code,
                    team_key: s_field(&v, "k"),
                    owner_key: s_field(&v, "o"),
                };
            }
        }
    InviteBundle {
        kind: None,
        code: stripped.to_string(),
        team_key: String::new(),
        owner_key: String::new(),
    }
}

pub fn fetch_teams_typed() -> Result<Vec<TeamRecord>, String> {
    let client = client_with_timeout(5_000);
    let tok = team_tok();
    let v = get_json(&client, &engine_api::teams::list(), tok.as_deref())?;
    Ok(v.get("teams")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|t| TeamRecord {
                    id: s_field(t, "id"),
                    name: s_field(t, "name"),
                    owner_id: s_field(t, "owner_id"),
                    role: s_field(t, "role"),
                })
                .filter(|t| !t.id.is_empty())
                .collect()
        })
        .unwrap_or_default())
}

pub fn create_team_live(name: &str, folder: &str) -> Result<Value, String> {
    let client = client_with_timeout(8_000);
    let tok = team_tok();
    post_json(
        &client,
        &engine_api::teams::list(),
        json!({ "name": name.trim(), "folder": folder.trim() }),
        tok.as_deref(),
    )
}

pub fn delete_team_live(id: &str) -> Result<(), String> {
    let client = client_with_timeout(8_000);
    let tok = team_tok();
    let _ = delete_json(&client, &engine_api::teams::team(id), tok.as_deref())?;
    Ok(())
}

pub fn fetch_team_members_live(id: &str) -> Result<Vec<TeamMemberRecord>, String> {
    let client = client_with_timeout(5_000);
    let tok = team_tok();
    let v = get_json(&client, &engine_api::teams::members(id), tok.as_deref())?;
    Ok(v.get("members")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|m| TeamMemberRecord {
                    user_id: s_field(m, "user_id"),
                    email: s_field(m, "email"),
                    role: s_field(m, "role"),
                })
                .filter(|m| !m.user_id.is_empty())
                .collect()
        })
        .unwrap_or_default())
}

pub fn add_team_member_live(id: &str, email: &str) -> Result<String, String> {
    let client = client_with_timeout(6_000);
    let tok = team_tok();
    let v = post_json(
        &client,
        &engine_api::teams::members(id),
        json!({ "email": email.trim() }),
        tok.as_deref(),
    )?;
    Ok(s_field(&v, "added"))
}

pub fn remove_team_member_live(id: &str, user_id: &str) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let tok = team_tok();
    let _ = delete_json(&client, &engine_api::teams::member(id, user_id), tok.as_deref())?;
    Ok(())
}

pub fn set_team_member_role_live(id: &str, user_id: &str, role: &str) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let tok = team_tok();
    let _ = post_json(
        &client,
        &engine_api::teams::member_role(id, user_id),
        json!({ "role": role }),
        tok.as_deref(),
    )?;
    Ok(())
}

pub fn set_team_merge_policy_live(id: &str, policy: &str) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let tok = team_tok();
    let _ = post_json(
        &client,
        &engine_api::teams::merge_policy(id),
        json!({ "policy": policy }),
        tok.as_deref(),
    )?;
    Ok(())
}

pub fn create_team_invite_live(
    id: &str,
    uses: u64,
    ttl_hours: u64,
    owner_device: bool,
) -> Result<TeamInviteCode, String> {
    let client = client_with_timeout(6_000);
    let tok = team_tok();
    let url = if owner_device {
        engine_api::teams::owner_invites(id)
    } else {
        engine_api::teams::invites(id)
    };
    let v = post_json(
        &client,
        &url,
        json!({ "uses": uses, "ttl_hours": ttl_hours }),
        tok.as_deref(),
    )?;
    Ok(TeamInviteCode {
        code: s_field(&v, "code"),
        uses: u_field(&v, "uses"),
        expires_in_hours: u_field(&v, "expires_in_hours"),
    })
}

pub fn join_team_with_code_live(code: &str) -> Result<TeamJoinedRecord, String> {
    let client = client_with_timeout(8_000);
    let tok = team_tok();
    let v = post_json(
        &client,
        &engine_api::teams::join(),
        json!({ "code": code.trim() }),
        tok.as_deref(),
    )?;
    Ok(TeamJoinedRecord {
        team_id: s_field(&v, "team_id"),
        name: s_field(&v, "name"),
        role: s_field(&v, "role"),
    })
}

pub fn set_team_sync_paused_live(id: &str, node_id: &str, paused: bool) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let tok = team_tok();
    let v = post_json(
        &client,
        &engine_api::teams::sync_pause(id),
        json!({ "node_id": node_id, "paused": paused }),
        tok.as_deref(),
    )?;
    if let Some(err) = v.get("error").and_then(Value::as_str).filter(|e| !e.is_empty()) {
        return Err(err.to_string());
    }
    Ok(())
}

pub fn fetch_p2p_bindings_live() -> Result<P2pBindingsSnapshot, String> {
    let client = client_with_timeout(4_000);
    let tok = team_tok();
    let v = get_json(&client, &engine_api::p2p::bindings(), tok.as_deref())?;
    let bindings = v
        .get("bindings")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|r| {
                    let grants = r.get("grants").and_then(Value::as_object).map(|g| {
                        TeamGrantsRecord {
                            chat: g.get("chat").and_then(Value::as_bool).unwrap_or(false),
                            memory: g.get("memory").and_then(Value::as_bool).unwrap_or(false),
                            decisions: g
                                .get("decisions")
                                .and_then(Value::as_bool)
                                .unwrap_or(false),
                        }
                    });
                    P2pBindingRecord {
                        team_id: s_field(r, "team_id"),
                        folder: s_field(r, "folder"),
                        project: s_field(r, "project"),
                        bound_at: u_field(r, "bound_at"),
                        has_key: b_field(r, "has_key"),
                        code_match: r.get("code_match").and_then(Value::as_u64),
                        code_mismatch: b_field(r, "code_mismatch"),
                        removed: b_field(r, "removed"),
                        grants,
                    }
                })
                .filter(|b| !b.team_id.is_empty())
                .collect()
        })
        .unwrap_or_default();
    Ok(P2pBindingsSnapshot {
        node_id: s_field(&v, "node_id"),
        member_id: s_field(&v, "member_id"),
        bindings,
    })
}

pub fn bind_p2p_folder_live(
    team_id: &str,
    folder: &str,
    team_key: Option<&str>,
    generate_key: bool,
    owner_key: Option<&str>,
) -> Result<Value, String> {
    let client = client_with_timeout(8_000);
    let tok = team_tok();
    let mut body = json!({
        "team_id": team_id.trim(),
        "folder": folder.trim(),
        "generate_key": generate_key,
    });
    if let Some(k) = team_key.map(str::trim).filter(|s| !s.is_empty()) {
        body["team_key"] = Value::String(k.to_string());
    }
    if let Some(o) = owner_key.map(str::trim).filter(|s| !s.is_empty()) {
        body["owner_key"] = Value::String(o.to_string());
    }
    post_json(&client, &engine_api::p2p::bind(), body, tok.as_deref())
}

pub fn unbind_p2p_folder_live(team_id: &str) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let tok = team_tok();
    let _ = post_json(
        &client,
        &engine_api::p2p::unbind(),
        json!({ "team_id": team_id }),
        tok.as_deref(),
    )?;
    Ok(())
}

pub fn reveal_p2p_team_key_live(team_id: &str) -> Result<String, String> {
    let client = client_with_timeout(5_000);
    let tok = team_tok();
    let v = get_json(&client, &engine_api::p2p::team_key(team_id), tok.as_deref())?;
    Ok(s_field(&v, "team_key"))
}

pub fn rotate_p2p_team_key_live(team_id: &str, team_key: Option<&str>) -> Result<bool, String> {
    let client = client_with_timeout(6_000);
    let tok = team_tok();
    let mut body = json!({});
    if let Some(k) = team_key.map(str::trim).filter(|s| !s.is_empty()) {
        body["team_key"] = Value::String(k.to_string());
    }
    let v = post_json(
        &client,
        &engine_api::p2p::rotate_key(team_id),
        body,
        tok.as_deref(),
    )?;
    Ok(b_field(&v, "rotated"))
}

pub fn set_p2p_grants_live(
    team_id: &str,
    memory: Option<bool>,
    chat: Option<bool>,
    decisions: Option<bool>,
) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let tok = team_tok();
    let mut body = json!({});
    if let Some(m) = memory {
        body["memory"] = Value::Bool(m);
    }
    if let Some(c) = chat {
        body["chat"] = Value::Bool(c);
    }
    if let Some(d) = decisions {
        body["decisions"] = Value::Bool(d);
    }
    let _ = post_json(
        &client,
        &engine_api::p2p::grants(team_id),
        body,
        tok.as_deref(),
    )?;
    Ok(())
}

pub fn fetch_p2p_peers_live(team_id: &str) -> Result<TeamPeersSnapshot, String> {
    let client = client_with_timeout(4_000);
    let tok = team_tok();
    let v = get_json(&client, &engine_api::p2p::peers(team_id), tok.as_deref())?;
    let self_node = v.get("self").and_then(Value::as_object).map(|_| {
        let s = &v["self"];
        SelfNodeRecord {
            node_id: s_field(s, "node_id"),
            addr: s_field(s, "addr"),
            relay_only: b_field(s, "relay_only"),
            scope: s_field(s, "scope"),
            country: s
                .get("country")
                .and_then(Value::as_str)
                .filter(|c| !c.is_empty())
                .map(String::from),
            country_from: s
                .get("country_from")
                .or_else(|| s.get("countryFrom"))
                .and_then(Value::as_str)
                .filter(|c| !c.is_empty())
                .map(String::from),
        }
    });
    let peers = v
        .get("peers")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|p| TeamPeerRecord {
                    node_id: s_field(p, "node_id"),
                    addr: s_field(p, "addr"),
                    scope: s_field(p, "scope"),
                    country: p
                        .get("country")
                        .and_then(Value::as_str)
                        .filter(|c| !c.is_empty())
                        .map(String::from),
                    relay_only: b_field(p, "relay_only"),
                    role: s_field(p, "role"),
                    can_write: b_field(p, "can_write"),
                    compatible: p.get("compatible").and_then(Value::as_bool) != Some(false),
                    healthy: p.get("healthy").and_then(Value::as_bool) != Some(false),
                    last_seen_ms: u_field(p, "last_seen_ms"),
                    paused: b_field(p, "paused"),
                })
                .filter(|p| !p.node_id.is_empty())
                .collect()
        })
        .unwrap_or_default();
    Ok(TeamPeersSnapshot {
        team_id: s_field(&v, "team_id"),
        bound: b_field(&v, "bound"),
        geo_enabled: b_field(&v, "geo_enabled"),
        self_node,
        peers,
    })
}

pub fn fetch_p2p_merge_candidates_live(team_id: &str) -> Result<Vec<MergeCandidateRecord>, String> {
    let client = client_with_timeout(5_000);
    let tok = team_tok();
    let v = get_json(&client, &engine_api::p2p::candidates(team_id), tok.as_deref())?;
    Ok(v.get("candidates")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|c| MergeCandidateRecord {
                    conv_id: s_field(c, "conv_id"),
                    file: s_field(c, "file"),
                    versions: u_field(c, "versions"),
                })
                .filter(|c| !c.conv_id.is_empty())
                .collect()
        })
        .unwrap_or_default())
}

pub fn fetch_p2p_merge_state_live(team_id: &str) -> Result<MergeStateSnapshot, String> {
    let client = client_with_timeout(5_000);
    let tok = team_tok();
    let v = get_json(&client, &engine_api::p2p::merges(team_id), tok.as_deref())?;
    let proposals = v
        .get("proposals")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|p| MergeProposalRecord {
                    id: s_field(p, "id"),
                    file: s_field(p, "file"),
                    by: s_field(p, "by"),
                    at: u_field(p, "at"),
                    keep: p
                        .get("keep")
                        .and_then(Value::as_array)
                        .map(|ks| {
                            ks.iter()
                                .filter_map(Value::as_str)
                                .map(String::from)
                                .collect()
                        })
                        .unwrap_or_default(),
                    effective: b_field(p, "effective"),
                    approved_by: p
                        .get("approved_by")
                        .and_then(Value::as_array)
                        .map(|ks| {
                            ks.iter()
                                .filter_map(Value::as_str)
                                .map(String::from)
                                .collect()
                        })
                        .unwrap_or_default(),
                })
                .collect()
        })
        .unwrap_or_default();
    let writers = v
        .get("writers")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    Ok(MergeStateSnapshot {
        policy: if s_field(&v, "merge_policy") == "all" {
            "all".into()
        } else {
            "owner".into()
        },
        owner_id: s_field(&v, "owner_id"),
        writers,
        proposals,
    })
}

pub fn fetch_p2p_code_versions_live(
    team_id: &str,
    conv_id: &str,
) -> Result<Vec<CodeVersionRecord>, String> {
    let client = client_with_timeout(5_000);
    let tok = team_tok();
    let v = get_json(
        &client,
        &engine_api::p2p::versions(team_id, conv_id),
        tok.as_deref(),
    )?;
    Ok(v.get("versions")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|item| CodeVersionRecord {
                    chunk: s_field(item, "chunk"),
                    symbol: s_field(item, "symbol"),
                    author_id: s_field(item, "author_id"),
                    mine: b_field(item, "mine"),
                    at: u_field(item, "at"),
                    preview: s_field(item, "preview"),
                })
                .collect()
        })
        .unwrap_or_default())
}

pub fn propose_p2p_merge_live(
    team_id: &str,
    file: &str,
    keep: &[String],
) -> Result<u64, String> {
    let client = client_with_timeout(6_000);
    let tok = team_tok();
    let v = post_json(
        &client,
        &engine_api::p2p::propose_merge(team_id),
        json!({ "file": file, "keep": keep }),
        tok.as_deref(),
    )?;
    Ok(u_field(&v, "retired_now"))
}

pub fn approve_p2p_merge_live(team_id: &str, proposal_id: &str) -> Result<u64, String> {
    let client = client_with_timeout(6_000);
    let tok = team_tok();
    let v = post_json(
        &client,
        &engine_api::p2p::approve_merge(team_id),
        json!({ "proposal": proposal_id }),
        tok.as_deref(),
    )?;
    Ok(u_field(&v, "retired_now"))
}

pub fn fetch_owner_key_live() -> Result<OwnerKeySnapshot, String> {
    let client = client_with_timeout(4_000);
    let tok = team_tok();
    let v = get_json(&client, &engine_api::owner::key(), tok.as_deref())?;
    let withheld = if b_field(&v, "withheld") {
        let why = s_field(&v, "why");
        if why.is_empty() {
            "withheld".into()
        } else {
            why
        }
    } else {
        String::new()
    };
    Ok(OwnerKeySnapshot {
        has_key: b_field(&v, "has_key"),
        key: s_field(&v, "owner_key"),
        withheld,
    })
}

pub fn set_owner_key_live(owner_key: &str) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let tok = team_tok();
    let _ = post_json(
        &client,
        &engine_api::owner::key(),
        json!({ "owner_key": owner_key.trim() }),
        tok.as_deref(),
    )?;
    Ok(())
}

pub fn fetch_owner_channel_live() -> Result<String, String> {
    let client = client_with_timeout(4_000);
    let tok = team_tok();
    let v = get_json(&client, &engine_api::owner::channel(), tok.as_deref())?;
    Ok(s_field(&v, "pinned"))
}

pub fn set_owner_channel_live(team_id: &str) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let tok = team_tok();
    let _ = post_json(
        &client,
        &engine_api::owner::channel(),
        json!({ "team_id": team_id.trim() }),
        tok.as_deref(),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_team_invite_bundles_and_validates_key_formats() {
        let fake_team_key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
        let fake_node_key = "0123".repeat(16);
        assert!(looks_like_team_key(fake_team_key));
        assert!(!looks_like_team_key(&fake_node_key));
        assert!(looks_like_node_key(&fake_node_key));
        assert!(!looks_like_node_key(fake_team_key));

        let bundle = make_invite_bundle("CODE123", fake_team_key, "owner", "OWNKEY9");
        let parsed = read_invite_bundle(&format!("INCORD-OWNER-{bundle}"));
        assert_eq!(parsed.kind.as_deref(), Some("owner"));
        assert_eq!(parsed.code, "CODE123");
        assert_eq!(parsed.team_key, fake_team_key);
        assert_eq!(parsed.owner_key, "OWNKEY9");

        let bare = read_invite_bundle("BARE-CODE");
        assert_eq!(bare.kind, None);
        assert_eq!(bare.code, "BARE-CODE");
    }
}
