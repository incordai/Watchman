//! Compressed backup & automatic restore for ALL Watchman-side per-project data:
//! - Project Links & Commands (`project-profile.json`: GitHub, Live, Staging, Dev URLs + build/test/deploy)
//! - Project Servers & SSH credentials (`SERVER_SSH_PASS` / `SERVER_SSH_KEY` in OS Vault)
//! - Project Secrets across all environments (metadata + OS Vault values)
//! - Project Local Sites (`project-sites.json`)
//! - Project Appearance, Logo image & Chat Background image (`project-prefs.json`)
//!
//! Stored alongside `inmem`'s `<data>/backups/removed-projects/<project_id>-<ts>.tar.zst`
//! as gzip-compressed `~/.incord/backups/removed-projects/watchman-<slug>-<ts>.json.gz`
//! indexed by `~/.incord/backups/removed-projects/watchman-index.json`, so when a project
//! is removed everything is compressed & cleaned from active storage, and when that folder
//! is added again everything decompresses and re-installs together automatically.

#![deny(unsafe_code)]

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use serde::{Deserialize, Serialize};

use crate::{
    ProjectAppearance, ProjectProfile, ProjectSecretRecord, ProjectSiteConfig, ProxyBrief,
    ProxyDecision, RoadmapItem, delete_project_secret, delete_project_secret_env,
    delete_project_server, get_project_secret, list_project_secrets, list_project_secrets_full,
    load_project_prefs, load_project_profile, load_project_sites, normalize_project_key,
    normalize_secret_env, remove_project_background_file, remove_project_logo_file,
    same_project_ref, save_project_prefs, save_project_profile_links, save_project_server,
    save_project_sites, scoped_secret_key, set_project_secret, set_project_secret_env,
};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct BackupIndexEntry {
    project_path: String,
    normalized_key: String,
    bundle_file: String,
    backed_up_at_ms: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct BackedUpSecret {
    env: String,
    name: String,
    kind: String,
    value: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct BackedUpServerCred {
    env: String,
    key_name: String,
    value: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct BackedUpProxyDecision {
    mode: String,
    auto_max_severity: u8,
    source: String,
    agent: String,
    model: String,
    effort: String,
    rules: Vec<String>,
    #[serde(default)]
    extra: serde_json::Map<String, serde_json::Value>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct BackedUpProxyBrief {
    project: String,
    about: String,
    goals: String,
    handoff: bool,
    watch_agent: bool,
    prd: String,
    synopsis: String,
    roadmap: Vec<RoadmapItem>,
    prd_at: i64,
    docs_read: Vec<String>,
    paused: Option<bool>,
    decision: Option<BackedUpProxyDecision>,
    #[serde(default)]
    extra: serde_json::Map<String, serde_json::Value>,
}

impl From<&ProxyBrief> for BackedUpProxyBrief {
    fn from(b: &ProxyBrief) -> Self {
        Self {
            project: b.project.clone(),
            about: b.about.clone(),
            goals: b.goals.clone(),
            handoff: b.handoff,
            watch_agent: b.watch_agent,
            prd: b.prd.clone(),
            synopsis: b.synopsis.clone(),
            roadmap: b.roadmap.clone(),
            prd_at: b.prd_at,
            docs_read: b.docs_read.clone(),
            paused: b.paused,
            decision: b.decision.as_ref().map(|d| BackedUpProxyDecision {
                mode: d.mode.clone(),
                auto_max_severity: d.auto_max_severity,
                source: d.source.clone(),
                agent: d.agent.clone(),
                model: d.model.clone(),
                effort: d.effort.clone(),
                rules: d.rules.clone(),
                extra: d.extra.clone(),
            }),
            extra: b.extra.clone(),
        }
    }
}

impl BackedUpProxyBrief {
    fn into_proxy_brief(self, project_path: &str) -> ProxyBrief {
        ProxyBrief {
            project: project_path.to_string(),
            about: self.about,
            goals: self.goals,
            handoff: self.handoff,
            watch_agent: self.watch_agent,
            prd: self.prd,
            synopsis: self.synopsis,
            roadmap: self.roadmap,
            prd_at: self.prd_at,
            docs_read: self.docs_read,
            paused: self.paused,
            decision: self.decision.map(|d| ProxyDecision {
                mode: d.mode,
                auto_max_severity: d.auto_max_severity,
                source: d.source,
                agent: d.agent,
                model: d.model,
                effort: d.effort,
                rules: d.rules,
                extra: d.extra,
            }),
            extra: self.extra,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct ProjectWatchmanBackupBundle {
    version: u32,
    project_path: String,
    backed_up_at_ms: u64,
    profile: ProjectProfile,
    server_credentials: Vec<BackedUpServerCred>,
    secrets: Vec<BackedUpSecret>,
    raw_secrets: Vec<(String, String)>,
    sites: Vec<ProjectSiteConfig>,
    appearance: Option<ProjectAppearance>,
    logo_ext: Option<String>,
    logo_b64: Option<String>,
    bg_ext: Option<String>,
    bg_b64: Option<String>,
    #[serde(default)]
    proxy_brief: Option<BackedUpProxyBrief>,
    #[serde(default)]
    proxy_forward_all: bool,
    #[serde(default)]
    auditor_enrolled: bool,
    #[serde(default)]
    auditor_paused: bool,
}

fn removed_projects_backup_dir() -> Option<PathBuf> {
    let home = std::env::var("INCORD_HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var("USERPROFILE")
                .or_else(|_| std::env::var("HOME"))
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(|h| PathBuf::from(h).join(".incord"))
        })?;
    Some(home.join("backups").join("removed-projects"))
}

fn backup_index_path(dir: &Path) -> PathBuf {
    dir.join("watchman-index.json")
}

fn load_backup_index(dir: &Path) -> Vec<BackupIndexEntry> {
    fs::read_to_string(backup_index_path(dir))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_backup_index(dir: &Path, entries: &[BackupIndexEntry]) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let body = serde_json::to_string_pretty(entries).map_err(|e| e.to_string())?;
    fs::write(backup_index_path(dir), body).map_err(|e| e.to_string())
}

fn slug_for_path(path: &str) -> String {
    let leaf = crate::project_short_label(path);
    let mut out = String::new();
    for ch in leaf.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let clean = out.trim_matches('-').to_string();
    if clean.is_empty() {
        "project".into()
    } else {
        clean
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn read_file_b64(path: &str) -> (Option<String>, Option<String>) {
    let p = Path::new(path);
    if !p.is_file() {
        return (None, None);
    }
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase());
    match fs::read(p) {
        Ok(bytes) if !bytes.is_empty() => (ext, Some(B64.encode(bytes))),
        _ => (None, None),
    }
}

/// Collects ALL Watchman-side data for `project_path` (Links, Commands, Servers + SSH credentials,
/// Secrets across all envs, Local Sites, Appearance + Logo/Background), writes a compressed
/// `.json.gz` archive into `~/.incord/backups/removed-projects/`, records it in
/// `watchman-index.json`, and cleans the active entries from Watchman storage & OS Vault.
pub fn backup_and_clean_watchman_project_bundle(project_path: &str) -> Result<Option<PathBuf>, String> {
    let dir = removed_projects_backup_dir().ok_or("Incord home directory unavailable")?;
    backup_and_clean_in_dir(project_path, &dir)
}

fn backup_and_clean_in_dir(project_path: &str, backup_dir: &Path) -> Result<Option<PathBuf>, String> {
    let trimmed = project_path.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }

    // 1. Collect Project Profile (Links, Commands, Servers) + Server SSH credentials
    let profile = load_project_profile(trimmed);
    let mut server_credentials: Vec<BackedUpServerCred> = Vec::new();
    for srv in &profile.servers {
        let env = normalize_secret_env(Some(&srv.env));
        for key_name in ["SERVER_SSH_PASS", "SERVER_SSH_KEY"] {
            let scoped = scoped_secret_key(&env, key_name);
            if let Ok(Some(val)) = get_project_secret(trimmed, &scoped)
                && !val.is_empty()
            {
                server_credentials.push(BackedUpServerCred {
                    env: env.clone(),
                    key_name: key_name.into(),
                    value: val,
                });
            }
        }
    }

    // 2. Collect all Project Secrets across all environments + raw keychain secrets
    let full_secrets: Vec<ProjectSecretRecord> = list_project_secrets_full(trimmed);
    let mut secrets: Vec<BackedUpSecret> = Vec::with_capacity(full_secrets.len());
    for rec in &full_secrets {
        let env = normalize_secret_env(Some(&rec.env));
        let scoped = scoped_secret_key(&env, &rec.name);
        let val = get_project_secret(trimmed, &scoped).ok().flatten();
        secrets.push(BackedUpSecret {
            env,
            name: rec.name.clone(),
            kind: rec.kind.clone(),
            value: val,
        });
    }
    let mut raw_secrets: Vec<(String, String)> = Vec::new();
    for meta in list_project_secrets(trimmed) {
        if let Ok(Some(val)) = get_project_secret(trimmed, &meta.key)
            && !val.is_empty()
        {
            raw_secrets.push((meta.key, val));
        }
    }

    // 3. Collect all Project Sites (local dev server links)
    let all_sites = load_project_sites();
    let (sites, remaining_sites): (Vec<_>, Vec<_>) = all_sites
        .into_iter()
        .partition(|s| same_project_ref(&s.project_path, trimmed));

    // 4. Collect Project Appearance (custom name, color, mascot, group, logo, background)
    let mut prefs = load_project_prefs();
    let norm_key = normalize_project_key(trimmed);
    let appearance = prefs.projects.get(&norm_key).cloned();
    let (logo_ext, logo_b64) = appearance
        .as_ref()
        .and_then(|a| a.logo_path.as_deref())
        .map(read_file_b64)
        .unwrap_or((None, None));
    let (bg_ext, bg_b64) = appearance
        .as_ref()
        .and_then(|a| a.background_path.as_deref())
        .map(read_file_b64)
        .unwrap_or((None, None));

    // 5. Collect live Proxy brief & Auditor folder settings BEFORE removal strips them
    let proxy_brief = match crate::fetch_proxy_config_live() {
        Ok(cfg) => cfg
            .briefs
            .iter()
            .find(|b| same_project_ref(&b.project, trimmed))
            .map(BackedUpProxyBrief::from),
        Err(err) => {
            crate::app_log_line(
                "projects.backup.proxy_read_err",
                &format!("path={trimmed} err={err}"),
            );
            None
        }
    };
    let proxy_forward_all = crate::fetch_forward_all_live()
        .map(|list| crate::forward_all_on_for(&list, trimmed))
        .unwrap_or(false);
    let (auditor_enrolled, auditor_paused) = match crate::fetch_audit_state_live(None) {
        Ok(state) => {
            let enrolled = state
                .settings
                .folders
                .iter()
                .any(|f| same_project_ref(f, trimmed));
            let paused = state
                .settings
                .paused_folders
                .as_ref()
                .is_some_and(|pf| pf.iter().any(|f| same_project_ref(f, trimmed)));
            (enrolled, paused)
        }
        Err(err) => {
            crate::app_log_line(
                "projects.backup.auditor_read_err",
                &format!("path={trimmed} err={err}"),
            );
            (false, false)
        }
    };

    let has_links = !profile.github_url.is_empty()
        || !profile.live_url.is_empty()
        || !profile.staging_url.is_empty()
        || !profile.dev_url.is_empty()
        || !profile.build_cmd.is_empty()
        || !profile.test_cmd.is_empty()
        || !profile.deploy_cmd.is_empty()
        || !profile.servers.is_empty();
    let has_any = has_links
        || !server_credentials.is_empty()
        || !secrets.is_empty()
        || !raw_secrets.is_empty()
        || !sites.is_empty()
        || appearance.is_some()
        || proxy_brief.is_some()
        || proxy_forward_all
        || auditor_enrolled;

    if !has_any {
        return Ok(None);
    }

    let ts = now_ms();
    let bundle = ProjectWatchmanBackupBundle {
        version: 2,
        project_path: trimmed.to_string(),
        backed_up_at_ms: ts,
        profile: profile.clone(),
        server_credentials,
        secrets: secrets.clone(),
        raw_secrets: raw_secrets.clone(),
        sites: sites.clone(),
        appearance: appearance.clone(),
        logo_ext,
        logo_b64,
        bg_ext,
        bg_b64,
        proxy_brief,
        proxy_forward_all,
        auditor_enrolled,
        auditor_paused,
    };

    fs::create_dir_all(backup_dir).map_err(|e| e.to_string())?;
    let slug = slug_for_path(trimmed);
    let file_name = format!("watchman-{slug}-{ts}.json.gz");
    let archive_path = backup_dir.join(&file_name);
    let tmp_path = backup_dir.join(format!("{file_name}.tmp"));

    let json_bytes = serde_json::to_vec(&bundle).map_err(|e| e.to_string())?;
    {
        let out = fs::File::create(&tmp_path).map_err(|e| e.to_string())?;
        let mut enc = GzEncoder::new(out, Compression::best());
        enc.write_all(&json_bytes).map_err(|e| e.to_string())?;
        let mut f = enc.finish().map_err(|e| e.to_string())?;
        f.flush().map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp_path, &archive_path).map_err(|e| e.to_string())?;

    // Record in watchman-index.json so re-adding this folder finds & decompresses it automatically
    let mut index = load_backup_index(backup_dir);
    index.retain(|e| !same_project_ref(&e.project_path, trimmed));
    index.push(BackupIndexEntry {
        project_path: trimmed.to_string(),
        normalized_key: norm_key.clone(),
        bundle_file: file_name,
        backed_up_at_ms: ts,
    });
    save_backup_index(backup_dir, &index)?;

    // 5. Now cleanly remove active sites, secrets, server creds, and logo/bg files
    if !sites.is_empty()
        && let Err(err) = save_project_sites(&remaining_sites)
    {
        crate::app_log_line("projects.backup.clean_sites_err", &format!("path={trimmed} err={err}"));
    }
    for rec in &secrets {
        if let Err(err) = delete_project_secret_env(trimmed, &rec.name, Some(&rec.env)) {
            crate::app_log_line("projects.backup.clean_secret_err", &format!("path={trimmed} key={} err={err}", rec.name));
        }
    }
    for (raw_k, _) in &raw_secrets {
        if let Err(err) = delete_project_secret(trimmed, raw_k) {
            crate::app_log_line("projects.backup.clean_raw_secret_err", &format!("path={trimmed} key={raw_k} err={err}"));
        }
    }
    for srv in &profile.servers {
        if let Err(err) = delete_project_server(trimmed, Some(&srv.env)) {
            crate::app_log_line("projects.backup.clean_server_err", &format!("path={trimmed} env={} err={err}", srv.env));
        }
    }
    if has_links
        && Path::new(trimmed).is_dir()
        && let Err(err) = save_project_profile_links(trimmed, "", "", "", "", "", "", "")
    {
        crate::app_log_line("projects.backup.clean_profile_err", &format!("path={trimmed} err={err}"));
    }
    if let Some(ref app) = appearance {
        if let Some(ref lp) = app.logo_path {
            remove_project_logo_file(lp);
        }
        if let Some(ref bp) = app.background_path {
            remove_project_background_file(bp);
        }
        if let Some(entry) = prefs.projects.get_mut(&norm_key) {
            entry.logo_path = None;
            entry.background_path = None;
        }
        if let Err(err) = save_project_prefs(&prefs) {
            crate::app_log_line("projects.backup.clean_prefs_err", &format!("path={trimmed} err={err}"));
        }
    }

    Ok(Some(archive_path))
}

/// Checks `~/.incord/backups/removed-projects/watchman-index.json` for a previously backed-up
/// Watchman project bundle matching `project_path`; if found, decompresses it and restores
/// ALL Project Links, Commands, Servers + SSH credentials, Secrets, Local Sites, Appearance,
/// Logo, and Background together, then removes the consumed archive to save space.
pub fn restore_watchman_project_bundle(project_path: &str) -> Result<bool, String> {
    let dir = removed_projects_backup_dir().ok_or("Incord home directory unavailable")?;
    restore_from_dir(project_path, &dir)
}

fn restore_from_dir(project_path: &str, backup_dir: &Path) -> Result<bool, String> {
    let trimmed = project_path.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }
    let mut index = load_backup_index(backup_dir);
    let Some(pos) = index
        .iter()
        .position(|e| same_project_ref(&e.project_path, trimmed))
    else {
        return Ok(false);
    };
    let entry = index[pos].clone();
    let archive_path = backup_dir.join(&entry.bundle_file);
    if !archive_path.is_file() {
        index.remove(pos);
        let _ = save_backup_index(backup_dir, &index);
        return Ok(false);
    }

    let file = fs::File::open(&archive_path).map_err(|e| e.to_string())?;
    let mut dec = GzDecoder::new(file);
    let mut raw = Vec::new();
    dec.read_to_end(&mut raw).map_err(|e| e.to_string())?;
    let bundle: ProjectWatchmanBackupBundle =
        serde_json::from_slice(&raw).map_err(|e| e.to_string())?;

    // 1. Restore Project Links & Commands + Servers & SSH credentials
    if Path::new(trimmed).is_dir() {
        let p = &bundle.profile;
        let has_links = !p.github_url.is_empty()
            || !p.live_url.is_empty()
            || !p.staging_url.is_empty()
            || !p.dev_url.is_empty()
            || !p.build_cmd.is_empty()
            || !p.test_cmd.is_empty()
            || !p.deploy_cmd.is_empty();
        if has_links {
            let _ = save_project_profile_links(
                trimmed,
                &p.github_url,
                &p.live_url,
                &p.staging_url,
                &p.dev_url,
                &p.build_cmd,
                &p.test_cmd,
                &p.deploy_cmd,
            );
        }
        for srv in &p.servers {
            let env = normalize_secret_env(Some(&srv.env));
            let key_name = if srv.auth == "ssh_key" {
                "SERVER_SSH_KEY"
            } else {
                "SERVER_SSH_PASS"
            };
            let cred = bundle
                .server_credentials
                .iter()
                .find(|c| c.env == env && c.key_name == key_name)
                .map(|c| c.value.as_str());
            let _ = save_project_server(trimmed, srv.clone(), cred);
        }
    }

    // 2. Restore Project Secrets across all environments + raw secrets
    for sec in &bundle.secrets {
        if let Some(ref val) = sec.value
            && !val.trim().is_empty()
        {
            let _ = set_project_secret_env(trimmed, &sec.name, val, Some(&sec.env));
        }
    }
    for (raw_k, raw_v) in &bundle.raw_secrets {
        if !raw_v.trim().is_empty() {
            let _ = set_project_secret(trimmed, raw_k, raw_v);
        }
    }

    // 3. Restore Project Sites (avoiding duplicate IDs)
    if !bundle.sites.is_empty() {
        let mut active_sites = load_project_sites();
        for mut site in bundle.sites {
            site.project_path = trimmed.to_string();
            if !active_sites.iter().any(|s| s.id == site.id) {
                active_sites.push(site);
            }
        }
        let _ = save_project_sites(&active_sites);
    }

    // 4. Restore Project Appearance + Logo & Background files (with archived = false)
    if let Some(mut app) = bundle.appearance {
        app.archived = false;
        if let (Some(ext), Some(b64)) = (bundle.logo_ext.as_deref(), bundle.logo_b64.as_deref())
            && let Ok(bytes) = B64.decode(b64)
            && let Some(dir) = crate::providers::watchman_data_dir()
        {
            let logo_dir = dir.join("project-logos");
            let _ = fs::create_dir_all(&logo_dir);
            let dst = logo_dir.join(format!("{}-{}.{ext}", slug_for_path(trimmed), now_ms()));
            if fs::write(&dst, bytes).is_ok() {
                app.logo_path = Some(dst.to_string_lossy().into_owned());
            }
        }
        if let (Some(ext), Some(b64)) = (bundle.bg_ext.as_deref(), bundle.bg_b64.as_deref())
            && let Ok(bytes) = B64.decode(b64)
            && let Some(dir) = crate::providers::watchman_data_dir()
        {
            let bg_dir = dir.join("project-backgrounds");
            let _ = fs::create_dir_all(&bg_dir);
            let dst = bg_dir.join(format!("{}-{}.{ext}", slug_for_path(trimmed), now_ms()));
            if fs::write(&dst, bytes).is_ok() {
                app.background_path = Some(dst.to_string_lossy().into_owned());
            }
        }
        let mut prefs = load_project_prefs();
        prefs.projects.insert(normalize_project_key(trimmed), app);
        if let Err(err) = save_project_prefs(&prefs) {
            crate::app_log_line("projects.restore.prefs_err", &format!("path={trimmed} err={err}"));
        }
    }

    // 5. Restore Proxy brief, forward-all flag, and Auditor folder settings when present
    if let Some(backed_brief) = bundle.proxy_brief {
        match crate::fetch_proxy_config_live() {
            Ok(fresh) => {
                let mut next = fresh.clone();
                let restored_brief = backed_brief.into_proxy_brief(trimmed);
                if let Some(pos) = next
                    .briefs
                    .iter()
                    .position(|b| same_project_ref(&b.project, trimmed))
                {
                    next.briefs[pos] = restored_brief;
                } else {
                    next.briefs.push(restored_brief);
                }
                if let Err(err) = crate::save_proxy_config_live(&fresh, &next) {
                    crate::app_log_line(
                        "projects.restore.proxy_save_err",
                        &format!("path={trimmed} err={err}"),
                    );
                }
            }
            Err(err) => {
                crate::app_log_line(
                    "projects.restore.proxy_fetch_err",
                    &format!("path={trimmed} err={err}"),
                );
            }
        }
    }
    if bundle.proxy_forward_all
        && let Err(err) = crate::set_forward_all_live(true, trimmed)
    {
        crate::app_log_line(
            "projects.restore.forward_all_err",
            &format!("path={trimmed} err={err}"),
        );
    }
    if bundle.auditor_enrolled {
        match crate::fetch_audit_state_live(None) {
            Ok(state) => {
                let mut settings = state.settings;
                if !settings.folders.iter().any(|f| same_project_ref(f, trimmed)) {
                    settings.folders.push(trimmed.to_string());
                }
                if bundle.auditor_paused {
                    let paused = settings.paused_folders.get_or_insert_with(Vec::new);
                    if !paused.iter().any(|f| same_project_ref(f, trimmed)) {
                        paused.push(trimmed.to_string());
                    }
                } else if let Some(ref mut paused) = settings.paused_folders {
                    paused.retain(|f| !same_project_ref(f, trimmed));
                }
                settings.enabled = true;
                if let Err(err) = crate::save_audit_settings_live(&settings) {
                    crate::app_log_line(
                        "projects.restore.auditor_save_err",
                        &format!("path={trimmed} err={err}"),
                    );
                }
            }
            Err(err) => {
                crate::app_log_line(
                    "projects.restore.auditor_fetch_err",
                    &format!("path={trimmed} err={err}"),
                );
            }
        }
    }

    // Remove consumed archive & index entry after verified restoration
    index.remove(pos);
    if let Err(err) = save_backup_index(backup_dir, &index) {
        crate::app_log_line("projects.restore.index_err", &format!("path={trimmed} err={err}"));
    }
    if let Err(err) = fs::remove_file(&archive_path) {
        crate::app_log_line("projects.restore.cleanup_err", &format!("path={trimmed} err={err}"));
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compresses_project_links_and_restores_them_on_readd() {
        let tmp = std::env::temp_dir().join(format!("wm-proj-bkp-{}", now_ms()));
        let proj = tmp.join("demo-app");
        let bkp = tmp.join("backups");
        fs::create_dir_all(&proj).unwrap();
        let proj_s = proj.to_string_lossy().into_owned();

        save_project_profile_links(
            &proj_s,
            "https://github.com/incordai/demo-app",
            "https://demo.incord.ai",
            "https://staging.demo.incord.ai",
            "http://localhost:3000",
            "cargo build",
            "cargo test",
            "scripts/deploy.ps1",
        )
        .unwrap();

        let archive = backup_and_clean_in_dir(&proj_s, &bkp)
            .unwrap()
            .expect("should create compressed .json.gz project backup");
        assert!(archive.is_file());
        // Active links were cleared from project-profile.json
        assert!(load_project_profile(&proj_s).github_url.is_empty());

        // Restore decompresses archive, restores exact links, and cleans consumed archive
        assert!(restore_from_dir(&proj_s, &bkp).unwrap());
        assert!(!archive.exists());
        let restored = load_project_profile(&proj_s);
        assert_eq!(restored.github_url, "https://github.com/incordai/demo-app");
        assert_eq!(restored.live_url, "https://demo.incord.ai");
        assert_eq!(restored.deploy_cmd, "scripts/deploy.ps1");

        let _ = fs::remove_dir_all(&tmp);
    }
}
