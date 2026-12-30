//! State & real API actions for Workplace Settings pages:
//! - `Settings › Services` (3 icon tabs: Incord services | AI providers | Software & Host)
//! - `Settings › Project sites` (2 icon tabs: Project sites | Add & Manage)
//! - `Settings › Secrets` (Top project dropdown + Env strip + 3 icon tabs: Secrets & .env | Server / SSH | Links & Commands)

#![forbid(unsafe_code)]

use std::collections::{BTreeSet, HashMap};

use rune::TextEdit;
use watchman_engine::{
    EnvScanResult, ProjectProfile, ProjectSecretRecord, ProjectServerConfig, ProjectSiteConfig,
    SoftwareProbeItem,
};
use watchman_kit::NoticeKind;

use super::{SettingsSection, WatchmanState};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ServicesTab {
    #[default]
    Services,
    Providers,
    Software,
}

impl ServicesTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Services => "services",
            Self::Providers => "providers",
            Self::Software => "software",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "providers" => Self::Providers,
            "software" => Self::Software,
            _ => Self::Services,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ProjectSitesTab {
    #[default]
    Sites,
    Manage,
}

impl ProjectSitesTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Sites => "sites",
            Self::Manage => "manage",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "manage" => Self::Manage,
            _ => Self::Sites,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum SecretsTab {
    #[default]
    Secrets,
    ServerSsh,
    Links,
}

impl SecretsTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Secrets => "secrets",
            Self::ServerSsh => "ssh",
            Self::Links => "links",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "ssh" => Self::ServerSsh,
            "links" => Self::Links,
            _ => Self::Secrets,
        }
    }
}

/// Editable draft inputs for a single project's site card in `Settings › Project sites`.
#[derive(Clone, Debug)]
pub struct SiteCardDraft {
    pub name_in: TextEdit,
    pub port_in: TextEdit,
    pub cmd_in: TextEdit,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SecretProjectOption {
    pub path: String,
    pub name: String,
}

pub struct WorkplaceSettingsState {
    // Services page
    pub services_tab: ServicesTab,
    pub software: Vec<SoftwareProbeItem>,
    pub software_loading: bool,
    pub software_loaded: bool,

    // Project sites page
    pub sites_tab: ProjectSitesTab,
    pub site_drafts: HashMap<String, SiteCardDraft>,
    pub site_secret_counts: HashMap<String, usize>,
    pub editing_site_path: Option<String>,
    pub edit_site_name_in: TextEdit,
    pub edit_site_port_in: TextEdit,
    pub edit_site_cmd_in: TextEdit,

    // Project Secrets page (Top Project Dropdown + Env Strip + 3 tabs)
    pub secrets_tab: SecretsTab,
    pub selected_project_path: String,
    pub project_dd_open: bool,
    pub active_env: String,
    pub added_envs: Vec<String>,
    pub add_env_dd_open: bool,
    pub secrets_list: Vec<ProjectSecretRecord>,
    pub env_scan: Option<EnvScanResult>,
    pub env_notice: Option<String>,
    pub env_busy: bool,
    pub new_secret_name: TextEdit,
    pub new_secret_val: TextEdit,
    pub replace_target: Option<String>,
    pub replace_val_in: TextEdit,

    // Server / SSH form (per active environment)
    pub profile: ProjectProfile,
    pub ssh_editing: bool,
    pub ssh_label_in: TextEdit,
    pub ssh_host_in: TextEdit,
    pub ssh_user_in: TextEdit,
    pub ssh_port_in: TextEdit,
    pub ssh_auth: String, // "password" | "ssh_key"
    pub ssh_auth_dd_open: bool,
    pub ssh_remote_path_in: TextEdit,
    pub ssh_cred_in: TextEdit,

