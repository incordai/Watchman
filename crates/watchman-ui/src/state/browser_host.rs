//! Reactive state & actions for Watchman Browser (1:1 port of `BrowserTabView.tsx`,
//! `IncordSearchHome.tsx`, `IncordSearchResults.tsx`, `MarketPanel.tsx`, and `browserTabs.ts`).
//!
//! Backed by `watchman-browser` (persistent headless Chromium CDP streaming live GPU frames
//! straight into `rune::Pixels`, full pointer/wheel/key forwarding, Watchman Device Emulation,
//! `design.js` Element Picker, PNG screenshot-to-chat, and Agent Page Tools).

#![forbid(unsafe_code)]

use std::sync::Arc;

use rune::{Key, KeyEvent, TextEdit};
use watchman_browser::{
    BrowserTabHandle, ConsoleLog, DEFAULT_CATEGORY, DeviceView, MarketData, MouseButton, MouseKind,
    NavigationTarget, PAGE_SIZE, PickedElement, SearchAnswer, SearchEngine, SocialSite,
    TabLiveState, category_by_id, demo_market, discover_chromium_bin, display_host_path,
    resolve_input, run_incord_search, search_address_for_engine,
};
use watchman_kit::NoticeKind;

use super::{ChatSidePane, Page, WatchmanState, WorkspaceTabEntry};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum BrowserTabMode {
    #[default]
    Home,
    Results,
    WebPage,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ResultsViewTab {
    #[default]
    Human,
    Ai,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ResultDetailTab {
    #[default]
    Summary,
    Comments,
    Conclusion,
    Questions,
}

pub struct BrowserPaneTab {
    pub id: String,
    pub mode: BrowserTabMode,
    pub title: String,
    pub address: TextEdit,
    pub search_input: TextEdit,
    pub category: String,
    pub search_engine: SearchEngine,
    pub engine_menu_open: bool,
    pub operator_menu_open: bool,
    pub hovered_category: Option<String>,
    pub hover_started_ms: u64,
    pub anim_now_ms: u64,
    pub device: DeviceView,
    pub device_menu_open: bool,
    pub capture_menu_open: bool,
    pub results_tab: ResultsViewTab,
    pub answer: Option<SearchAnswer>,
    pub market: Option<MarketData>,
    pub market_hover_idx: Option<usize>,
    pub results_shown: usize,
    pub expanded_result_id: Option<String>,
    pub expanded_detail_tab: ResultDetailTab,
    pub social_slider: Option<SocialSite>,
    pub search_busy: bool,
    pub mic_listening: bool,
    pub copied_json: bool,
    pub viewport_size: [u32; 2],
    pub cdp: Option<BrowserTabHandle>,
    pub capturing_shot: bool,
    pub picked_element: Option<PickedElement>,
    pub console_open: bool,
    pub console_log: Option<ConsoleLog>,
    pub rules_open: bool,
    pub error: Option<String>,
    pub last_attempted_url: String,
    pub last_synced_url: String,
    pub last_frame_seq: u64,
    pub last_has_favicon: bool,
    pub last_favicon_key: String,
}

impl BrowserPaneTab {
    pub fn new(id: String, device: DeviceView) -> Self {
        Self {
            id,
            mode: BrowserTabMode::Home,
            title: "Incord X".into(),
            address: TextEdit::new(""),
            search_input: TextEdit::new(""),
            category: DEFAULT_CATEGORY.into(),
            search_engine: SearchEngine::Google,
            engine_menu_open: false,
            operator_menu_open: false,
            hovered_category: None,
            hover_started_ms: 0,
            anim_now_ms: 0,
            device,
            device_menu_open: false,
            capture_menu_open: false,
            results_tab: ResultsViewTab::Human,
            answer: None,
            market: None,
            market_hover_idx: None,
            results_shown: PAGE_SIZE,
            expanded_result_id: None,
            expanded_detail_tab: ResultDetailTab::Summary,
            social_slider: None,
            search_busy: false,
            mic_listening: false,
            copied_json: false,
            viewport_size: [1080, 680],
            cdp: None,
            capturing_shot: false,
            picked_element: None,
            console_open: false,
            console_log: None,
            rules_open: false,
            error: None,
            last_attempted_url: String::new(),
            last_synced_url: String::new(),
            last_frame_seq: 0,
            last_has_favicon: false,
            last_favicon_key: String::new(),
        }
    }

    pub fn live_state(&self) -> TabLiveState {
        self.cdp
            .as_ref()
            .map(BrowserTabHandle::snapshot)
            .unwrap_or_default()
    }

    pub fn display_title(&self) -> String {
        if self.mode == BrowserTabMode::WebPage {
            let live = self.live_state();
            if !live.title.trim().is_empty() && live.title != "about:blank" {
                return live.title;
            }
            if !live.url.trim().is_empty() && live.url != "about:blank" {
                return display_host_path(&live.url);
            }
        }
        if self.mode == BrowserTabMode::Results
            && let Some(ref ans) = self.answer {
                return format!("{} · Incord X", ans.query);
            }
        self.title.clone()
    }
}

pub struct BrowserHostState {
    pub tabs: Vec<BrowserPaneTab>,
    pub active_tab_id: String,
    pub next_seq: u64,
    pub last_device: DeviceView,
    pub chromium_bin: Option<String>,
    pub pending_clipboard: Option<String>,
}

impl Default for BrowserHostState {
    fn default() -> Self {
        let first_id = "browser-1".to_string();
        let chromium_bin = discover_chromium_bin().map(|p| p.display().to_string());
        Self {
            tabs: vec![BrowserPaneTab::new(first_id.clone(), DeviceView::Desktop)],
            active_tab_id: first_id,
            next_seq: 2,
            last_device: DeviceView::Desktop,
            chromium_bin,
            pending_clipboard: None,
        }
    }
}

impl BrowserHostState {
    pub fn find(&self, id: &str) -> Option<&BrowserPaneTab> {
        self.tabs.iter().find(|t| t.id == id)
    }

    pub fn find_mut(&mut self, id: &str) -> Option<&mut BrowserPaneTab> {
        self.tabs.iter_mut().find(|t| t.id == id)
    }

    pub fn active(&self) -> Option<&BrowserPaneTab> {
        self.find(&self.active_tab_id).or_else(|| self.tabs.first())
    }

    pub fn active_mut(&mut self) -> Option<&mut BrowserPaneTab> {
        let id = self.active_tab_id.clone();
        if let Some(pos) = self.tabs.iter().position(|t| t.id == id) {
            return self.tabs.get_mut(pos);
        }
        self.tabs.first_mut()
    }
}

impl WatchmanState {
    /// Creates a new Watchman Browser tab and activates it.
    pub fn create_browser_tab(&mut self, initial_url: Option<String>) -> String {
        let id = format!("browser-{}", self.browser.next_seq);
        self.browser.next_seq += 1;
        let device = self.browser.last_device;
        self.browser.tabs.push(BrowserPaneTab::new(id.clone(), device));
        self.browser.active_tab_id = id.clone();
        if let Some(url) = initial_url
            && !url.trim().is_empty() {
                self.browser_open_url(&id, url);
            }
        id
    }

    /// Opens a live Watchman Browser tab directly in the Top `TitleBar` strip (just like
    /// `BrowserTabView.tsx` in the old Watchman — right alongside Sessions, Files & Terminals!).
    pub fn open_browser_in_top_bar(&mut self, initial_url: Option<String>) {
        let reuse_first = !self
            .ws_tabs
            .tabs
            .iter()
            .any(|t| t.browser_tab_id.as_deref() == Some("browser-1"))
            && self.browser.find("browser-1").is_some();
        let btab_id = if reuse_first {
            self.browser.active_tab_id = "browser-1".into();
            if let Some(url) = initial_url {
                self.browser_submit_input("browser-1", url);
            }
            "browser-1".into()
        } else {
            self.create_browser_tab(initial_url)
        };
        let tab_id = format!("wtab-{}", self.ws_tabs.next_tab_seq);
        self.ws_tabs.next_tab_seq += 1;
        let (proj_path, proj_name) = self
            .current_project()
            .map(|p| (p.path.clone(), self.project_display_name(p)))
            .unwrap_or_else(|| (String::new(), "Browser".into()));

        self.ws_tabs.tabs.push(WorkspaceTabEntry {
            id: tab_id.clone(),
            project_path: proj_path,
            project_name: proj_name,
            session_id: None,
            terminal_id: None,
            browser_tab_id: Some(btab_id),
            group_id: None,
            editor_files: Vec::new(),
            active_file_id: None,
            split_ratio: 0.5,
        });
        self.ws_tabs.active_tab_id = tab_id;
        self.navigate(Page::Workspace);
    }

    /// Universal in-app link router: opens EVERY web, whiteboard, doc, news, or terminal URL
    /// inside Watchman's built-in Browser (NEVER kicking the user outside the app!).
    /// - When on `Page::Chat`: opens right inside the Chat side-by-side Browser pane so screenshots
    ///   and picked elements attach directly to the Chat input box!
    /// - Otherwise: opens in the Workspace Top-Bar Watchman Browser.
    pub fn open_link_in_watchman_browser(&mut self, raw_url: String) {
        let trimmed = raw_url.trim();
        if trimmed.is_empty() {
            return;
        }
        if watchman_engine::is_board_link(trimmed) {
            self.open_or_reuse_board_tab(trimmed.to_string());
            return;
        }
        if self.page == Page::Chat {
            self.open_chat_browser_pane(Some(trimmed.to_string()));
        } else {
            self.open_browser_in_top_bar(Some(trimmed.to_string()));
        }
    }

    /// One-Board-One-Tab router (`boardLook.ts` 1:1): stamps Watchman's live `theme=dark|light`
    /// and `glass=1|0` into `#wm=1` board links, remembers the URL for Hands-Free `/api/voice`
    /// mirroring, and reuses any already-open board tab instead of spawning duplicates.
    pub fn open_or_reuse_board_tab(&mut self, raw_url: String) {
        let dark = self.appearance != super::ColorScheme::Light;
        let glass = self.body_glass;
        let styled = watchman_engine::with_board_look(&raw_url, dark, glass);
        if watchman_engine::is_board_link(&styled) {
            self.studio.wb_live_board_url = Some(styled.clone());
        }
        if self.page == Page::Chat {
            if let Some(existing_btab) = self
                .browser
                .tabs
                .iter()
                .find(|t| watchman_engine::is_board_link(&t.last_attempted_url))
                .map(|t| t.id.clone())
            {
                self.browser.active_tab_id = existing_btab.clone();
                self.browser_open_url(&existing_btab, styled);
                let pane = ChatSidePane::Browser(existing_btab);
                if !self.uma.chat_top_tabs.contains(&pane) {
                    self.uma.chat_top_tabs.push(pane.clone());
                }
                self.uma.side_pane = pane;
                return;
            }
            self.open_chat_browser_pane(Some(styled));
            return;
        }
        if let Some(existing_btab) = self
            .browser
            .tabs
            .iter()
            .find(|t| watchman_engine::is_board_link(&t.last_attempted_url))
            .map(|t| t.id.clone())
        {
            self.browser.active_tab_id = existing_btab.clone();
            self.browser_open_url(&existing_btab, styled.clone());
            if let Some(wtab) = self
                .ws_tabs
                .tabs
                .iter()
                .find(|w| w.browser_tab_id.as_deref() == Some(existing_btab.as_str()))
                .map(|w| w.id.clone())
            {
                self.ws_tabs.active_tab_id = wtab;
                self.navigate(Page::Workspace);
                return;
            }
        }
        self.open_browser_in_top_bar(Some(styled));
    }

    pub fn close_browser_host_tab(&mut self, tab_id: &str) {
        if self.browser.tabs.len() <= 1 {
            // Reset the last tab cleanly to Incord X Search Home
            let dev = self.browser.last_device;
            if let Some(tab) = self.browser.find_mut(tab_id) {
                *tab = BrowserPaneTab::new(tab_id.to_string(), dev);
            }
            return;
        }
        if let Some(pos) = self.browser.tabs.iter().position(|t| t.id == tab_id) {
            self.browser.tabs.remove(pos);
            if self.browser.active_tab_id == tab_id {
                let next = pos.min(self.browser.tabs.len() - 1);
                self.browser.active_tab_id = self.browser.tabs[next].id.clone();
            }
        }
    }

    pub fn select_browser_host_tab(&mut self, tab_id: &str) {
        if self.browser.tabs.iter().any(|t| t.id == tab_id) {
            self.browser.active_tab_id = tab_id.to_string();
        }
    }

    /// Submits either the Incord X Search Box or Toolbar Address Bar.
    /// - Direct addresses (`https://`, `localhost:5173`, `docs.rs`) open live in Chromium CDP.
    /// - Search queries (including `site:`, `filetype:pdf`, `business:`, `finance:`, `research:`,
    ///   `commerce:`) open live in **Google** (default, or DuckDuckGo / Brave / Bing) with pre-built
    ///   organized search operators — or in the `Incord X Demo` view when explicitly selected.
    pub fn browser_submit_input(&mut self, tab_id: &str, raw: String) {
        let (cat, engine) = self
            .browser
            .find(tab_id)
            .map(|t| (t.category.clone(), t.search_engine))
            .unwrap_or_else(|| (DEFAULT_CATEGORY.into(), SearchEngine::Google));
        match resolve_input(&raw, &cat) {
            Some(NavigationTarget::Address(url)) => self.browser_open_url(tab_id, url),
            Some(NavigationTarget::Search { query, category }) => {
                if engine == SearchEngine::IncordXDemo {
                    self.browser_run_search(tab_id, query, category);
                } else {
                    let url = search_address_for_engine(engine, &query, &category);
                    self.browser_open_url(tab_id, url);
                }
            }
            None => {}
        }
    }

    /// Inserts a pre-built search operator (`site:`, `filetype:pdf`, `intitle:`, etc.) into the
    /// active Incord X search box so users can build structured queries in one click.
    pub fn browser_insert_search_operator(&mut self, tab_id: &str, op: &str) {
        if let Some(tab) = self.browser.find_mut(tab_id) {
            let cur = tab.search_input.text.trim_end();
            if cur.is_empty() {
                tab.search_input = TextEdit::new(op);
            } else if cur.ends_with(op.trim()) {
            } else {
                tab.search_input = TextEdit::new(format!("{cur} {op}"));
            }
        }
    }

    /// Opens a real live webpage using the persistent Chromium CDP engine streaming directly into `rune::Pixels`.
    pub fn browser_open_url(&mut self, tab_id: &str, url: String) {
        let url = watchman_browser::normalize_address(&url).unwrap_or(url);
        let (vw, vh, device, has_handle) = {
            let Some(tab) = self.browser.find_mut(tab_id) else {
                return;
            };
            tab.mode = BrowserTabMode::WebPage;
            tab.address = TextEdit::new(&url);
            tab.last_attempted_url = url.clone();
            tab.last_synced_url = url.clone();
            tab.title = display_host_path(&url);
            tab.error = None;
            tab.social_slider = None;
            (
                tab.viewport_size[0],
                tab.viewport_size[1],
                tab.device,
                tab.cdp.is_some(),
            )
        };

        if has_handle {
            if let Some(tab) = self.browser.find(tab_id)
                && let Some(ref handle) = tab.cdp {
                    handle.navigate(url);
                }
            return;
        }

        let handle_opt = self.app_handle.clone();
        let wake: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
            if let Some(ref h) = handle_opt {
                h.update(|_, _| {});
            }
        });

        // Spawn engine tab on a background thread so UI never blocks
        let tid = tab_id.to_string();
        let url_bg = url.clone();
        let Some(app_h) = self.app_handle.clone() else {
            // Headless test mode (no event loop): mark as WebPage without spawning network/browser thread
            return;
        };
        std::thread::spawn(move || {
            let res = BrowserTabHandle::open(url_bg, vw, vh, device, wake);
            app_h.update(move |s, _| {
                if let Some(tab) = s.browser.find_mut(&tid) {
                    match res {
                        Ok(cdp) => {
                            if tab.viewport_size[0] != vw || tab.viewport_size[1] != vh {
                                cdp.set_viewport(
                                    tab.viewport_size[0],
                                    tab.viewport_size[1],
                                    tab.device,
                                );
                            }
                            tab.cdp = Some(cdp);
                            tab.error = None;
                        }
                        Err(err) => {
                            tab.error = Some(err);
                        }
                    }
                }
            });
        });
    }

    /// Runs an Incord X Search (`IncordSearchResults.tsx`), populating Human + AI JSON + MarketPanel.
    pub fn browser_run_search(&mut self, tab_id: &str, query: String, category: String) {
        let q = query.trim().to_string();
        if q.is_empty() {
            return;
        }
        let cat = category_by_id(&category).id.to_string();
        if let Some(tab) = self.browser.find_mut(tab_id) {
            tab.mode = BrowserTabMode::Results;
            tab.category = cat.clone();
            tab.search_input = TextEdit::new(&q);
            tab.address = TextEdit::new(&q);
            tab.title = format!("{q} · Incord X");
            tab.results_shown = PAGE_SIZE;
            tab.expanded_result_id = None;
            tab.social_slider = None;
            tab.copied_json = false;
            tab.search_busy = true;
            tab.error = None;
            if cat == "finance" {
                tab.market = Some(demo_market(&q));
            } else {
                tab.market = None;
            }
        }

        let Some(app_h) = self.app_handle.clone() else {
            // Synchronous fallback for headless unit tests
            let ans = watchman_browser::demo_results(&q, &cat);
            if let Some(tab) = self.browser.find_mut(tab_id) {
                tab.answer = Some(ans);
                tab.search_busy = false;
            }
            return;
        };

        let tid = tab_id.to_string();
        std::thread::spawn(move || {
            let answer = run_incord_search(&q, &cat);
            app_h.update(move |s, _| {
                if let Some(tab) = s.browser.find_mut(&tid) {
                    tab.answer = Some(answer);
                    tab.search_busy = false;
                }
            });
        });
    }

    pub fn browser_go_home(&mut self, tab_id: &str) {
        if let Some(tab) = self.browser.find_mut(tab_id) {
            tab.mode = BrowserTabMode::Home;
            tab.title = "Incord X".into();
            tab.address = TextEdit::new("");
            tab.social_slider = None;
            tab.error = None;
        }
    }

    pub fn browser_back(&mut self, tab_id: &str) {
        let Some(tab) = self.browser.find_mut(tab_id) else {
            return;
        };
        match tab.mode {
            BrowserTabMode::WebPage => {
                if let Some(ref cdp) = tab.cdp {
                    let live = cdp.snapshot();
                    if live.can_go_back {
                        cdp.back();
                        return;
                    }
                }
                if tab.answer.is_some() {
                    tab.mode = BrowserTabMode::Results;
                } else {
                    tab.mode = BrowserTabMode::Home;
                }
            }
            BrowserTabMode::Results => {
                tab.mode = BrowserTabMode::Home;
                tab.social_slider = None;
            }
            BrowserTabMode::Home => {}
        }
    }

    pub fn browser_forward(&mut self, tab_id: &str) {
        if let Some(tab) = self.browser.find(tab_id)
            && let Some(ref cdp) = tab.cdp {
                cdp.forward();
            }
    }

    pub fn browser_reload(&mut self, tab_id: &str) {
        let mode = self.browser.find(tab_id).map(|t| t.mode);
        match mode {
            Some(BrowserTabMode::WebPage) => {
                if let Some(tab) = self.browser.find(tab_id) {
                    if let Some(ref cdp) = tab.cdp {
                        cdp.reload();
                    } else if !tab.last_attempted_url.is_empty() {
                        let url = tab.last_attempted_url.clone();
                        self.browser_open_url(tab_id, url);
                    }
                }
            }
            Some(BrowserTabMode::Results) => {
                if let Some((q, cat)) = self
                    .browser
                    .find(tab_id)
                    .map(|t| (t.search_input.text.clone(), t.category.clone()))
                {
                    self.browser_run_search(tab_id, q, cat);
                }
            }
            _ => {}
        }
    }

    pub fn browser_set_device(&mut self, tab_id: &str, device: DeviceView) {
        self.browser.last_device = device;
        if let Some(tab) = self.browser.find_mut(tab_id) {
            tab.device = device;
            tab.device_menu_open = false;
            if let Some(ref cdp) = tab.cdp {
                cdp.set_viewport(tab.viewport_size[0], tab.viewport_size[1], device);
            }
        }
    }

    pub fn browser_resize_viewport(&mut self, tab_id: &str, w: f32, h: f32) {
        let uw = (w.round() as u32).clamp(320, 2560);
        let uh = (h.round() as u32).clamp(240, 1600);
        if let Some(tab) = self.browser.find_mut(tab_id)
            && (tab.viewport_size[0].abs_diff(uw) >= 4 || tab.viewport_size[1].abs_diff(uh) >= 4) {
                tab.viewport_size = [uw, uh];
                if let Some(ref cdp) = tab.cdp {
                    cdp.set_viewport(uw, uh, tab.device);
                }
            }
    }

    pub fn browser_toggle_picker(&mut self, tab_id: &str) {
        if let Some(tab) = self.browser.find(tab_id) {
            if let Some(ref cdp) = tab.cdp {
                cdp.toggle_picker();
            } else {
                self.push_notice(
                    NoticeKind::Info,
                    "Open a webpage first",
                    Some("Element picker inspects live web pages opened in Watchman Browser.".into()),
                    Some("browser"),
                );
            }
        }
    }

    /// Captures a PNG screenshot (current view, full page, or iOS+Android+Desktop responsive pack)
    /// completely off the main thread and attaches real visual PNG thumbnails straight into the
    /// **Session Window composer** (`BrowserTabView.tsx` + `Alt+Shift+S` 1:1).
    pub fn browser_capture_screenshot(&mut self, tab_id: &str) {
        self.browser_capture_screenshot_mode(tab_id, false, None);
    }

    pub fn browser_capture_full_page(&mut self, tab_id: &str) {
        self.browser_capture_screenshot_mode(tab_id, true, None);
    }

    pub fn browser_capture_device_pack(&mut self, tab_id: &str, devices: Vec<DeviceView>) {
        self.browser_capture_screenshot_mode(tab_id, false, Some(devices));
    }

    fn browser_capture_screenshot_mode(
        &mut self,
        tab_id: &str,
        full_page: bool,
        pack: Option<Vec<DeviceView>>,
    ) {
        let (has_cdp, dev_label) = self
            .browser
            .find(tab_id)
            .map(|t| (t.cdp.is_some(), t.device.label()))
            .unwrap_or((false, "Browser".into()));
        if !has_cdp {
            self.push_notice(
                NoticeKind::Warning,
                "No live page to capture",
                Some("Navigate to a webpage first, then click Camera or press Alt+Shift+S.".into()),
                Some("browser"),
            );
            return;
        }
        if let Some(tab) = self.browser.find_mut(tab_id) {
            if tab.capturing_shot {
                return;
            }
            tab.capturing_shot = true;
            tab.capture_menu_open = false;
        }

        // Synchronous path for headless tests without an AppHandle
        let Some(app_h) = self.app_handle.clone() else {
            if let Some(tab) = self.browser.find_mut(tab_id) {
                tab.capturing_shot = false;
            }
            return;
        };

        // Start non-blocking CDP capture immediately (0ms main-thread stall!) and wait off-thread.
        let tid = tab_id.to_string();
        let target_is_chat = self.page == Page::Chat
            || matches!(&self.uma.side_pane, ChatSidePane::Browser(bid) if bid == tab_id);
        let shot_label = if full_page {
            format!("Full page · {dev_label}")
        } else {
            dev_label
        };

        if let Some(devices) = pack {
            let rx = match self
                .browser
                .find(tab_id)
                .and_then(|t| t.cdp.as_ref())
                .map(|c| c.start_capture_device_pack(devices))
            {
                Some(Ok(rx)) => rx,
                Some(Err(err)) => {
                    if let Some(tab) = self.browser.find_mut(tab_id) {
                        tab.capturing_shot = false;
                    }
                    self.push_notice(NoticeKind::Error, "Capture failed", Some(err), Some("browser"));
                    return;
                }
                None => return,
            };
            std::thread::spawn(move || {
                let res = rx
                    .recv_timeout(std::time::Duration::from_secs(24))
                    .map_err(|_| "Timed out capturing device screenshots".to_string())
                    .and_then(|r| r);
                app_h.update(move |s, _| {
                    if let Some(tab) = s.browser.find_mut(&tid) {
                        tab.capturing_shot = false;
                    }
                    match res {
                        Ok(items) => {
                            let count = items.len();
                            for (label, path) in items {
                                if target_is_chat {
                                    s.attach_uma_image(label, path.display().to_string());
                                } else {
                                    s.attach_session_image(label, path.display().to_string());
                                }
                            }
                            s.push_notice(
                                NoticeKind::Success,
                                if target_is_chat {
                                    format!("{count} device screenshots attached to Chat")
                                } else {
                                    format!("{count} device screenshots attached to Session")
                                },
                                Some(if target_is_chat {
                                    "Attached as live image thumbnails in your Chat input box.".into()
                                } else {
                                    "Attached as live image thumbnails in your Session composer.".into()
                                }),
                                Some("browser"),
                            );
                        }
                        Err(err) => {
                            s.push_notice(
                                NoticeKind::Error,
                                "Could not attach device screenshots",
                                Some(err),
                                Some("browser"),
                            );
                        }
                    }
                });
            });
        } else {
            let rx = match self
                .browser
                .find(tab_id)
                .and_then(|t| t.cdp.as_ref())
                .map(|c| c.start_capture_screenshot(full_page))
            {
                Some(Ok(rx)) => rx,
                Some(Err(err)) => {
                    if let Some(tab) = self.browser.find_mut(tab_id) {
                        tab.capturing_shot = false;
                    }
                    self.push_notice(NoticeKind::Error, "Capture failed", Some(err), Some("browser"));
                    return;
                }
                None => return,
            };
            std::thread::spawn(move || {
                let res = rx
                    .recv_timeout(std::time::Duration::from_secs(12))
                    .map_err(|_| "Timed out capturing screenshot".to_string())
                    .and_then(|r| r);
                app_h.update(move |s, _| {
                    if let Some(tab) = s.browser.find_mut(&tid) {
                        tab.capturing_shot = false;
                    }
                    match res {
                        Ok(path) => {
                            if target_is_chat {
                                s.attach_uma_image(shot_label, path.display().to_string());
                                s.push_notice(
                                    NoticeKind::Success,
                                    "Screenshot attached to Chat",
                                    Some("Ready in your Chat input box.".into()),
                                    Some("browser"),
                                );
                            } else {
                                s.attach_session_image(shot_label, path.display().to_string());
                                s.push_notice(
                                    NoticeKind::Success,
                                    "Screenshot attached to Session",
                                    Some("Open your Session tab to view or send the attached image.".into()),
                                    Some("browser"),
                                );
                            }
                        }
                        Err(err) => {
                            s.push_notice(
                                NoticeKind::Error,
                                "Could not attach Browser screenshot",
                                Some(err),
                                Some("browser"),
                            );
                        }
                    }
                });
            });
        }
    }

    /// Sends picked element or Incord X AI Sparkle words directly to the Chat or Session composer.
    pub fn browser_ask_ai(&mut self, words: String) {
        let trimmed = words.trim();
        if trimmed.is_empty() {
            return;
        }
        if self.page == Page::Chat {
            let cur = self.chat_input.text.clone();
            let next = if cur.trim().is_empty() {
                format!("{trimmed}\n\n")
            } else {
                format!("{cur}\n\n{trimmed}\n\n")
            };
            self.chat_input = TextEdit::new(next);
            self.navigate(Page::Chat);
        } else {
            self.append_browser_quote_to_session(trimmed);
            self.navigate(Page::Workspace);
        }
    }

    /// Jumps straight to the active Session tab in Workspace (keeping any attached images & context).
    pub fn browser_jump_to_session(&mut self) {
        if let Some(sess_tab_id) = self
            .ws_tabs
            .tabs
            .iter()
            .find(|t| t.session_id.is_some())
            .map(|t| t.id.clone())
        {
            self.select_workspace_tab(&sess_tab_id);
        } else {
            self.new_workspace_session_tab();
        }
    }

    /// Automatically delivers a picked DOM element (+ its cropped PNG image!) directly into the
    /// active Chat input box (when on Chat) or Session Window composer (`browser.rs` `deliver` 1:1).
    fn deliver_picked_element_to_session(&mut self, el: &PickedElement) {
        let md = el.format_design_capture();
        if self.page == Page::Chat {
            if let Some(ref img_path) = el.image {
                self.attach_uma_image(
                    format!("Picked <{}>", el.element.tag),
                    img_path.display().to_string(),
                );
            }
            let cur = self.chat_input.text.clone();
            let next = if cur.trim().is_empty() {
                format!("{md}\n\n")
            } else {
                format!("{cur}\n\n{md}\n\n")
            };
            self.chat_input = TextEdit::new(next);
            self.push_notice(
                NoticeKind::Success,
                format!("Picked <{}> attached to Chat", el.element.tag),
                Some(if el.image.is_some() {
                    format!("Attached cropped image + design context ({})", el.element.selector)
                } else {
                    el.element.selector.clone()
                }),
                Some("browser"),
            );
            return;
        }
        if let Some(ref img_path) = el.image {
            self.attach_session_image(
                format!("Picked <{}>", el.element.tag),
                img_path.display().to_string(),
            );
        }
        self.append_browser_quote_to_session(&md);
        self.push_notice(
            NoticeKind::Success,
            format!("Picked <{}> sent to Session", el.element.tag),
            Some(if el.image.is_some() {
                format!("Attached cropped image + design context ({})", el.element.selector)
            } else {
                el.element.selector.clone()
            }),
            Some("browser"),
        );
    }

    pub fn browser_send_picked_to_chat(&mut self, tab_id: &str, to_session: bool) {
        let picked = self
            .browser
            .find_mut(tab_id)
            .and_then(|t| t.picked_element.take());
        if let Some(el) = picked {
            if to_session {
                self.browser_jump_to_session();
            } else {
                let md = el.format_design_capture();
                let cur = self.chat_input.text.clone();
                let next = if cur.trim().is_empty() {
                    md
                } else {
                    format!("{cur}\n\n{md}")
                };
                self.chat_input = TextEdit::new(next);
                self.navigate(Page::Chat);
            }
        }
    }

    fn append_browser_quote_to_session(&mut self, quote: &str) {
        let cur = self.session_input.text.clone();
        let next = if cur.trim().is_empty() {
            format!("{quote}\n\n")
        } else if cur.ends_with("\n\n") {
            format!("{cur}{quote}\n\n")
        } else {
            format!("{cur}\n\n{quote}\n\n")
        };
        self.session_input = TextEdit::new(next);
    }

    pub fn browser_refresh_console(&mut self, tab_id: &str) {
        let log = self
            .browser
            .find(tab_id)
            .and_then(|t| t.cdp.as_ref())
            .and_then(|c| c.console_log().ok());
        if let Some(tab) = self.browser.find_mut(tab_id) {
            tab.console_log = log;
            tab.console_open = !tab.console_open;
        }
    }

    pub fn browser_open_in_system(&mut self, tab_id: &str) {
        let url = self
            .browser
            .find(tab_id)
            .map(|t| {
                let live = t.live_state();
                if !live.url.is_empty() && live.url != "about:blank" {
                    live.url
                } else if !t.last_attempted_url.is_empty() {
                    t.last_attempted_url.clone()
                } else {
                    t.address.text.clone()
                }
            })
            .unwrap_or_default();
        if let Some(norm) = watchman_browser::normalize_address(&url) {
            let _ = watchman_engine::open_external_url(&norm);
        }
    }

    /// Toggles voice dictation inside the Incord X Search Box (`GlassSearchBar` mic icon).
    pub fn browser_toggle_mic(&mut self, tab_id: &str) {
        let listening = self
            .browser
            .find(tab_id)
            .map(|t| t.mic_listening)
            .unwrap_or(false);
        if let Some(tab) = self.browser.find_mut(tab_id) {
            tab.mic_listening = !listening;
        }
        if !listening {
            self.push_notice(
                NoticeKind::Info,
                "Voice search ready",
                Some("Speak into your microphone (uses Settings › Voice STT engine).".into()),
                Some("browser"),
            );
        }
    }

    /// Forward Rune mouse events mapped from rendered viewport coordinates into CDP page coordinates.
    #[allow(clippy::too_many_arguments)]
    pub fn browser_forward_mouse(
        &mut self,
        tab_id: &str,
        kind: MouseKind,
        local_x: f32,
        local_y: f32,
        box_w: f32,
        box_h: f32,
        button: MouseButton,
        click_count: i32,
    ) {
        let Some(tab) = self.browser.find(tab_id) else {
            return;
        };
        let Some(ref cdp) = tab.cdp else {
            return;
        };
        let (page_w, page_h) = tab
            .device
            .emulation()
            .map(|(w, h, _, _, _)| (w as f64, h as f64))
            .unwrap_or((tab.viewport_size[0] as f64, tab.viewport_size[1] as f64));
        let (cx, cy) = map_contain_coords(
            local_x as f64,
            local_y as f64,
            box_w.max(1.0) as f64,
            box_h.max(1.0) as f64,
            page_w,
            page_h,
        );
        cdp.dispatch_mouse(kind, cx, cy, button, click_count);
    }

    pub fn browser_forward_wheel(
        &mut self,
        tab_id: &str,
        local_x: f32,
        local_y: f32,
        dx: f32,
        dy: f32,
    ) {
        let Some(tab) = self.browser.find(tab_id) else {
            return;
        };
        if let Some(ref cdp) = tab.cdp {
            cdp.dispatch_wheel(local_x as f64, local_y as f64, (-dx * 2.0) as f64, (-dy * 2.0) as f64);
        }
    }

    pub fn browser_forward_key(&mut self, tab_id: &str, ev: &KeyEvent) -> bool {
        let Some(tab) = self.browser.find(tab_id) else {
            return false;
        };
        let Some(ref cdp) = tab.cdp else {
            return false;
        };
        let mut mods = 0i32;
        if ev.mods.alt {
            mods |= 1;
        }
        if ev.mods.ctrl {
            mods |= 2;
        }
        if ev.mods.cmd {
            mods |= 4;
        }
        if ev.mods.shift {
            mods |= 8;
        }
        let (key_str, text) = match &ev.key {
            Key::Text(s) => (s.clone(), Some(s.clone())),
            Key::Enter => ("Enter".into(), Some("\r".into())),
            Key::Backspace => ("Backspace".into(), None),
            Key::Tab => ("Tab".into(), Some("\t".into())),
            Key::Escape => ("Escape".into(), None),
            Key::Left => ("ArrowLeft".into(), None),
            Key::Right => ("ArrowRight".into(), None),
            Key::Up => ("ArrowUp".into(), None),
            Key::Down => ("ArrowDown".into(), None),
            Key::Home => ("Home".into(), None),
            Key::End => ("End".into(), None),
            Key::PageUp => ("PageUp".into(), None),
            Key::PageDown => ("PageDown".into(), None),
            Key::Delete => ("Delete".into(), None),
            _ => return false,
        };
        cdp.dispatch_key(key_str, text, mods);
        true
    }

    /// Periodic UI tick called from `watchman_ui::poll`:
    /// - Advances Incord X category hover-typing animation (~35ms cadence)
    /// - Syncs live CDP URL/title updates & drains any picked DOM element into `tab.picked_element`
    /// - Flushes pending clipboard copy (AI JSON)
    pub fn poll_browser(&mut self, now_secs: f64, _tx: &mut rune::Tx) -> bool {
        let mut dirty = false;
        if let Some(clip) = self.browser.pending_clipboard.take() {
            let _ = watchman_engine::copy_to_clipboard(&clip);
        }
        let now_ms = (now_secs * 1000.0) as u64;
        let mut newly_picked: Vec<PickedElement> = Vec::new();
        for tab in &mut self.browser.tabs {
            if tab.mode == BrowserTabMode::Home && tab.hovered_category.is_some() {
                if tab.hover_started_ms == 0 {
                    tab.hover_started_ms = now_ms;
                }
                if now_ms.saturating_sub(tab.anim_now_ms) >= 35 {
                    tab.anim_now_ms = now_ms;
                    dirty = true;
                }
            }
            if let Some(ref cdp) = tab.cdp {
                if let Some(picked) = cdp.take_picked() {
                    tab.picked_element = Some(picked.clone());
                    newly_picked.push(picked);
                    dirty = true;
                }
                let live = cdp.snapshot();
                if live.frame_seq != tab.last_frame_seq {
                    tab.last_frame_seq = live.frame_seq;
                    dirty = true;
                }
                // Only sync URL into the address box when the page actually navigated to a NEW URL,
                // never overwriting text while the user is typing in the address bar!
                if !live.url.is_empty()
                    && live.url != "about:blank"
                    && live.url != tab.last_synced_url
                {
                    tab.last_synced_url = live.url.clone();
                    tab.address = TextEdit::new(&live.url);
                    dirty = true;
                }
                if !live.title.is_empty() && tab.title != live.title {
                    tab.title = live.title;
                    dirty = true;
                }
                if live.has_favicon != tab.last_has_favicon
                    || live.favicon_key != tab.last_favicon_key
                {
                    tab.last_has_favicon = live.has_favicon;
                    tab.last_favicon_key = live.favicon_key;
                    dirty = true;
                }
            }
        }
        // Exact old Watchman flow: deliver picked element + cropped image straight into Session!
        for picked in newly_picked {
            self.deliver_picked_element_to_session(&picked);
        }
        dirty
    }

    /// Active browser tab id (from the active Workspace Top-Bar Browser tab).
    pub fn active_visible_browser_tab_id(&self) -> Option<String> {
        if self.page == Page::Workspace
            && let Some(wtab) = self.active_workspace_tab()
                && let Some(ref bid) = wtab.browser_tab_id {
                    return Some(bid.clone());
                }
        None
    }

    pub fn active_browser_address_mut(&mut self, tab_id: &str) -> &mut TextEdit {
        if let Some(pos) = self.browser.tabs.iter().position(|t| t.id == tab_id) {
            return &mut self.browser.tabs[pos].address;
        }
        &mut self.search_query
    }

    pub fn active_browser_search_mut(&mut self, tab_id: &str) -> &mut TextEdit {
        if let Some(pos) = self.browser.tabs.iter().position(|t| t.id == tab_id) {
            return &mut self.browser.tabs[pos].search_input;
        }
        &mut self.search_query
    }

    pub fn current_browser_address_edit(&mut self) -> &mut TextEdit {
        let id = self
            .active_visible_browser_tab_id()
            .unwrap_or_else(|| self.browser.active_tab_id.clone());
        self.active_browser_address_mut(&id)
    }

    pub fn current_browser_search_edit(&mut self) -> &mut TextEdit {
        let id = self
            .active_visible_browser_tab_id()
            .unwrap_or_else(|| self.browser.active_tab_id.clone());
        self.active_browser_search_mut(&id)
    }
}

/// Maps local pointer `(x, y)` inside a `SurfaceFit::Contain` box `(box_w, box_h)` to exact
/// page coordinates `(0..page_w, 0..page_h)`.
fn map_contain_coords(
    lx: f64,
    ly: f64,
    box_w: f64,
    box_h: f64,
    page_w: f64,
    page_h: f64,
) -> (f64, f64) {
    let scale = (box_w / page_w).min(box_h / page_h).max(0.01);
    let draw_w = page_w * scale;
    let draw_h = page_h * scale;
    let off_x = (box_w - draw_w) * 0.5;
    let off_y = (box_h - draw_h) * 0.5;
    let px = ((lx - off_x) / scale).clamp(0.0, page_w);
    let py = ((ly - off_y) / scale).clamp(0.0, page_h);
    (px, py)
}
