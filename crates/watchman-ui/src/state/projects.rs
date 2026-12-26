//! ProjectRail appearance, logo, mascot, color, pinning, grouping, ordering, and 3-dots menu state.
//! Backed 100% by real persisted `~/.incord/watchman/project-prefs.json` + `~/.incord/watchman/project-logos/`.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;
use std::sync::Arc;

use rune::{Color, Icon, Image, ImageCache, TextEdit};
use watchman_engine::{
    ExternalEditorInfo, PROJECT_COLOR_HSL, ProjectAppearance, ProjectGroupRecord, ProjectItem,
    ProjectPrefsStore, default_project_color_index, normalize_hex_color, normalize_project_key,
};
use watchman_icons as ic;
use watchman_kit::NoticeKind;
use watchman_theme::{hsl, srgb};

use super::WatchmanState;

pub struct ProjectRailState {
    pub prefs: ProjectPrefsStore,
    pub persist_to_disk: bool,
    pub image_cache: Option<Arc<ImageCache>>,
    pub logo_images: BTreeMap<String, Image>,
    pub bg_images: BTreeMap<String, Image>,
    pub media_images: BTreeMap<String, Image>,
    pub editors: Vec<ExternalEditorInfo>,
    pub editors_loaded: bool,
    pub menu_project_path: Option<String>,
    pub menu_name_input: TextEdit,
    pub custom_color_open: bool,
    pub custom_color_input: TextEdit,
    pub editors_submenu_open: bool,
    pub groups_submenu_open: bool,
    pub mute_submenu_open: bool,
    pub menu_group_id: Option<String>,
    pub group_name_input: TextEdit,
    pub group_custom_color_open: bool,
    pub group_custom_color_input: TextEdit,
    pub background_dialog_project: Option<(String, String)>,
    pub theme_dialog_project: Option<(String, String)>,
    pub confirm_remove_project: Option<(String, String)>,
    pub new_project_dialog: Option<super::NewProjectDialogState>,
    pub pending_project_create_reply:
        Option<std::sync::mpsc::Sender<Result<serde_json::Value, String>>>,
    pub projects_place: Option<String>,
}

impl Default for ProjectRailState {
    fn default() -> Self {
        Self {
            prefs: watchman_engine::load_project_prefs(),
            persist_to_disk: true,
            image_cache: None,
            logo_images: BTreeMap::new(),
            bg_images: BTreeMap::new(),
            media_images: BTreeMap::new(),
            editors: Vec::new(),
            editors_loaded: false,
            menu_project_path: None,
            menu_name_input: TextEdit::default(),
            custom_color_open: false,
            custom_color_input: TextEdit::default(),
            editors_submenu_open: false,
            groups_submenu_open: false,
            mute_submenu_open: false,
            menu_group_id: None,
            group_name_input: TextEdit::default(),
            group_custom_color_open: false,
            group_custom_color_input: TextEdit::default(),
            background_dialog_project: None,
            theme_dialog_project: None,
            confirm_remove_project: None,
            new_project_dialog: None,
            pending_project_create_reply: None,
            projects_place: None,
        }
    }
}

impl ProjectRailState {
    pub fn close_menu(&mut self) {
        self.menu_project_path = None;
        self.menu_group_id = None;
        self.custom_color_open = false;
        self.group_custom_color_open = false;
        self.editors_submenu_open = false;
        self.groups_submenu_open = false;
        self.mute_submenu_open = false;
    }

    pub fn appearance_for(&self, path: &str) -> Option<&ProjectAppearance> {
        let key = normalize_project_key(path);
        self.prefs.projects.get(&key)
    }

    pub fn appearance_mut(&mut self, path: &str) -> &mut ProjectAppearance {
        let key = normalize_project_key(path);
        self.prefs.projects.entry(key).or_default()
    }
}

pub fn parse_hex_color(hex: &str) -> Option<Color> {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).ok()?;
    let g = u8::from_str_radix(&clean[2..4], 16).ok()?;
    let b = u8::from_str_radix(&clean[4..6], 16).ok()?;
    Some(srgb(r, g, b))
}

pub fn palette_color(index: usize) -> Color {
    let (h, s, l) = PROJECT_COLOR_HSL[index % PROJECT_COLOR_HSL.len()];
    hsl(h, s, l)
}

impl WatchmanState {
    pub fn init_project_image_cache(&mut self, cache: ImageCache) {
        self.proj.image_cache = Some(Arc::new(cache));
        self.hydrate_saved_project_logos();
    }

    pub fn hydrate_saved_project_logos(&mut self) {
        let Some(cache) = self.proj.image_cache.clone() else {
            return;
        };
        let logo_paths: Vec<String> = self
            .proj
            .prefs
            .projects
            .values()
            .filter_map(|a| a.logo_path.clone())
            .filter(|p| !self.proj.logo_images.contains_key(p))
            .collect();
        let bg_paths: Vec<String> = self
            .proj
            .prefs
            .projects
            .values()
            .filter_map(|a| a.background_path.clone())
            .filter(|p| !self.proj.bg_images.contains_key(p))
            .collect();
        if logo_paths.is_empty() && bg_paths.is_empty() {
            return;
        }
        if let Some(handle) = self.app_handle.clone() {
            std::thread::spawn(move || {
                let logos: Vec<(String, Image)> = logo_paths
                    .into_iter()
                    .filter_map(|p| {
                        let bytes = std::fs::read(&p).ok()?;
                        let arc: Arc<[u8]> = bytes.into();
                        Some((p, cache.load(arc)))
                    })
                    .collect();
                let bgs: Vec<(String, Image)> = bg_paths
                    .into_iter()
                    .filter_map(|p| {
                        let bytes = std::fs::read(&p).ok()?;
                        let arc: Arc<[u8]> = bytes.into();
                        Some((p, cache.load(arc)))
                    })
                    .collect();
                if logos.is_empty() && bgs.is_empty() {
                    return;
                }
                handle.update_if(move |s, _| {
                    for (p, img) in logos {
                        s.proj.logo_images.insert(p, img);
                    }
                    for (p, img) in bgs {
                        s.proj.bg_images.insert(p, img);
                    }
                    true
                });
            });
            return;
        }
        for p in logo_paths {
            if let Ok(bytes) = std::fs::read(&p) {
                let arc: Arc<[u8]> = bytes.into();
                self.proj.logo_images.insert(p, cache.load(arc));
            }
        }
        for p in bg_paths {
            if let Ok(bytes) = std::fs::read(&p) {
                let arc: Arc<[u8]> = bytes.into();
                self.proj.bg_images.insert(p, cache.load(arc));
            }
        }
    }

    /// Hydrates slower OS/vault/network startup probes on a single background thread after
    /// the first GPU frame paints so `WatchmanState::default()` and `on_ready()` never block.
    pub fn hydrate_startup_background(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let port = self.sys.phone_pair.rpc_port;
        std::thread::spawn(move || {
            watchman_engine::sync_autostart_if_stale();
            let (sandbox_can_setup, sandbox_ready) =
                watchman_engine::detect_windows_sandbox_status();
            let conn_perms = watchman_engine::fetch_connector_permissions();
            let login_browsers = watchman_engine::detect_login_browsers();
            let sys_perms = watchman_engine::probe_permissions();
            let phone_pair = watchman_engine::build_lan_pairing_info(port);
            let gitlab = watchman_engine::gitlab_settings_status();
            let ado = watchman_engine::ado_settings_status();
            let jira = watchman_engine::jira_settings_status();
            let linear = watchman_engine::linear_settings_connected();
            handle.update_if(move |s, _| {
                s.agents_full.sandbox_can_setup = sandbox_can_setup;
                s.agents_full.sandbox_ready = sandbox_ready;
                if s.conn.permissions.is_empty() {
                    s.conn.permissions = conn_perms;
                }
                if s.conn.login_browsers.is_empty() {
                    s.conn.login_browsers = login_browsers;
                }
                s.sync_startup_permissions(sys_perms);
                s.sys.phone_pair = phone_pair;
                if s.wp_pages.gitlab_url_in.text.is_empty() && !gitlab.url.is_empty() {
                    s.wp_pages.gitlab_url_in = TextEdit::new(gitlab.url.clone());
                }
                s.wp_pages.gitlab_status = gitlab;
                if s.wp_pages.ado_url_in.text.is_empty() && !ado.url.is_empty() {
                    s.wp_pages.ado_url_in = TextEdit::new(ado.url.clone());
                }
                s.wp_pages.ado_status = ado;
                if s.wp_pages.jira_site_in.text.is_empty() && !jira.site.is_empty() {
                    s.wp_pages.jira_site_in = TextEdit::new(jira.site.clone());
                }
                if s.wp_pages.jira_email_in.text.is_empty() && !jira.email.is_empty() {
                    s.wp_pages.jira_email_in = TextEdit::new(jira.email.clone());
                }
                s.wp_pages.jira_status = jira;
                s.wp_pages.linear_connected = linear;
                true
            });
        });
    }