    // Links & Commands form (.incord/project-profile.json)
    pub github_url_in: TextEdit,
    pub live_url_in: TextEdit,
    pub staging_url_in: TextEdit,
    pub dev_url_in: TextEdit,
    pub build_cmd_in: TextEdit,
    pub test_cmd_in: TextEdit,
    pub deploy_cmd_in: TextEdit,
    pub links_saved_note: bool,
}

impl Default for WorkplaceSettingsState {
    fn default() -> Self {
        Self {
            services_tab: ServicesTab::Services,
            software: Vec::new(),
            software_loading: false,
            software_loaded: false,
            sites_tab: ProjectSitesTab::Sites,
            site_drafts: HashMap::new(),
            site_secret_counts: HashMap::new(),
            editing_site_path: None,
            edit_site_name_in: TextEdit::default(),
            edit_site_port_in: TextEdit::new("3000"),
            edit_site_cmd_in: TextEdit::default(),
            secrets_tab: SecretsTab::Secrets,
            selected_project_path: String::new(),
            project_dd_open: false,
            active_env: "default".into(),
            added_envs: Vec::new(),
            add_env_dd_open: false,
            secrets_list: Vec::new(),
            env_scan: None,
            env_notice: None,
            env_busy: false,
            new_secret_name: TextEdit::default(),
            new_secret_val: TextEdit::default(),
            replace_target: None,
            replace_val_in: TextEdit::default(),
            profile: ProjectProfile::default(),
            ssh_editing: false,
            ssh_label_in: TextEdit::default(),
            ssh_host_in: TextEdit::default(),
            ssh_user_in: TextEdit::default(),
            ssh_port_in: TextEdit::new("22"),
            ssh_auth: "password".into(),
            ssh_auth_dd_open: false,
            ssh_remote_path_in: TextEdit::default(),
            ssh_cred_in: TextEdit::default(),
            github_url_in: TextEdit::default(),
            live_url_in: TextEdit::default(),
            staging_url_in: TextEdit::default(),
            dev_url_in: TextEdit::default(),
            build_cmd_in: TextEdit::default(),
            test_cmd_in: TextEdit::default(),
            deploy_cmd_in: TextEdit::default(),
            links_saved_note: false,
        }
    }
}

impl WorkplaceSettingsState {
    pub fn close_dropdowns(&mut self) {
        self.project_dd_open = false;
        self.add_env_dd_open = false;
        self.ssh_auth_dd_open = false;
    }

    pub fn sync_ssh_inputs_from_profile(&mut self) {
        let env = self.active_env.as_str();
        let srv = self.profile.servers.iter().find(|s| s.env == env);
        if let Some(s) = srv {
            self.ssh_label_in = TextEdit::new(&s.label);
            self.ssh_host_in = TextEdit::new(&s.host);
            self.ssh_user_in = TextEdit::new(&s.user);
            self.ssh_port_in = TextEdit::new(s.port.to_string());
            self.ssh_auth = if s.auth == "ssh_key" {
                "ssh_key".into()
            } else {
                "password".into()
            };
            self.ssh_remote_path_in = TextEdit::new(&s.remote_path);
        } else {
            self.ssh_label_in = TextEdit::default();
            self.ssh_host_in = TextEdit::default();
            self.ssh_user_in = TextEdit::default();
            self.ssh_port_in = TextEdit::new("22");
            self.ssh_auth = "password".into();
            self.ssh_remote_path_in = TextEdit::default();
        }
        self.ssh_cred_in = TextEdit::default();
        self.ssh_editing = false;
        self.ssh_auth_dd_open = false;
    }

    pub fn sync_links_inputs_from_profile(&mut self) {
        self.github_url_in = TextEdit::new(&self.profile.github_url);
        self.live_url_in = TextEdit::new(&self.profile.live_url);
        self.staging_url_in = TextEdit::new(&self.profile.staging_url);
        self.dev_url_in = TextEdit::new(&self.profile.dev_url);
        self.build_cmd_in = TextEdit::new(&self.profile.build_cmd);
        self.test_cmd_in = TextEdit::new(&self.profile.test_cmd);
        self.deploy_cmd_in = TextEdit::new(&self.profile.deploy_cmd);
        self.links_saved_note = false;
    }

    /// Ordered visible environment tabs (`default` always first, then any present/added envs).
    pub fn visible_envs(&self) -> Vec<String> {
        let mut set = BTreeSet::new();
        for s in &self.secrets_list {
            set.insert(s.env.clone());
        }
        for srv in &self.profile.servers {
            set.insert(srv.env.clone());
        }
        if let Some(ref scan) = self.env_scan {
            for f in &scan.files {
                set.insert(f.env.clone());
            }
        }
        for e in &self.added_envs {
            set.insert(e.clone());
        }
        set.insert(self.active_env.clone());

        let mut out = vec!["default".to_string()];
        for std_env in ["development", "staging", "production"] {
            if set.remove(std_env) {
                out.push(std_env.to_string());
            }
        }
        set.remove("default");
        for extra in set {
            out.push(extra);
        }
        out
    }

    /// Standard environments not yet in `visible_envs`, offered in the `+ Env` dropdown.
    pub fn addable_envs(&self) -> Vec<(&'static str, &'static str)> {
        let vis = self.visible_envs();
        [
            ("development", "Development"),
            ("staging", "Staging"),
            ("production", "Production"),
        ]
        .into_iter()
        .filter(|(id, _)| !vis.iter().any(|v| v == id))
        .collect()
    }
}

pub fn env_display_label(env: &str) -> String {
    match env {
        "default" => "Default".into(),
        "development" => "Development".into(),
        "staging" => "Staging".into(),
        "production" => "Production".into(),
        other => {
            let mut chs = other.chars();
            match chs.next() {
                Some(first) => format!("{}{}", first.to_ascii_uppercase(), chs.as_str()),
                None => "Default".into(),
            }
        }
    }
}

fn project_base_name(folder: &str) -> String {
    folder
        .split(['/', '\\']).rfind(|s| !s.is_empty())
        .unwrap_or(folder)
        .to_string()
}

impl WatchmanState {
    /// Merged deduplicated list of projects for `Settings › Project sites` and `Settings › Secrets`.
    pub fn workplace_project_options(&self) -> Vec<SecretProjectOption> {
        let mut seen = BTreeSet::new();
        let mut out = Vec::new();
        let mut push_one = |path: &str, name: &str| {
            let trimmed = path.trim();
            if trimmed.is_empty() {
                return;
            }
            let key = watchman_engine::normalize_project_key(trimmed);
            if seen.insert(key) {
                let lbl = if name.trim().is_empty() {
                    project_base_name(trimmed)
                } else {
                    name.trim().to_string()
                };
                out.push(SecretProjectOption {
                    path: trimmed.to_string(),
                    name: lbl,
                });
            }
        };

        for p in &self.engine.projects {
            push_one(&p.path, &p.name);
        }
        for site in &self.host.project_sites {
            push_one(&site.project_path, &site.name);
        }
        if !self.workplace.selected_project_path.is_empty() {
            let p = self.workplace.selected_project_path.clone();
            push_one(&p, "");
        }
        drop(push_one);
        if out.is_empty() {
            let cwd = self.active_workspace_cwd();
            let fallback = if !cwd.is_empty() {
                cwd
            } else {
                std::env::current_dir()
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_default()
            };
            if !fallback.is_empty() {
                out.push(SecretProjectOption {
                    name: project_base_name(&fallback),
                    path: fallback,
                });
            }
        }
        out
    }

    // -----------------------------------------------------------------------
    // Services page actions
    // -----------------------------------------------------------------------
    pub fn refresh_services_page(&mut self) {
        self.refresh_engines();
        self.refresh_http_host();
        if self.workplace.software_loading {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            self.workplace.software = watchman_engine::probe_installed_software();
            self.workplace.software_loaded = true;
            return;
        };
        self.workplace.software_loading = true;
        let _ = rune::task::spawn("watchman-software-probe", move || {
            let items = watchman_engine::probe_installed_software();
            handle.update_if(move |s, _| {
                s.workplace.software = items;
                s.workplace.software_loading = false;
                s.workplace.software_loaded = true;
                true
            });
        });
    }