    pub(crate) fn persist_project_prefs(&mut self) {
        if !self.proj.persist_to_disk {
            return;
        }
        if let Err(err) = watchman_engine::save_project_prefs(&self.proj.prefs) {
            self.push_notice(
                NoticeKind::Warning,
                "Could not save project preferences",
                Some(err),
                Some("projects"),
            );
        }
    }

    pub fn project_display_name(&self, project: &ProjectItem) -> String {
        self.proj
            .appearance_for(&project.path)
            .and_then(|a| a.label.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or_else(|| project.name.clone())
    }

    pub fn project_color(&self, path: &str) -> Color {
        let key = normalize_project_key(path);
        if let Some(app) = self.proj.prefs.projects.get(&key) {
            if let Some(ref hex) = app.custom_color
                && let Some(c) = parse_hex_color(hex)
            {
                return c;
            }
            if let Some(idx) = app.color_index {
                return palette_color(idx);
            }
        }
        palette_color(default_project_color_index(&key))
    }

    pub fn project_color_index(&self, path: &str) -> Option<usize> {
        self.proj.appearance_for(path).and_then(|a| a.color_index)
    }

    pub fn project_mascot(&self, path: &str) -> (&'static str, &'static Icon) {
        let key = normalize_project_key(path);
        let explicit = self
            .proj
            .prefs
            .projects
            .get(&key)
            .and_then(|a| a.mascot.as_deref());
        ic::resolve_project_mascot(&key, explicit)
    }

    pub fn project_logo_path(&self, path: &str) -> Option<&str> {
        self.proj
            .appearance_for(path)
            .and_then(|a| a.logo_path.as_deref())
    }

    pub fn project_logo_image(&self, path: &str) -> Option<&Image> {
        let lp = self.project_logo_path(path)?;
        self.proj.logo_images.get(lp)
    }

    /// Loads a local image file (PNG/JPG/WebP) into the shared GPU `ImageCache` for inline preview.
    pub fn ensure_media_image(&mut self, path: &str) {
        let p = path.trim();
        if p.is_empty() || self.proj.media_images.contains_key(p) {
            return;
        }
        let Some(cache) = self.proj.image_cache.clone() else {
            return;
        };
        if let Ok(bytes) = std::fs::read(p) {
            let arc: Arc<[u8]> = bytes.into();
            // Use `load_scaled` capped at 2048px so tall full-page screenshots ALWAYS decode cleanly
            // into GPU textures without ever tripping max texture side / allocation limits!
            let img = cache.load_scaled(arc, 2048.0, 1.0);
            self.proj.media_images.insert(p.to_string(), img);
        }
    }

    pub fn media_image(&self, path: &str) -> Option<&Image> {
        self.proj.media_images.get(path.trim())
    }

    pub fn is_project_pinned(&self, path: &str) -> bool {
        self.proj.appearance_for(path).map(|a| a.pinned).unwrap_or(false)
    }

    pub fn is_project_archived(&self, path: &str) -> bool {
        self.proj
            .appearance_for(path)
            .map(|a| a.archived)
            .unwrap_or(false)
    }

    /// True if `project_ref` (full path, normalized path, or short folder name) matches any
    /// project the user has archived or removed from Watchman.
    pub fn is_project_archived_ref(&self, project_ref: &str) -> bool {
        let trimmed = project_ref.trim();
        if trimmed.is_empty() {
            return false;
        }
        if self.is_project_archived(trimmed) {
            return true;
        }
        self.proj
            .prefs
            .projects
            .iter()
            .any(|(k, app)| app.archived && watchman_engine::same_project_ref(k, trimmed))
    }

    pub fn is_project_muted(&self, path: &str) -> bool {
        let Some(app) = self.proj.appearance_for(path) else {
            return false;
        };
        if let Some(until_ms) = app.muted_until_ms {
            if until_ms == 0 {
                return true;
            }
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            return until_ms > now_ms;
        }
        app.muted
    }

    pub fn project_mute_status_label(&self, path: &str) -> Option<String> {
        if !self.is_project_muted(path) {
            return None;
        }
        let app = self.proj.appearance_for(path)?;
        match app.muted_until_ms {
            Some(0) | None => Some("Muted until resumed".into()),
            Some(until_ms) => {
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                let rem_mins = ((until_ms - now_ms).max(0) + 59_999) / 60_000;
                if rem_mins >= 60 {
                    let hrs = (rem_mins + 59) / 60;
                    Some(format!("Muted for ~{hrs}h"))
                } else {
                    Some(format!("Muted for ~{rem_mins}m"))
                }
            }
        }
    }

    pub fn project_background_image(&self, path: &str) -> Option<(&Image, f32)> {
        let app = self.proj.appearance_for(path)?;
        let bg_path = app.background_path.as_deref()?;
        let img = self.proj.bg_images.get(bg_path)?;
        let opacity = app.background_opacity.unwrap_or(0.22).clamp(0.05, 0.75);
        Some((img, opacity))
    }

    pub fn project_has_custom_theme(&self, path: &str) -> bool {
        self.proj.appearance_for(path).is_some_and(|a| {
            a.theme_accent_index.is_some()
                || a.theme_hue.is_some()
                || a.theme_saturation.is_some()
        })
    }

    pub fn project_group_id(&self, path: &str) -> Option<&str> {
        let gid = self
            .proj
            .appearance_for(path)
            .and_then(|a| a.group_id.as_deref())?;
        if self.proj.prefs.groups.iter().any(|g| g.id == gid) {
            Some(gid)
        } else {
            None
        }
    }

    pub fn group_color(&self, group: &ProjectGroupRecord) -> Color {
        if let Some(ref hex) = group.custom_color
            && let Some(c) = parse_hex_color(hex)
        {
            return c;
        }
        if let Some(idx) = group.color_index {
            return palette_color(idx);
        }
        palette_color(default_project_color_index(&group.id))
    }

    pub fn group_mascot(&self, group: &ProjectGroupRecord) -> (&'static str, &'static Icon) {
        ic::resolve_project_mascot(&group.id, group.mascot.as_deref())
    }

    /// Exact `ProjectRail.tsx` layout split:
    /// `(pinned_indices, groups_with_member_indices, ungrouped_indices)`,
    /// ordered by user rail order and excluding archived projects.
    #[allow(clippy::type_complexity)]
    pub fn grouped_rail_projects(&self) -> (Vec<usize>, Vec<(ProjectGroupRecord, Vec<usize>)>, Vec<usize>) {
        let (pinned, others) = self.ordered_rail_project_indices();
        let mut by_group: BTreeMap<String, Vec<usize>> = self
            .proj
            .prefs
            .groups
            .iter()
            .map(|g| (g.id.clone(), Vec::new()))
            .collect();
        let mut ungrouped = Vec::new();
        for idx in others {
            let path = &self.engine.projects[idx].path;
            if let Some(gid) = self.project_group_id(path)
                && let Some(members) = by_group.get_mut(gid)
            {
                members.push(idx);
                continue;
            }
            ungrouped.push(idx);
        }
        let grouped = self
            .proj
            .prefs
            .groups
            .iter()
            .map(|g| {
                let members = by_group.remove(&g.id).unwrap_or_default();
                (g.clone(), members)
            })
            .collect();
        (pinned, grouped, ungrouped)
    }

    /// Returns visible (non-archived) project indices split cleanly into `(pinned, others)`,
    /// ordered by user rail order.
    pub fn ordered_rail_project_indices(&self) -> (Vec<usize>, Vec<usize>) {
        let mut visible: Vec<usize> = self
            .engine
            .projects
            .iter()
            .enumerate()
            .filter(|(_, p)| !p.path.trim().is_empty() && !self.is_project_archived(&p.path))
            .map(|(i, _)| i)
            .collect();

        let order = &self.proj.prefs.order;
        visible.sort_by_key(|&i| {
            let key = normalize_project_key(&self.engine.projects[i].path);
            order
                .iter()
                .position(|k| k == &key)
                .unwrap_or(usize::MAX - 1000 + i)
        });

        let mut pinned = Vec::new();
        let mut others = Vec::new();
        for idx in visible {
            if self.is_project_pinned(&self.engine.projects[idx].path) {
                pinned.push(idx);
            } else {
                others.push(idx);
            }
        }
        (pinned, others)
    }

    pub fn open_project_menu(&mut self, menu_key: String, path: String, display_name: String) {
        if self.proj.menu_project_path.as_deref() == Some(menu_key.as_str()) {
            self.proj.close_menu();
            return;
        }
        self.ws.close_popovers();
        self.active_popover = None;
        let current_name = if !display_name.trim().is_empty() {
            display_name
        } else {
            self.engine
                .projects
                .iter()
                .find(|p| p.path == path)
                .map(|p| self.project_display_name(p))
                .unwrap_or_else(|| path.clone())
        };
        let custom_hex = self
            .proj
            .appearance_for(&path)
            .and_then(|a| a.custom_color.clone())
            .unwrap_or_default();

        self.proj.menu_group_id = None;
        self.proj.menu_project_path = Some(menu_key);
        self.proj.menu_name_input = TextEdit::new(current_name);
        self.proj.custom_color_input = TextEdit::new(custom_hex);
        self.proj.custom_color_open = false;
        self.proj.editors_submenu_open = false;
        self.proj.groups_submenu_open = false;
        self.proj.mute_submenu_open = false;

        if !self.proj.editors_loaded {
            self.proj.editors_loaded = true;
            if let Some(handle) = self.app_handle.clone() {
                let _ = rune::task::spawn("watchman-detect-editors", move || {
                    let editors = watchman_engine::detect_external_editors();
                    handle.update_if(move |s, _| {
                        s.proj.editors = editors;
                        true
                    });
                });
            }
        }
    }

    pub fn commit_project_label(&mut self, path: String) {
        let trimmed = self.proj.menu_name_input.text.trim().to_string();
        let default_name = self
            .engine
            .projects
            .iter()
            .find(|p| p.path == path)
            .map(|p| p.name.as_str())
            .unwrap_or("");
        let app = self.proj.appearance_mut(&path);
        if trimmed.is_empty() || trimmed == default_name {
            app.label = None;
        } else {
            app.label = Some(trimmed);
        }
        self.persist_project_prefs();
    }

    pub fn set_project_color_index(&mut self, path: String, idx: Option<usize>) {
        let app = self.proj.appearance_mut(&path);
        app.custom_color = None;
        app.color_index = idx;
        self.proj.custom_color_open = false;
        self.persist_project_prefs();
    }

    pub fn commit_project_custom_color(&mut self, path: String) {
        let raw = self.proj.custom_color_input.text.clone();
        if let Some(hex) = normalize_hex_color(&raw) {
            let app = self.proj.appearance_mut(&path);
            app.color_index = None;
            app.custom_color = Some(hex.clone());
            self.proj.custom_color_input = TextEdit::new(hex);
            self.proj.custom_color_open = false;
            self.persist_project_prefs();
        } else {
            self.push_notice(
                NoticeKind::Warning,
                "Enter a 6-digit hex color (e.g. #d97757)",
                None,
                Some("projects"),
            );
        }
    }

    pub fn set_project_mascot(&mut self, path: String, mascot: String) {
        let app = self.proj.appearance_mut(&path);
        app.mascot = Some(mascot);
        self.persist_project_prefs();
    }

    pub fn pick_project_logo(&mut self, path: String) {
        self.proj.close_menu();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let _ = rune::task::spawn("watchman-pick-project-logo", move || {
            let Some(picked) = watchman_engine::pick_project_logo_dialog(&path) else {
                return;
            };
            let res = watchman_engine::save_project_logo_file(&path, &picked);
            handle.update_if(move |s, _| {
                match res {
                    Ok(saved_path) => {
                        let old = s
                            .proj
                            .appearance_for(&path)
                            .and_then(|a| a.logo_path.clone());
                        if let Some(prev) = old
                            && prev != saved_path
                        {
                            watchman_engine::remove_project_logo_file(&prev);
                            s.proj.logo_images.remove(&prev);
                        }
                        s.proj.appearance_mut(&path).logo_path = Some(saved_path.clone());
                        if let Some(cache) = s.proj.image_cache.clone()
                            && let Ok(bytes) = std::fs::read(&saved_path)
                        {
                            let arc: Arc<[u8]> = bytes.into();
                            s.proj.logo_images.insert(saved_path, cache.load(arc));
                        }
                        s.persist_project_prefs();
                        s.push_notice(
                            NoticeKind::Success,
                            "Project logo updated",
                            None,
                            Some("projects"),
                        );
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Could not save project logo",
                            Some(err),
                            Some("projects"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn clear_project_logo(&mut self, path: String) {
        if let Some(old) = self.proj.appearance_mut(&path).logo_path.take() {
            watchman_engine::remove_project_logo_file(&old);
            self.proj.logo_images.remove(&old);
            self.persist_project_prefs();
        }
    }

    pub fn toggle_project_pin(&mut self, path: String) {
        let app = self.proj.appearance_mut(&path);
        app.pinned = !app.pinned;
        self.proj.close_menu();
        self.persist_project_prefs();
    }

    pub fn toggle_project_mute(&mut self, path: String) {
        if self.is_project_muted(&path) {
            self.resume_project_notifications(path);
        } else {
            self.mute_project_for_hours(path, None);
        }
    }

    pub fn mute_project_for_hours(&mut self, path: String, hours: Option<u64>) {
        let until_ms = match hours {
            None => 0,
            Some(h) => {
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                now_ms + (h as i64) * 3_600_000
            }
        };
        let app = self.proj.appearance_mut(&path);
        app.muted = true;
        app.muted_until_ms = Some(until_ms);
        self.proj.close_menu();
        self.persist_project_prefs();
    }

    pub fn resume_project_notifications(&mut self, path: String) {
        let app = self.proj.appearance_mut(&path);
        app.muted = false;
        app.muted_until_ms = None;
        self.proj.close_menu();
        self.persist_project_prefs();
    }

    pub fn pick_project_background(&mut self, path: String) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let _ = rune::task::spawn("watchman-pick-project-bg", move || {
            let Some(picked) = watchman_engine::pick_project_background_dialog(&path) else {
                return;
            };
            let res = watchman_engine::save_project_background_file(&path, &picked);
            handle.update_if(move |s, _| {
                match res {
                    Ok(saved_path) => {
                        let old = s
                            .proj
                            .appearance_for(&path)
                            .and_then(|a| a.background_path.clone());
                        if let Some(prev) = old
                            && prev != saved_path
                        {
                            watchman_engine::remove_project_background_file(&prev);
                            s.proj.bg_images.remove(&prev);
                        }
                        let app = s.proj.appearance_mut(&path);
                        app.background_path = Some(saved_path.clone());
                        if app.background_opacity.is_none() {
                            app.background_opacity = Some(0.22);
                        }
                        if let Some(cache) = s.proj.image_cache.clone()
                            && let Ok(bytes) = std::fs::read(&saved_path)
                        {
                            let arc: Arc<[u8]> = bytes.into();
                            s.proj.bg_images.insert(saved_path, cache.load(arc));
                        }
                        s.persist_project_prefs();
                        s.push_notice(
                            NoticeKind::Success,
                            "Project background updated",
                            None,
                            Some("projects"),
                        );
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Could not save background image",
                            Some(err),
                            Some("projects"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn set_project_background_opacity(&mut self, path: String, opacity: f32) {
        let clamped = opacity.clamp(0.05, 0.75);
        self.proj.appearance_mut(&path).background_opacity = Some(clamped);
        self.persist_project_prefs();
    }

    pub fn clear_project_background(&mut self, path: String) {
        let old = {
            let app = self.proj.appearance_mut(&path);
            app.background_opacity = None;
            app.background_path.take()
        };
        if let Some(old) = old {
            watchman_engine::remove_project_background_file(&old);
            self.proj.bg_images.remove(&old);
        }
        self.persist_project_prefs();
    }

    pub fn set_project_theme_accent(&mut self, path: String, accent_idx: usize) {
        let app = self.proj.appearance_mut(&path);
        app.theme_accent_index = Some(accent_idx);
        if app.theme_hue.is_none() {
            app.theme_hue = Some(self.theme_hue);
        }
        if app.theme_saturation.is_none() {
            app.theme_saturation = Some(self.theme_saturation);
        }
        self.persist_project_prefs();
    }

    pub fn set_project_theme_hue(&mut self, path: String, hue: f32) {
        let app = self.proj.appearance_mut(&path);
        app.theme_hue = Some(hue.clamp(0.0, 360.0));
        if app.theme_accent_index.is_none() {
            app.theme_accent_index = Some(self.accent);
        }
        if app.theme_saturation.is_none() {
            app.theme_saturation = Some(self.theme_saturation);
        }
        self.persist_project_prefs();
    }

    pub fn set_project_theme_saturation(&mut self, path: String, sat: f32) {
        let app = self.proj.appearance_mut(&path);
        app.theme_saturation = Some(sat.clamp(0.0, 35.0));
        if app.theme_accent_index.is_none() {
            app.theme_accent_index = Some(self.accent);
        }
        if app.theme_hue.is_none() {
            app.theme_hue = Some(self.theme_hue);
        }
        self.persist_project_prefs();
    }

    pub fn reset_project_theme(&mut self, path: String) {
        let app = self.proj.appearance_mut(&path);
        app.theme_accent_index = None;
        app.theme_hue = None;
        app.theme_saturation = None;
        self.persist_project_prefs();
    }

    pub fn open_project_in_terminal(&mut self, path: String) {
        self.proj.close_menu();
        if let Err(err) = watchman_engine::open_in_terminal(&path) {
            self.push_notice(
                NoticeKind::Error,
                "Could not open terminal",
                Some(err),
                Some("projects"),
            );
        }
    }

    pub fn open_project_notification_settings(&mut self) {
        self.proj.close_menu();
        self.open_settings(super::SettingsSection::Inbox);
    }

    pub fn move_project_in_rail(&mut self, path: String, up: bool) {
        let mut keys: Vec<String> = self
            .engine
            .projects
            .iter()
            .filter(|p| !self.is_project_archived(&p.path))
            .map(|p| normalize_project_key(&p.path))
            .collect();
        if !self.proj.prefs.order.is_empty() {
            let cur_order = self.proj.prefs.order.clone();
            keys.sort_by_key(|k| cur_order.iter().position(|x| x == k).unwrap_or(usize::MAX));
        }
        let target = normalize_project_key(&path);
        if let Some(pos) = keys.iter().position(|k| k == &target) {
            if up && pos > 0 {
                keys.swap(pos, pos - 1);
            } else if !up && pos + 1 < keys.len() {
                keys.swap(pos, pos + 1);
            }
            self.proj.prefs.order = keys;
            self.persist_project_prefs();
        }
        self.proj.close_menu();
    }

    pub fn move_project_to_edge(&mut self, path: String, to_top: bool) {
        let mut keys: Vec<String> = self
            .engine
            .projects
            .iter()
            .filter(|p| !self.is_project_archived(&p.path))
            .map(|p| normalize_project_key(&p.path))
            .collect();
        if !self.proj.prefs.order.is_empty() {
            let cur_order = self.proj.prefs.order.clone();
            keys.sort_by_key(|k| cur_order.iter().position(|x| x == k).unwrap_or(usize::MAX));
        }
        let target = normalize_project_key(&path);
        if let Some(pos) = keys.iter().position(|k| k == &target) {
            let item = keys.remove(pos);
            if to_top {
                keys.insert(0, item);
            } else {
                keys.push(item);
            }
            self.proj.prefs.order = keys;
            self.persist_project_prefs();
        }
        self.proj.close_menu();
    }

    fn next_group_name(&self) -> String {
        let taken = |cand: &str| {
            self.proj
                .prefs
                .groups
                .iter()
                .any(|g| g.name.eq_ignore_ascii_case(cand))
        };
        if !taken("New group") {
            return "New group".into();
        }
        for n in 2..=999 {
            let cand = format!("New group {n}");
            if !taken(&cand) {
                return cand;
            }
        }
        "New group".into()
    }

    /// Creates a real project group (optionally assigning `assign_path`), persists it,
    /// syncs it to `inmem` `POST /v1/memory/groups` so cross-project memory search works,
    /// and immediately opens the group's 3-dots menu so the user can name/color/pick mascot.
    pub fn create_project_group(&mut self, assign_path: Option<String>) {
        let name = self.next_group_name();
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let id = format!("grp-{now_ms:x}-{}", self.next_id);
        self.next_id += 1;
        self.proj.prefs.groups.push(ProjectGroupRecord {
            id: id.clone(),
            name: name.clone(),
            color_index: None,
            custom_color: None,
            mascot: None,
            collapsed: false,
        });
        if let Some(ref p) = assign_path {
            let app = self.proj.appearance_mut(p);
            app.group_id = Some(id.clone());
            app.pinned = false;
        }
        self.persist_project_prefs();
        if self.proj.persist_to_disk {
            let grp_name = name;
            let proj_path = assign_path;
            std::thread::spawn(move || {
                let _ = watchman_engine::mutate_memory_group_live(
                    "create",
                    None,
                    Some(&grp_name),
                    None,
                );
                if let Some(p) = proj_path {
                    let _ = watchman_engine::mutate_memory_group_live(
                        "add",
                        Some(&grp_name),
                        None,
                        Some(&p),
                    );
                }
            });
        }
        self.open_group_menu(id);
    }

    pub fn open_group_menu(&mut self, group_id: String) {
        if self.proj.menu_group_id.as_deref() == Some(group_id.as_str()) {
            self.proj.close_menu();
            return;
        }
        self.ws.close_popovers();
        self.active_popover = None;
        let Some(grp) = self
            .proj
            .prefs
            .groups
            .iter()
            .find(|g| g.id == group_id)
            .cloned()
        else {
            return;
        };
        self.proj.menu_project_path = None;
        self.proj.menu_group_id = Some(group_id);
        self.proj.group_name_input = TextEdit::new(grp.name);
        self.proj.group_custom_color_open = false;
        self.proj.group_custom_color_input =
            TextEdit::new(grp.custom_color.unwrap_or_default());
    }

    pub fn commit_group_name(&mut self, group_id: String) {
        let trimmed = self.proj.group_name_input.text.trim().to_string();
        if !trimmed.is_empty()
            && let Some(g) = self.proj.prefs.groups.iter_mut().find(|g| g.id == group_id)
        {
            let old_name = g.name.clone();
            g.name = trimmed.clone();
            self.persist_project_prefs();
            if self.proj.persist_to_disk && !old_name.eq_ignore_ascii_case(&trimmed) {
                std::thread::spawn(move || {
                    if watchman_engine::mutate_memory_group_live(
                        "rename",
                        Some(&old_name),
                        Some(&trimmed),
                        None,
                    )
                    .is_err()
                    {
                        let _ = watchman_engine::mutate_memory_group_live(
                            "create",
                            None,
                            Some(&trimmed),
                            None,
                        );
                    }
                });
            }
        }
    }

    pub fn set_group_color_index(&mut self, group_id: String, idx: Option<usize>) {
        if let Some(g) = self.proj.prefs.groups.iter_mut().find(|g| g.id == group_id) {
            g.custom_color = None;
            g.color_index = idx;
            self.proj.group_custom_color_open = false;
            self.persist_project_prefs();
        }
    }

    pub fn commit_group_custom_color(&mut self, group_id: String) {
        let raw = self.proj.group_custom_color_input.text.clone();
        if let Some(hex) = normalize_hex_color(&raw) {
            if let Some(g) = self.proj.prefs.groups.iter_mut().find(|g| g.id == group_id) {
                g.color_index = None;
                g.custom_color = Some(hex.clone());
                self.proj.group_custom_color_input = TextEdit::new(hex);
                self.proj.group_custom_color_open = false;
                self.persist_project_prefs();
            }
        } else {
            self.push_notice(
                NoticeKind::Warning,
                "Enter a 6-digit hex color (e.g. #d97757)",
                None,
                Some("projects"),
            );
        }
    }

    pub fn set_group_mascot(&mut self, group_id: String, mascot: String) {
        if let Some(g) = self.proj.prefs.groups.iter_mut().find(|g| g.id == group_id) {
            g.mascot = Some(mascot);
            self.persist_project_prefs();
        }
    }

    pub fn toggle_group_collapsed(&mut self, group_id: String) {
        if let Some(g) = self.proj.prefs.groups.iter_mut().find(|g| g.id == group_id) {
            g.collapsed = !g.collapsed;
            self.persist_project_prefs();
        }
    }

    pub fn move_group_in_rail(&mut self, group_id: String, up: bool) {
        if let Some(pos) = self.proj.prefs.groups.iter().position(|g| g.id == group_id) {
            if up && pos > 0 {
                self.proj.prefs.groups.swap(pos, pos - 1);
                self.persist_project_prefs();
            } else if !up && pos + 1 < self.proj.prefs.groups.len() {
                self.proj.prefs.groups.swap(pos, pos + 1);
                self.persist_project_prefs();
            }
        }
        self.proj.close_menu();
    }

    pub fn delete_project_group(&mut self, group_id: String) {
        let old_name = self
            .proj
            .prefs
            .groups
            .iter()
            .find(|g| g.id == group_id)
            .map(|g| g.name.clone());
        self.proj.prefs.groups.retain(|g| g.id != group_id);
        for app in self.proj.prefs.projects.values_mut() {
            if app.group_id.as_deref() == Some(group_id.as_str()) {
                app.group_id = None;
            }
        }
        self.proj.close_menu();
        self.persist_project_prefs();
        if self.proj.persist_to_disk
            && let Some(name) = old_name
        {
            std::thread::spawn(move || {
                let _ = watchman_engine::mutate_memory_group_live(
                    "delete",
                    Some(&name),
                    None,
                    None,
                );
            });
        }
    }

    pub fn assign_project_group(&mut self, path: String, group_id: Option<String>) {
        let prev_group_id = self
            .proj
            .appearance_for(&path)
            .and_then(|a| a.group_id.clone());
        let prev_group_name = prev_group_id.as_deref().and_then(|gid| {
            self.proj
                .prefs
                .groups
                .iter()
                .find(|g| g.id == gid)
                .map(|g| g.name.clone())
        });
        let next_group_name = group_id.as_deref().and_then(|gid| {
            self.proj
                .prefs
                .groups
                .iter()
                .find(|g| g.id == gid)
                .map(|g| g.name.clone())
        });
        let app = self.proj.appearance_mut(&path);
        app.group_id = group_id.clone();
        if group_id.is_some() {
            // Assigning into a group moves it out of Pinned into its group (matches Watchman rail)
            app.pinned = false;
        }
        self.proj.close_menu();
        self.persist_project_prefs();
        if self.proj.persist_to_disk {
            let proj_path = path;
            std::thread::spawn(move || {
                if let Some(old_g) = prev_group_name
                    && next_group_name.as_deref() != Some(old_g.as_str())
                {
                    let _ = watchman_engine::mutate_memory_group_live(
                        "remove",
                        Some(&old_g),
                        None,
                        Some(&proj_path),
                    );
                }
                if let Some(new_g) = next_group_name {
                    let _ = watchman_engine::mutate_memory_group_live(
                        "create",
                        None,
                        Some(&new_g),
                        None,
                    );
                    let _ = watchman_engine::mutate_memory_group_live(
                        "add",
                        Some(&new_g),
                        None,
                        Some(&proj_path),
                    );
                }
            });
        }
    }

    /// Hydrates project groups from `GET /v1/memory/groups` so cross-project memory groups created
    /// in `inmem` / CLI / paired devices appear in Watchman's rail with local colors/mascots preserved.
    pub fn sync_project_groups_from_engine(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let Ok(remote_groups) = watchman_engine::fetch_memory_groups_live() else {
                return;
            };
            if remote_groups.is_empty() {
                return;
            }
            handle.update_if(move |s, _| {
                let mut changed = false;
                for rg in remote_groups {
                    let local_id = if let Some(existing) = s
                        .proj
                        .prefs
                        .groups
                        .iter()
                        .find(|g| g.name.eq_ignore_ascii_case(&rg.name) || g.id == rg.id)
                    {
                        existing.id.clone()
                    } else {
                        let id = if rg.id.is_empty() {
                            format!("grp-inmem-{}", rg.name.to_ascii_lowercase().replace(' ', "-"))
                        } else {
                            rg.id.clone()
                        };
                        s.proj.prefs.groups.push(ProjectGroupRecord {
                            id: id.clone(),
                            name: rg.name.clone(),
                            color_index: None,
                            custom_color: None,
                            mascot: None,
                            collapsed: false,
                        });
                        changed = true;
                        id
                    };
                    for proj_ref in &rg.projects {
                        if let Some(matched) = s.engine.projects.iter().find(|p| {
                            watchman_engine::same_project_ref(&p.path, proj_ref)
                                || p.name.eq_ignore_ascii_case(proj_ref)
                        }) {
                            let matched_path = matched.path.clone();
                            let app = s.proj.appearance_mut(&matched_path);
                            if app.group_id.as_deref() != Some(local_id.as_str()) {
                                app.group_id = Some(local_id.clone());
                                changed = true;
                            }
                        }
                    }
                }
                if changed {
                    s.persist_project_prefs();
                }
                changed
            });
        });
    }

    /// Optimistically removes a project's Proxy brief, Auditor folder, open Automation selection,
    /// and pending decision cards / approval notices from local UI state immediately so removed
    /// or archived projects never leave lingering Proxy/Auditor items or commit review popups.
    fn purge_project_automations_and_cards_locally(&mut self, path: &str) {
        self.auto
            .proxy_config
            .briefs
            .retain(|b| !watchman_engine::same_project_ref(&b.project, path));
        self.auto
            .audit_state
            .settings
            .folders
            .retain(|f| !watchman_engine::same_project_ref(f, path));
        if let Some(ref mut paused) = self.auto.audit_state.settings.paused_folders {
            paused.retain(|f| !watchman_engine::same_project_ref(f, path));
        }
        if self.auto.audit_state.settings.folders.is_empty() {
            self.auto.audit_state.settings.enabled = false;
        }
        if let Some(sel) = &self.auto.selection {
            let clear_sel = match sel {
                super::automations::BuiltinSelection::Proxy(Some(p))
                | super::automations::BuiltinSelection::Auditor(Some(p)) => {
                    watchman_engine::same_project_ref(p, path)
                }
                _ => false,
            };
            if clear_sel {
                self.auto.selection = None;
            }
        }
        // Clear pending OwnerCards & notices belonging to the removed/archived project
        let removed_tokens: Vec<String> = self
            .notices_ui
            .pending_cards
            .iter()
            .filter(|c| watchman_engine::same_project_ref(&c.project, path))
            .map(|c| c.token.clone())
            .collect();
        for tok in removed_tokens {
            self.notices_ui.decided_card_tokens.insert(tok.clone());
            self.notices_ui.minimized_cards.remove(&tok);
            self.notices_ui.bar_set_aside_cards.remove(&tok);
        }
        self.notices_ui
            .pending_cards
            .retain(|c| !watchman_engine::same_project_ref(&c.project, path));
        let short = watchman_engine::project_short_label(path).to_ascii_lowercase();
        let norm_path = path.trim().replace('\\', "/").to_ascii_lowercase();
        self.notices.retain(|n| {
            let detail = n
                .detail
                .as_deref()
                .unwrap_or("")
                .replace('\\', "/")
                .to_ascii_lowercase();
            let title = n.title.replace('\\', "/").to_ascii_lowercase();
            let mentions_path = !norm_path.is_empty()
                && (detail.contains(&norm_path) || title.contains(&norm_path));
            let mentions_short = !short.is_empty()
                && n.kind == NoticeKind::Approval
                && (detail.contains(&short) || title.contains(&short));
            !(mentions_path || mentions_short)
        });
    }

    /// Strips any archived/removed projects after a live engine snapshot and keeps `active_project`
    /// aligned to the previously active live project (never resurrecting archived projects).
    pub(crate) fn reconcile_live_projects(&mut self, prev_active_path: Option<&str>) {
        let proj_state = &self.proj;
        self.engine.projects.retain(|p| {
            !p.path.trim().is_empty()
                && !proj_state
                    .appearance_for(&p.path)
                    .is_some_and(|a| a.archived)
        });
        if let Some(prev_path) = prev_active_path {
            if let Some(idx) = self
                .engine
                .projects
                .iter()
                .position(|p| watchman_engine::same_project_ref(&p.path, prev_path))
            {
                self.active_project = idx;
            } else {
                self.active_project = 0;
            }
        } else if self.active_project >= self.engine.projects.len() {
            self.active_project = 0;
        }
    }

    /// Purges sessions, tabs, and index entries belonging to a removed/archived project.
    fn purge_project_sessions_and_tabs_locally(&mut self, path: &str, delete_disk: bool) {
        let mut removed_sids: Vec<String> = Vec::new();
        for sess in &self.sessions {
            let belongs = !sess.project_path.is_empty()
                && watchman_engine::same_project_ref(&sess.project_path, path);
            if belongs {
                removed_sids.push(sess.id.clone());
                let _ = watchman_engine::cancel_active_harness_turn(&sess.id);
                if delete_disk {
                    let _ = watchman_engine::delete_local_session(&sess.id);
                }
            }
        }
        if delete_disk {
            if self.proj.persist_to_disk {
                let _ = watchman_engine::delete_project_local_sessions(path);
            }
            self.deep.indexed_sessions.retain(|e| {
                !(!e.project_path.is_empty()
                    && watchman_engine::same_project_ref(&e.project_path, path))
                    && !removed_sids.iter().any(|id| id == &e.id)
            });
        }
        if !removed_sids.is_empty() {
            self.sessions
                .retain(|s| !removed_sids.iter().any(|id| id == &s.id));
        }
        self.ws_tabs.tabs.retain(|tab| {
            let tab_matches_proj = !tab.project_path.is_empty()
                && watchman_engine::same_project_ref(&tab.project_path, path);
            let tab_matches_sid = tab
                .session_id
                .as_ref()
                .is_some_and(|sid| removed_sids.iter().any(|id| id == sid));
            !tab_matches_proj && !tab_matches_sid
        });
        self.prune_empty_tab_groups();
        if !self.ws.loaded_cwd.is_empty()
            && watchman_engine::same_project_ref(&self.ws.loaded_cwd, path)
        {
            self.ws.loaded_cwd.clear();
            self.ws.dir_cache.clear();
            self.ws.git_status_map.clear();
            self.ws.git = watchman_engine::GitChangesSnapshot::default();
            self.ws.worktrees.clear();
            self.ws.branches.clear();
            self.ws.active_viewer = None;
        }
        if self.sessions.is_empty() || self.active_session >= self.sessions.len() {
            self.active_session = 0;
        }
        if !self
            .ws_tabs
            .tabs
            .iter()
            .any(|t| t.id == self.ws_tabs.active_tab_id)
        {
            if let Some(first) = self.ws_tabs.tabs.first() {
                let id = first.id.clone();
                self.select_workspace_tab(&id);
            } else {
                self.ws_tabs.active_tab_id.clear();
            }
        }
    }

    pub fn archive_project(&mut self, path: String) {
        let app = self.proj.appearance_mut(&path);
        app.archived = true;
        app.pinned = false;
        self.proj.close_menu();
        self.persist_project_prefs();
        self.purge_project_automations_and_cards_locally(&path);
        self.purge_project_memory_views_locally(&path);
        self.purge_project_sessions_and_tabs_locally(&path, false);
        if let Some(cur) = self.current_project()
            && cur.path == path
            && let Some(next_idx) = self
                .engine
                .projects
                .iter()
                .position(|p| !self.is_project_archived(&p.path))
        {
            self.select_project(next_idx);
        }
        // Strip Proxy & Auditor automations in `inmem` on sidebar Archive as well.
        if !path.trim().is_empty()
            && let Some(handle) = self.app_handle.clone()
        {
            let target = path;
            std::thread::spawn(move || {
                let _ = watchman_engine::remove_project_automations_live(&target);
                handle.update(move |st, _| {
                    st.refresh_automations();
                    st.poll_pending_owner_cards();
                });
            });
        }
    }

    pub fn confirm_remove_project(&mut self, path: String) {
        self.proj.confirm_remove_project = None;
        let norm_key = normalize_project_key(&path);
        // Purge project from both `project-prefs.json` and `archived-projects.json`.
        self.proj
            .prefs
            .projects
            .retain(|k, _| !watchman_engine::same_project_ref(k, &path) && k != &norm_key);
        self.proj
            .prefs
            .order
            .retain(|k| !watchman_engine::same_project_ref(k, &path) && k != &norm_key);
        self.proj.logo_images.remove(&norm_key);
        self.proj.bg_images.remove(&norm_key);
        self.wp_pages
            .archived_projects
            .retain(|p| !watchman_engine::same_project_ref(&p.path, &path));
        if self.proj.persist_to_disk {
            let _ = watchman_engine::save_archived_projects(&self.wp_pages.archived_projects);
        }
        self.proj.close_menu();
        self.persist_project_prefs();
        self.purge_project_automations_and_cards_locally(&path);
        self.purge_project_memory_views_locally(&path);
        self.purge_project_sessions_and_tabs_locally(&path, true);

        // Capture the engine project id BEFORE removing from `self.engine.projects` so `inmem`
        // can still retire/clean it even if its folder was deleted or unregistered from `roots`.
        let proj_id = self
            .engine
            .projects
            .iter()
            .find(|p| watchman_engine::same_project_ref(&p.path, &path) || p.id == path)
            .map(|p| p.id.clone())
            .unwrap_or_default();
        // Drop the project from the sidebar list immediately and switch selection if needed
        let was_current = self
            .current_project()
            .map(|p| watchman_engine::same_project_ref(&p.path, &path))
            .unwrap_or(false);
        self.engine.projects.retain(|p| {
            !watchman_engine::same_project_ref(&p.path, &path)
                && (proj_id.is_empty() || p.id != proj_id)
        });
        if was_current || self.active_project >= self.engine.projects.len() {
            if let Some(next_idx) = self
                .engine
                .projects
                .iter()
                .position(|p| !self.is_project_archived(&p.path))
            {
                self.select_project(next_idx);
            } else {
                self.active_project = 0;
            }
        }

        // Retire project in `inmem`, strip Proxy/Auditor automations, back up DB, and dismiss cards.
        if (!path.trim().is_empty() || !proj_id.is_empty())
            && let Some(handle) = self.app_handle.clone()
        {
            let target = path;
            let target_id = proj_id;
            let key_clean = norm_key;
            std::thread::spawn(move || {
                let res = watchman_engine::remove_project_completely_live(&target_id, &target);
                handle.update(move |st, _| {
                    // Always keep prefs & archive purged even if `inmem` already retired it (404).
                    st.proj.prefs.projects.retain(|k, _| {
                        !watchman_engine::same_project_ref(k, &target) && k != &key_clean
                    });
                    st.proj.prefs.order.retain(|k| {
                        !watchman_engine::same_project_ref(k, &target) && k != &key_clean
                    });
                    st.proj.logo_images.remove(&key_clean);
                    st.proj.bg_images.remove(&key_clean);
                    st.wp_pages
                        .archived_projects
                        .retain(|p| !watchman_engine::same_project_ref(&p.path, &target));
                    if st.proj.persist_to_disk {
                        let _ =
                            watchman_engine::save_archived_projects(&st.wp_pages.archived_projects);
                    }
                    st.persist_project_prefs();
                    if let Err(err) = res
                        && !err.to_ascii_lowercase().contains("not found")
                        && !err.contains("404")
                    {
                        st.push_notice(
                            NoticeKind::Error,
                            "Project removal failed to clean engine data",
                            Some(err),
                            Some("projects"),
                        );
                    }
                    st.refresh_engines();
                    st.refresh_automations();
                    st.poll_pending_owner_cards();
                    st.refresh_memory_dashboard();
                    st.refresh_topics_projects_and_list();
                    st.refresh_tool_records_projects_and_data();
                });
            });
        }
    }

    /// Opens the native folder picker to add a project folder to Watchman and `inmem`.
    pub fn add_project_folder_dialog(&mut self, assign_to_group: Option<String>) {
        self.proj.close_menu();
        let Some(picked) = watchman_engine::pick_folder_dialog("Open project folder") else {
            return;
        };
        let path = picked.trim().to_string();
        if path.is_empty() {
            return;
        }
        if let Some(reason) = watchman_engine::is_refused_project_folder(&path) {
            self.push_notice(
                NoticeKind::Error,
                "Folder cannot be added as a project",
                Some(format!(
                    "Watchman cannot register {reason} as a project folder. Choose a dedicated project subfolder instead."
                )),
                Some("projects"),
            );
            return;
        }
        // Clear any prior archived flag for this folder in local prefs & assign group if requested
        let app = self.proj.appearance_mut(&path);
        app.archived = false;
        if let Some(ref gid) = assign_to_group {
            app.group_id = Some(gid.clone());
        }
        self.persist_project_prefs();

        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let target = path.clone();
        std::thread::spawn(move || {
            let res = watchman_engine::register_project_folder(&target, None);
            if res.is_ok() {
                let _ = watchman_engine::ensure_project_repository(&target, false);
                let _ = watchman_engine::sync_project_env_secrets_once(&target);
            }
            handle.update(move |st, _| match res {
                Ok(_) => {
                    st.proj.prefs = watchman_engine::load_project_prefs();
                    if let Some(gid) = assign_to_group {
                        let a = st.proj.appearance_mut(&target);
                        a.archived = false;
                        a.group_id = Some(gid);
                        st.persist_project_prefs();
                    }
                    st.hydrate_saved_project_logos();
                    st.refresh_engines();
                    st.refresh_automations();
                    st.refresh_memory_dashboard();
                    st.refresh_topics_projects_and_list();
                    st.refresh_tool_records_projects_and_data();
                    st.push_notice(
                        NoticeKind::Success,
                        "Project added",
                        Some(target),
                        Some("projects"),
                    );
                }
                Err(e) => {
                    st.push_notice(
                        NoticeKind::Error,
                        "Could not add project",
                        Some(e),
                        Some("projects"),
                    );
                }
            });
        });
    }

    pub fn open_project_in_editor(&mut self, editor_cmd: String, path: String) {
        self.proj.close_menu();
        if let Err(err) = watchman_engine::open_in_external_editor(&editor_cmd, &path) {
            self.push_notice(
                NoticeKind::Error,
                "Could not open project in editor",
                Some(err),
                Some("projects"),
            );
        }
    }

    /// Opens the 1:1 `NewProjectDialog.tsx` modal ("Start a new project?") for a blank project session.
    pub fn open_new_project_dialog(
        &mut self,
        session_id: String,
        suggested_name: String,
        summary: String,
    ) {
        let session_title = self
            .sessions
            .iter()
            .find(|x| x.id == session_id)
            .map(|x| x.title.clone())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "New project".into());
        let place = self
            .proj
            .projects_place
            .clone()
            .or_else(|| watchman_engine::default_projects_place().ok())
            .unwrap_or_else(watchman_engine::ensure_default_projects_place);
        let initial_name = suggested_name.trim().to_string();
        self.proj.new_project_dialog = Some(super::NewProjectDialogState {
            session_id,
            session_title,
            name_input: TextEdit::new(&initial_name),
            place,
            summary,
            place_problem: None,
            busy: false,
        });
    }

    pub fn close_new_project_dialog(&mut self) {
        if let Some(dlg) = self.proj.new_project_dialog.take() {
            watchman_engine::app_log_line(
                "projects.create.cancel",
                &format!("sid={} name={}", dlg.session_id, dlg.name_input.text.trim()),
            );
        }
        if let Some(tx) = self.proj.pending_project_create_reply.take() {
            let _ = tx.send(Err(
                "The owner did not agree to make this project. Nothing was made. Ask what they want changed."
                    .into(),
            ));
        }
    }

    pub fn pick_new_project_place_dialog(&mut self) {
        let Some(picked) = watchman_engine::pick_folder_dialog("Where should new projects go?")
        else {
            return;
        };
        let path = picked.trim().to_string();
        if path.is_empty() {
            return;
        }
        if let Some(ref mut dlg) = self.proj.new_project_dialog {
            if let Some(refused) = watchman_engine::refused_project_place(&path) {
                dlg.place_problem = Some(format!(
                    "{path} is {refused}. Pick a folder of its own for projects."
                ));
            } else {
                dlg.place_problem = None;
                dlg.place = path;
            }
        }
    }

    /// Creates `<place>/<name>` + `git init`, registers in `inmem`, adds to `PROJECTS`,
    /// and binds the blank New Project session to the freshly created project folder.
    pub fn confirm_create_new_project(&mut self) {
        let Some(dlg) = self.proj.new_project_dialog.as_mut() else {
            return;
        };
        if dlg.busy {
            return;
        }
        let name = dlg.name_input.text.trim().to_string();
        let place = dlg.place.trim().to_string();
        if let Err(err) = watchman_engine::valid_project_name(&name) {
            dlg.place_problem = Some(err);
            return;
        }
        if let Some(refused) = watchman_engine::refused_project_place(&place) {
            dlg.place_problem = Some(format!(
                "{place} is {refused}. Pick a folder of its own for projects."
            ));
            return;
        }
        dlg.place_problem = None;
        dlg.busy = true;
        let sid = dlg.session_id.clone();
        let dlg_summary = dlg.summary.clone();

        match watchman_engine::create_project_folder(&place, &name) {
            Ok(created_path) => {
                self.proj.projects_place = Some(place);
                self.proj.new_project_dialog = None;
                let pending_tool_reply = self.proj.pending_project_create_reply.take();
                let orch_was_active = self.is_orchestration_active();

                let folder_name = std::path::Path::new(&created_path)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(&name)
                    .to_string();

                watchman_engine::app_log_line(
                    "projects.create.ok",
                    &format!("sid={sid} name={folder_name} path={created_path} orch={orch_was_active}"),
                );
                // If this exact folder path was previously removed/archived, clear its stale
                // `archived = true` flag immediately so both the project rail AND the live
                // session transcript are visible right away (never hidden behind empty-session!).
                let app = self.proj.appearance_mut(&created_path);
                app.archived = false;
                self.persist_project_prefs();

                let mut original_request = String::new();
                // Bind the blank session + its workspace tab immediately to the newly created project
                if let Some(sess) = self.sessions.iter_mut().find(|x| x.id == sid) {
                    original_request = sess
                        .turns
                        .iter()
                        .find_map(|t| {
                            let p = t.user_prompt.trim();
                            (!p.is_empty()).then(|| p.to_string())
                        })
                        .unwrap_or_default();
                    sess.project_path = created_path.clone();
                    sess.is_new_project = false;
                    sess.branch = "main".into();
                    sess.provider_session_id = None;
                    sess.memory_primed_agent = None;
                    if sess.title == "New project" {
                        sess.title = folder_name.clone();
                    }
                    if self.proj.persist_to_disk {
                        super::session::persist_session_local(sess);
                    }
                }
                if original_request.trim().is_empty() {
                    original_request = if !dlg_summary.trim().is_empty() {
                        dlg_summary
                    } else {
                        format!("Build {folder_name}")
                    };
                }
                for tab in &mut self.ws_tabs.tabs {
                    if tab.session_id.as_deref() == Some(sid.as_str()) {
                        tab.project_path = created_path.clone();
                        tab.project_name = folder_name.clone();
                    }
                }
                // Insert into `self.engine.projects` right away and select it
                if let Some(existing_idx) = self
                    .engine
                    .projects
                    .iter()
                    .position(|p| watchman_engine::same_project_ref(&p.path, &created_path))
                {
                    self.active_project = existing_idx;
                } else {
                    self.engine.projects.insert(
                        0,
                        ProjectItem {
                            id: folder_name.to_ascii_lowercase(),
                            name: folder_name.clone(),
                            path: created_path.clone(),
                            branch: "main".into(),
                            branches: vec!["main".into()],
                            additions: 0,
                            deletions: 0,
                            pinned: false,
                        },
                    );
                    self.active_project = 0;
                }
                self.ws.reset_for_project();

                let target = created_path.clone();
                let folder_name_bg = folder_name.clone();
                let sid_bg = sid.clone();
                let req_bg = original_request.clone();
                if let Some(handle) = self.app_handle.clone() {
                    let _ = rune::task::spawn("watchman-register-new-project", move || {
                        let reg_res = watchman_engine::register_fresh_project_folder(&target, None);
                        let setup_res = watchman_engine::observe_project_setup(&target, false);
                        watchman_engine::app_log_line(
                            "projects.setup.observe",
                            &format!(
                                "cwd={target} reg_ok={} setup_ok={}",
                                reg_res.is_ok(),
                                setup_res.is_ok()
                            ),
                        );
                        let _ = watchman_engine::register_session_app_grant(&sid_bg, &target);
                        let memory_note = match reg_res {
                            Ok(_) => "Added to memory as a project.".to_string(),
                            Err(ref err) => format!(
                                "Memory could not add it yet ({err}); it is added when the next turn starts."
                            ),
                        };
                        let resumed_live_tool = if let Some(tx) = pending_tool_reply {
                            let ok = tx
                                .send(Ok(serde_json::json!({
                                    "created": true,
                                    "path": target,
                                    "name": folder_name_bg,
                                    "memory": memory_note,
                                    "note": "The project folder is made and git is started in it. Continue inside this folder with the owner's request."
                                })))
                                .is_ok();
                            watchman_engine::app_log_line(
                                "projects.create.resumed_tool",
                                &format!("sid={sid_bg} cwd={target} delivered={ok}"),
                            );
                            ok
                        } else {
                            false
                        };
                        let sid_ui = sid_bg.clone();
                        handle.update_if(move |st, _| {
                            st.refresh_engines();
                            st.refresh_workspace_sidebar();
                            // If the agent already ended its turn (e.g. via `[CREATE_PROJECT: ...]`)
                            // or its tool call disconnected, auto-continue inside the newly created
                            // folder immediately so Orchestrator / Lead NEVER stops dead here!
                            let should_auto_continue = st
                                .sessions
                                .iter()
                                .find(|x| x.id == sid_ui)
                                .is_some_and(|sess| {
                                    !sess.busy
                                        && sess.orch_run.is_none()
                                        && sess.orch_proposal.is_none()
                                });
                            if should_auto_continue {
                                let use_orch = orch_was_active || st.is_orchestration_active();
                                let prompt = if use_orch {
                                    format!(
                                        "/orchestrator {req_bg}"
                                    )
                                } else {
                                    req_bg.clone()
                                };
                                watchman_engine::app_log_line(
                                    "projects.create.auto_continue",
                                    &format!(
                                        "sid={sid_ui} cwd={target} orch={use_orch} resumed_live_tool={resumed_live_tool}"
                                    ),
                                );
                                st.submit_automated_session_prompt(&sid_ui, prompt);
                            }
                            true
                        });
                    });
                } else if let Some(tx) = pending_tool_reply {
                    let _ = tx.send(Ok(serde_json::json!({
                        "created": true,
                        "path": created_path,
                        "name": folder_name,
                        "memory": "Added to memory as a project.",
                        "note": "The project folder is made and git is started in it. Continue right now inside this folder."
                    })));
                }
                self.push_notice(
                    NoticeKind::Success,
                    format!("Created project {folder_name}"),
                    Some(created_path),
                    Some("projects"),
                );
            }
            Err(err) => {
                if let Some(ref mut d) = self.proj.new_project_dialog {
                    d.busy = false;
                    d.place_problem = Some(err);
                }
            }
        }
    }
}

#[cfg(test)]
mod new_project_continue_tests {
    use super::*;

    #[test]
    fn close_new_project_dialog_rejects_pending_tool_waiter() {
        let mut st = WatchmanState::default();
        st.proj.persist_to_disk = false;
        let (tx, rx) = std::sync::mpsc::channel();
        st.proj.pending_project_create_reply = Some(tx);
        st.open_new_project_dialog("s-1".into(), "demo".into(), "Demo app".into());
        st.close_new_project_dialog();
        assert!(st.proj.new_project_dialog.is_none());
        let err = rx
            .recv_timeout(std::time::Duration::from_millis(200))
            .expect("reply sent")
            .expect_err("expected owner declined error");
        assert!(err.contains("did not agree"));
    }

    #[test]
    fn confirm_create_new_project_resolves_tool_waiter_and_binds_session() {
        let tmp_parent = std::env::temp_dir().join(format!(
            "wm-new-proj-test-{}",
            watchman_engine::current_unix_ms()
        ));
        std::fs::create_dir_all(&tmp_parent).expect("create temp parent");
        let place = tmp_parent.to_string_lossy().to_string();

        let mut st = WatchmanState::default();
        st.proj.persist_to_disk = false;
        if st.sessions.is_empty() {
            st.new_session();
        }
        let sid = st
            .sessions
            .first()
            .map(|s| s.id.clone())
            .expect("created session");
        if let Some(sess) = st.sessions.first_mut() {
            sess.is_new_project = true;
            sess.project_path.clear();
            sess.title = "New project".into();
        }
        let (tx, rx) = std::sync::mpsc::channel();
        st.proj.pending_project_create_reply = Some(tx);
        st.proj.projects_place = Some(place.clone());
        // Simulate a previously removed/archived project at the exact same path!
        let expected_path = tmp_parent.join("pool-game-test").to_string_lossy().to_string();
        st.proj.appearance_mut(&expected_path).archived = true;
        assert!(st.is_project_archived(&expected_path));
        st.open_new_project_dialog(sid.clone(), "pool-game-test".into(), "2P pool game".into());
        if let Some(ref mut dlg) = st.proj.new_project_dialog {
            dlg.place = place;
        }
        st.confirm_create_new_project();

        let reply = rx
            .recv_timeout(std::time::Duration::from_millis(500))
            .expect("tool reply delivered")
            .expect("project created ok");
        assert_eq!(reply.get("created").and_then(|v| v.as_bool()), Some(true));
        let created = reply
            .get("path")
            .and_then(|v| v.as_str())
            .expect("created path");
        assert!(std::path::Path::new(created).join(".git").is_dir());
        assert!(!st.is_project_archived(created));
        let sess = st.sessions.iter().find(|s| s.id == sid).expect("session");
        assert!(!sess.is_new_project);
        assert_eq!(sess.project_path, created);

        let _ = std::fs::remove_dir_all(&tmp_parent);
    }

    #[test]
    fn confirm_remove_project_clears_archived_entry_completely() {
        let mut st = WatchmanState::default();
        st.proj.persist_to_disk = false;
        let path = r"D:\Systum\pool-game-remove-test".to_string();
        st.proj.appearance_mut(&path).pinned = true;
        st.proj.prefs.order.push(normalize_project_key(&path));
        st.confirm_remove_project(path.clone());
        assert!(!st.is_project_archived(&path));
        assert!(st.proj.appearance_for(&path).is_none());
        assert!(
            !st.proj
                .prefs
                .order
                .iter()
                .any(|k| k == &normalize_project_key(&path))
        );
    }
}