    // -----------------------------------------------------------------------
    // Project sites page actions
    // -----------------------------------------------------------------------
    /// Refreshes project site metadata and secret counts off the UI thread so opening
    /// Settings › Project sites renders immediately without blocking the click frame.
    /// Topic: non-blocking ui
    pub fn refresh_project_sites_page(&mut self) {
        let projects = self.workplace_project_options();
        if let Some(handle) = self.app_handle.clone() {
            std::thread::spawn(move || {
                let sites = watchman_engine::load_project_sites();
                let mut drafts = Vec::new();
                let mut counts = HashMap::new();
                for proj in &projects {
                    let key = watchman_engine::normalize_project_key(&proj.path);
                    let saved = sites
                        .iter()
                        .find(|s| watchman_engine::normalize_project_key(&s.project_path) == key);
                    let detected = watchman_engine::detect_project_site_info(&proj.path);
                    let name = saved
                        .map(|s| s.name.clone())
                        .unwrap_or_else(|| detected.slug.clone());
                    let port = saved.map(|s| s.port).unwrap_or(detected.port);
                    let cmd = saved
                        .map(|s| s.command.clone())
                        .filter(|c| !c.trim().is_empty())
                        .unwrap_or(detected.command);
                    drafts.push((proj.path.clone(), name, port, cmd));
                    counts.insert(
                        proj.path.clone(),
                        watchman_engine::list_project_secrets_full(&proj.path).len(),
                    );
                }
                handle.update_if(move |s, _| {
                    s.host.project_sites = sites;
                    for (path, name, port, cmd) in drafts {
                        s.workplace.site_drafts.entry(path).or_insert_with(|| SiteCardDraft {
                            name_in: TextEdit::new(&name),
                            port_in: TextEdit::new(port.to_string()),
                            cmd_in: TextEdit::new(&cmd),
                        });
                    }
                    s.workplace.site_secret_counts = counts;
                    true
                });
            });
            return;
        }
        self.host.project_sites = watchman_engine::load_project_sites();
        let mut counts = HashMap::new();
        for proj in &projects {
            let key = watchman_engine::normalize_project_key(&proj.path);
            let saved = self
                .host
                .project_sites
                .iter()
                .find(|s| watchman_engine::normalize_project_key(&s.project_path) == key);
            if !self.workplace.site_drafts.contains_key(&proj.path) {
                let detected = watchman_engine::detect_project_site_info(&proj.path);
                let name = saved
                    .map(|s| s.name.clone())
                    .unwrap_or_else(|| detected.slug.clone());
                let port = saved.map(|s| s.port).unwrap_or(detected.port);
                let cmd = saved
                    .map(|s| s.command.clone())
                    .filter(|c| !c.trim().is_empty())
                    .unwrap_or(detected.command);
                self.workplace.site_drafts.insert(
                    proj.path.clone(),
                    SiteCardDraft {
                        name_in: TextEdit::new(&name),
                        port_in: TextEdit::new(port.to_string()),
                        cmd_in: TextEdit::new(&cmd),
                    },
                );
            }
            let n = watchman_engine::list_project_secrets_full(&proj.path).len();
            counts.insert(proj.path.clone(), n);
        }
        self.workplace.site_secret_counts = counts;
    }

    pub fn begin_edit_project_site(&mut self, project_path: String) {
        let detected = watchman_engine::detect_project_site_info(&project_path);
        let (name, port, cmd) = if let Some(d) = self.workplace.site_drafts.get(&project_path) {
            (d.name_in.text.clone(), d.port_in.text.clone(), d.cmd_in.text.clone())
        } else {
            (detected.slug, detected.port.to_string(), detected.command)
        };
        self.workplace.editing_site_path = Some(project_path);
        self.workplace.edit_site_name_in = TextEdit::new(&name);
        self.workplace.edit_site_port_in = TextEdit::new(&port);
        self.workplace.edit_site_cmd_in = TextEdit::new(&cmd);
    }

    pub fn save_editing_project_site(&mut self) {
        let Some(project_path) = self.workplace.editing_site_path.clone() else {
            return;
        };
        let raw_name = self.workplace.edit_site_name_in.text.trim().to_string();
        let fallback = project_base_name(&project_path);
        let slug = watchman_engine::slugify_site_name(if raw_name.is_empty() {
            &fallback
        } else {
            &raw_name
        });
        let port = self
            .workplace
            .edit_site_port_in
            .text
            .trim()
            .parse::<u16>()
            .unwrap_or(3000);
        let cmd = self.workplace.edit_site_cmd_in.text.trim().to_string();

        let pkey = watchman_engine::normalize_project_key(&project_path);
        let mut sites = watchman_engine::load_project_sites();
        if let Some(existing) = sites
            .iter_mut()
            .find(|s| watchman_engine::normalize_project_key(&s.project_path) == pkey)
        {
            existing.name = slug.clone();
            existing.port = port;
            existing.command = cmd.clone();
        } else {
            sites.push(ProjectSiteConfig {
                id: format!("site-{}", watchman_engine::current_unix_ms()),
                project_path: project_path.clone(),
                name: slug.clone(),
                port,
                command: cmd.clone(),
            });
        }
        match watchman_engine::save_project_sites(&sites) {
            Ok(()) => {
                self.host.project_sites = sites;
                self.workplace.site_drafts.insert(
                    project_path,
                    SiteCardDraft {
                        name_in: TextEdit::new(&slug),
                        port_in: TextEdit::new(port.to_string()),
                        cmd_in: TextEdit::new(&cmd),
                    },
                );
                self.workplace.editing_site_path = None;
                self.push_notice(
                    NoticeKind::Success,
                    "Project site saved",
                    Some(format!("http://{slug}.localhost:{port}")),
                    Some("sites"),
                );
            }
            Err(e) => {
                self.push_notice(NoticeKind::Error, "Save site failed", Some(e), Some("sites"));
            }
        }
    }

    pub fn run_project_site_in_terminal(&mut self, project_path: String) {
        let (title, cmd) = if let Some(d) = self.workplace.site_drafts.get(&project_path) {
            let t = d.name_in.text.trim().to_string();
            let c = d.cmd_in.text.trim().to_string();
            (
                if t.is_empty() {
                    project_base_name(&project_path)
                } else {
                    t
                },
                if c.is_empty() {
                    watchman_engine::detect_project_site_info(&project_path).command
                } else {
                    c
                },
            )
        } else {
            let det = watchman_engine::detect_project_site_info(&project_path);
            (det.name, det.command)
        };
        self.settings_open = false;
        self.run_command_in_top_bar_terminal(Some(project_path), format!("Site · {title}"), cmd);
    }

    pub fn open_project_site_in_browser(&mut self, url: String) {
        self.settings_open = false;
        self.open_browser_in_top_bar(Some(url));
    }

    /// Jumps directly into `Settings › Secrets` with `folder` selected in the top dropdown.
    pub fn open_project_secrets_for(&mut self, folder: String) {
        self.workplace.selected_project_path = folder;
        self.settings_open = true;
        self.select_settings_section(SettingsSection::ProjectSecrets);
    }

    // -----------------------------------------------------------------------
    // Project Secrets page actions
    // -----------------------------------------------------------------------
    pub fn select_secrets_project(&mut self, path: String) {
        self.workplace.selected_project_path = path;
        self.workplace.project_dd_open = false;
        self.workplace.active_env = "default".into();
        self.workplace.added_envs.clear();
        self.workplace.replace_target = None;
        self.workplace.env_notice = None;
        self.refresh_project_secrets_page();
    }

    pub fn select_secrets_env(&mut self, env: String) {
        let norm = watchman_engine::normalize_secret_env(Some(&env));
        self.workplace.active_env = norm.clone();
        if norm != "default" && !self.workplace.added_envs.contains(&norm) {
            self.workplace.added_envs.push(norm);
        }
        self.workplace.add_env_dd_open = false;
        self.workplace.replace_target = None;
        self.workplace.sync_ssh_inputs_from_profile();
    }

    /// Refreshes project secrets, `.env` scan, and profile off the UI thread so clicking
    /// Settings › Secrets opens instantaneously without blocking on OS keychain or disk scans.
    /// Topic: non-blocking ui
    pub fn refresh_project_secrets_page(&mut self) {
        let options = self.workplace_project_options();
        if (self.workplace.selected_project_path.is_empty()
            || !options.iter().any(|o| {
                watchman_engine::normalize_project_key(&o.path)
                    == watchman_engine::normalize_project_key(&self.workplace.selected_project_path)
            }))
            && let Some(first) = options.first() {
                self.workplace.selected_project_path = first.path.clone();
            }
        let path = self.workplace.selected_project_path.clone();
        if path.is_empty() {
            self.workplace.secrets_list.clear();
            self.workplace.env_scan = None;
            self.workplace.profile = ProjectProfile::default();
            return;
        }
        if let Some(handle) = self.app_handle.clone() {
            std::thread::spawn(move || {
                let secrets_list = watchman_engine::list_project_secrets_full(&path);
                let env_scan = Some(watchman_engine::scan_project_env_files(&path));
                let profile = watchman_engine::load_project_profile(&path);
                let deep_secrets = watchman_engine::list_project_secrets(&path);
                handle.update_if(move |s, _| {
                    if watchman_engine::normalize_project_key(&s.workplace.selected_project_path)
                        != watchman_engine::normalize_project_key(&path)
                    {
                        return false;
                    }
                    s.workplace.secrets_list = secrets_list;
                    s.workplace.env_scan = env_scan;
                    s.workplace.profile = profile;
                    s.workplace.sync_ssh_inputs_from_profile();
                    s.workplace.sync_links_inputs_from_profile();
                    s.deep.project_secrets = deep_secrets;
                    true
                });
            });
            return;
        }
        self.workplace.secrets_list = watchman_engine::list_project_secrets_full(&path);
        self.workplace.env_scan = Some(watchman_engine::scan_project_env_files(&path));
        self.workplace.profile = watchman_engine::load_project_profile(&path);
        self.workplace.sync_ssh_inputs_from_profile();
        self.workplace.sync_links_inputs_from_profile();
        self.deep.project_secrets = watchman_engine::list_project_secrets(&path);
    }

    pub fn save_project_secret_env_action(&mut self) {
        let path = self.workplace.selected_project_path.clone();
        let name = self.workplace.new_secret_name.text.trim().to_string();
        let val = self.workplace.new_secret_val.text.clone();
        let env = self.workplace.active_env.clone();
        if path.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Select a project first",
                None,
                Some("secrets"),
            );
            return;
        }
        if name.is_empty() || val.trim().is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Missing secret name or value",
                Some("Enter both a secret name and value.".into()),
                Some("secrets"),
            );
            return;
        }
        match watchman_engine::set_project_secret_env(&path, &name, &val, Some(&env)) {
            Ok(rec) => {
                self.workplace.new_secret_name = TextEdit::default();
                self.workplace.new_secret_val = TextEdit::default();
                self.refresh_project_secrets_page();
                self.push_notice(
                    NoticeKind::Success,
                    "Secret saved write-only",
                    Some(format!(
                        "{} ({}) · {}",
                        rec.name,
                        env_display_label(&rec.env),
                        watchman_engine::active_keychain_backend()
                    )),
                    Some("secrets"),
                );
            }
            Err(e) => {
                self.push_notice(NoticeKind::Error, "Couldn't save secret", Some(e), Some("secrets"));
            }
        }
    }

    pub fn replace_project_secret_action(&mut self, name: String) {
        let path = self.workplace.selected_project_path.clone();
        let val = self.workplace.replace_val_in.text.clone();
        let env = self.workplace.active_env.clone();
        if path.is_empty() || val.trim().is_empty() {
            return;
        }
        match watchman_engine::set_project_secret_env(&path, &name, &val, Some(&env)) {
            Ok(_) => {
                self.workplace.replace_target = None;
                self.workplace.replace_val_in = TextEdit::default();
                self.refresh_project_secrets_page();
                self.push_notice(
                    NoticeKind::Success,
                    "Secret updated",
                    Some(format!("{name} ({})", env_display_label(&env))),
                    Some("secrets"),
                );
            }
            Err(e) => {
                self.push_notice(NoticeKind::Error, "Update failed", Some(e), Some("secrets"));
            }
        }
    }

    pub fn delete_project_secret_env_action(&mut self, name: String) {
        let path = self.workplace.selected_project_path.clone();
        let env = self.workplace.active_env.clone();
        if path.is_empty() {
            return;
        }
        match watchman_engine::delete_project_secret_env(&path, &name, Some(&env)) {
            Ok(()) => {
                if self.workplace.replace_target.as_deref() == Some(name.as_str()) {
                    self.workplace.replace_target = None;
                }
                self.refresh_project_secrets_page();
                self.push_notice(
                    NoticeKind::Info,
                    "Secret removed",
                    Some(format!("{name} ({})", env_display_label(&env))),
                    Some("secrets"),
                );
            }
            Err(e) => {
                self.push_notice(NoticeKind::Error, "Remove failed", Some(e), Some("secrets"));
            }
        }
    }

    pub fn import_project_env_action(&mut self, strip_files: bool) {
        let path = self.workplace.selected_project_path.clone();
        if path.is_empty() {
            return;
        }
        self.workplace.env_busy = true;
        match watchman_engine::import_project_env_files(&path, strip_files, true) {
            Ok(res) => {
                self.workplace.env_busy = false;
                let msg = if strip_files {
                    format!(
                        "Synced {} secrets to Vault and cleaned {} .env file(s).",
                        res.imported, res.stripped_files
                    )
                } else {
                    format!("Synced {} secrets from .env files to Vault.", res.imported)
                };
                self.workplace.env_notice = Some(msg.clone());
                self.refresh_project_secrets_page();
                self.push_notice(NoticeKind::Success, "Environment synced", Some(msg), Some("secrets"));
            }
            Err(e) => {
                self.workplace.env_busy = false;
                self.push_notice(NoticeKind::Error, ".env sync failed", Some(e), Some("secrets"));
            }
        }
    }

    pub fn save_project_server_action(&mut self) {
        let path = self.workplace.selected_project_path.clone();
        let host = self.workplace.ssh_host_in.text.trim().to_string();
        if path.is_empty() || host.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Server IP / Host is required",
                None,
                Some("secrets"),
            );
            return;
        }
        let port = self
            .workplace
            .ssh_port_in
            .text
            .trim()
            .parse::<u16>()
            .ok()
            .filter(|&p| p > 0)
            .unwrap_or(22);
        let cfg = ProjectServerConfig {
            env: self.workplace.active_env.clone(),
            label: self.workplace.ssh_label_in.text.trim().to_string(),
            host,
            user: self.workplace.ssh_user_in.text.trim().to_string(),
            port,
            auth: self.workplace.ssh_auth.clone(),
            remote_path: self.workplace.ssh_remote_path_in.text.trim().to_string(),
            has_credential: false,
        };
        let cred_raw = self.workplace.ssh_cred_in.text.clone();
        let cred_opt = (!cred_raw.trim().is_empty()).then_some(cred_raw.as_str());
        match watchman_engine::save_project_server(&path, cfg, cred_opt) {
            Ok(profile) => {
                self.workplace.profile = profile;
                self.workplace.sync_ssh_inputs_from_profile();
                self.push_notice(
                    NoticeKind::Success,
                    "Server / SSH saved",
                    Some(format!(
                        "{} · credential stored write-only in Vault",
                        env_display_label(&self.workplace.active_env)
                    )),
                    Some("secrets"),
                );
            }
            Err(e) => {
                self.push_notice(
                    NoticeKind::Error,
                    "Couldn't save server access",
                    Some(e),
                    Some("secrets"),
                );
            }
        }
    }

    pub fn delete_project_server_action(&mut self) {
        let path = self.workplace.selected_project_path.clone();
        let env = self.workplace.active_env.clone();
        if path.is_empty() {
            return;
        }
        match watchman_engine::delete_project_server(&path, Some(&env)) {
            Ok(profile) => {
                self.workplace.profile = profile;
                self.workplace.sync_ssh_inputs_from_profile();
                self.push_notice(
                    NoticeKind::Info,
                    "Server access removed",
                    Some(env_display_label(&env)),
                    Some("secrets"),
                );
            }
            Err(e) => {
                self.push_notice(
                    NoticeKind::Error,
                    "Couldn't remove server access",
                    Some(e),
                    Some("secrets"),
                );
            }
        }
    }

    pub fn save_project_links_action(&mut self) {
        let path = self.workplace.selected_project_path.clone();
        if path.is_empty() {
            return;
        }
        match watchman_engine::save_project_profile_links(
            &path,
            &self.workplace.github_url_in.text,
            &self.workplace.live_url_in.text,
            &self.workplace.staging_url_in.text,
            &self.workplace.dev_url_in.text,
            &self.workplace.build_cmd_in.text,
            &self.workplace.test_cmd_in.text,
            &self.workplace.deploy_cmd_in.text,
        ) {
            Ok(profile) => {
                self.workplace.profile = profile;
                self.workplace.links_saved_note = true;
                self.push_notice(
                    NoticeKind::Success,
                    "Project links & commands saved",
                    Some(".incord/project-profile.json updated".into()),
                    Some("secrets"),
                );
            }
            Err(e) => {
                self.push_notice(
                    NoticeKind::Error,
                    "Couldn't save project links",
                    Some(e),
                    Some("secrets"),
                );
            }
        }
    }
}

#[cfg(test)]
mod workplace_settings_tests {
    use crate::state::WatchmanState;

    /// Verifies project secrets refresh clears state safely when no valid project path is set.
    /// Topic: tests
    #[test]
    fn refresh_project_secrets_page_handles_empty_project_cleanly() {
        let mut st = WatchmanState::default();
        st.workplace.selected_project_path.clear();
        st.refresh_project_secrets_page();
        assert!(st.workplace.secrets_list.is_empty());
    }
}
