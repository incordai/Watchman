//! Reactive state and live HTTP/disk actions for Watchman Memory (1:1 `MemoryView.tsx`)
//! and Workspace Notes 2-pane Markdown workspace (`notes.json` via `watchman_engine`).

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{
    AuditFindingFull, EXPLAINER_PAGE_TEMPLATE, ExplainerStyle, GraphConversationMessage,
    GraphLayoutMode, MEMORY_GRAPH_MAX_NODES, MemoryDashboardSnapshot, MemoryStatsFull, NoteRecord,
    NoteRevision, RawMemoryGraph, ReachDirection, RecencyWindow, RecordedProjectItem,
    // Import WatchmanGainSummary and live adaptive token-gain fetcher for Memory > Tool records.
    RecordedRunItem, RecorderReportFull, RegistryProjectItem, SolvedCallItem, TopicMergeFull,
    TopicRowFull, TopicViewFull, WatchmanGainSummary, apply_surgical_section_edit,
    build_standalone_explainer_html, build_surgical_escalation_prompt, compute_memory_stats,
    extract_diagram_blocks, fetch_audit_findings_live, fetch_graph_conversation_messages_live,
    fetch_raw_memory_graph_live, fetch_recent_runs_live, fetch_recorded_projects_live,
    fetch_recorder_report_live, fetch_registry_projects_live, fetch_solved_calls_live,
    fetch_topic_merges_full_live, fetch_topic_view_live, fetch_topics_full_live,
    fetch_watchman_gain_live, haru_surgical_edit_live, import_document_bytes,
    import_document_path, load_note_revisions, move_graph_conversation_live,
    parse_explainer_from_note, pick_document_file_dialog, record_note_revision,
    rename_topic_full_live, render_diagram_svg, slice_document_sections, space_graph,
    undo_topic_merge_full_live,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

/// Exact 5 pages in `D:\Projects\watchman\src\features\memory\ui\memoryPages.ts`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum MemoryTab {
    #[default]
    Overview,
    Insights,
    Graph,
    Topics,
    ToolRecords,
}

impl MemoryTab {
    pub const ALL: [MemoryTab; 5] = [
        MemoryTab::Overview,
        MemoryTab::Insights,
        MemoryTab::Graph,
        MemoryTab::Topics,
        MemoryTab::ToolRecords,
    ];

    pub fn label(self) -> &'static str {
        match self {
            MemoryTab::Overview => "Overview",
            MemoryTab::Insights => "Insights",
            MemoryTab::Graph => "Graph",
            MemoryTab::Topics => "Topics",
            MemoryTab::ToolRecords => "Tool records",
        }
    }

    pub fn key_slug(self) -> &'static str {
        match self {
            MemoryTab::Overview => "overview",
            MemoryTab::Insights => "insights",
            MemoryTab::Graph => "graph",
            MemoryTab::Topics => "topics",
            MemoryTab::ToolRecords => "records",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TopicsKindFilter {
    #[default]
    Subjects,
    Sessions,
    All,
}

impl TopicsKindFilter {
    pub fn api_kind(self) -> &'static str {
        match self {
            TopicsKindFilter::Subjects => "subject",
            TopicsKindFilter::Sessions => "session",
            TopicsKindFilter::All => "all",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            TopicsKindFilter::Subjects => "Subjects",
            TopicsKindFilter::Sessions => "Sessions",
            TopicsKindFilter::All => "All",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ToolRecordsSubTab {
    #[default]
    Recent,
    Solved,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum NotePlaceTab {
    #[default]
    Personal,
    Projects,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum NoteViewTab {
    Page,
    Preview,
    #[default]
    Source,
}

impl NoteViewTab {
    pub const ALL: [NoteViewTab; 3] = [NoteViewTab::Page, NoteViewTab::Preview, NoteViewTab::Source];

    pub fn label(self) -> &'static str {
        match self {
            NoteViewTab::Page => "Interactive Page",
            NoteViewTab::Preview => "Preview",
            NoteViewTab::Source => "Source",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum NotesFilter {
    #[default]
    Active,
    Pinned,
    Archived,
    All,
}

impl NotesFilter {
    pub const ALL: [NotesFilter; 4] = [
        NotesFilter::Active,
        NotesFilter::Pinned,
        NotesFilter::Archived,
        NotesFilter::All,
    ];

    pub fn label(self) -> &'static str {
        match self {
            NotesFilter::Active => "Active",
            NotesFilter::Pinned => "Pinned",
            NotesFilter::Archived => "Archived",
            NotesFilter::All => "All",
        }
    }
}

/// Holds UI state for Memory overview, knowledge graph, topics, tool records, adaptive token gain,
/// and Documents Studio notes.
/// Topic: watchman adaptive
pub struct MemoryNotesState {
    // Active Memory subpage (1:1 memoryPages.ts)
    pub memory_tab: MemoryTab,
    pub dashboard: MemoryDashboardSnapshot,
    pub dashboard_loading: bool,

    // Raw Memory Graph + Overview stats (`POST /v1/memory/graph/export`)
    pub raw_graph: RawMemoryGraph,
    pub stats: MemoryStatsFull,
    pub graph_loading: bool,
    pub graph_error: Option<String>,

    // Graph Explorer (`GraphPage.tsx` + `Graph3DScene.tsx`)
    pub graph_space: String,
    pub graph_space_filter: TextEdit,
    pub graph_layout: GraphLayoutMode,
    pub graph_lens_kinds: Vec<String>,
    pub graph_recency: RecencyWindow,
    pub graph_zoom: f32,
    pub graph_pan_x: f32,
    pub graph_pan_y: f32,
    pub graph_dragging_2d: bool,
    pub graph_drag_last_x: f32,
    pub graph_drag_last_y: f32,
    pub graph_drag_moved: bool,
    // 3D Layer-Trunk Atlas interactive camera
    pub atlas_theta: f32,
    pub atlas_phi: f32,
    pub atlas_zoom: f32,
    pub atlas_dragging: bool,
    pub atlas_auto_orbit: bool,
    // Node inspector, reach, route tracer, fuzzy find, diagnosis drawer
    pub selected_graph_node: Option<String>,
    pub hovered_graph_node: Option<String>,
    pub reach_direction: ReachDirection,
    pub route_source_id: Option<String>,
    pub route_target_id: Option<String>,
    pub route_picking: bool,
    pub find_open: bool,
    pub find_query: TextEdit,
    pub diagnosis_open: bool,
    pub graph_conv_messages: Vec<GraphConversationMessage>,
    pub graph_conv_loading: bool,
    pub graph_move_menu_open: bool,
    pub graph_move_busy: bool,
    pub graph_move_status: Option<String>,
    pub graph_audit_findings: Vec<AuditFindingFull>,

    // Topics (`TopicsPage.tsx`)
    pub topics_projects: Vec<RegistryProjectItem>,
    pub topics_project: String,
    pub topics_project_filter: TextEdit,
    pub topics_kind: TopicsKindFilter,
    pub topics_find: TextEdit,
    pub topics_show_dormant: bool,
    pub topics_rows: Vec<TopicRowFull>,
    pub topics_merges: Vec<TopicMergeFull>,
    pub topics_loading: bool,
    pub topics_error: Option<String>,
    pub topics_expanded_id: Option<String>,
    pub topics_expanded_view: Option<TopicViewFull>,
    pub topics_expanded_loading: bool,
    pub topics_renaming_id: Option<String>,
    pub topics_rename_input: TextEdit,
    pub topics_merges_open: bool,
    pub topics_undo_busy: Option<String>,

    // Tool Records (`ToolRecordsPage.tsx`)
    pub records_projects: Vec<RecordedProjectItem>,
    pub records_task: String,
    pub records_project_filter: TextEdit,
    pub records_report: Option<RecorderReportFull>,
    pub records_recent: Vec<RecordedRunItem>,
    pub records_solved: Vec<SolvedCallItem>,
    pub records_tab: ToolRecordsSubTab,
    pub records_loading: bool,
    pub records_error: Option<String>,
    /// Live adaptive tool-output optimization & token savings summary from `GET /v1/memory/watchman/gain`.
    /// Topic: watchman adaptive
    pub records_gain: Option<WatchmanGainSummary>,

    // Insights (`WatchmanInsightsPage.tsx`)
    pub insights_monitoring_on: bool,
    pub insights_share_on: bool,
    pub insights_retention_days: u32,
    pub insights_status_msg: Option<String>,
    pub insights_manifest_preview: Option<String>,

    // Notes 2-pane Documents Studio workspace (1:1 NotesView.tsx + NoteEditorHeader.tsx)
    pub notes_filter: NotesFilter,
    pub notes_search: TextEdit,
    pub notes_list_width: f32,
    pub notes_grouped: bool,
    pub selected_note_id: Option<String>,
    pub note_title: TextEdit,
    pub note_project: TextEdit,
    pub note_tags: TextEdit,
    pub note_tags_list: Vec<String>,
    pub note_tag_input: TextEdit,
    pub note_body: TextEdit,
    pub note_updated_at_ms: i64,
    pub note_place_open: bool,
    pub note_place_tab: NotePlaceTab,
    pub note_place_filter: TextEdit,
    pub note_pinned: bool,
    pub note_archived: bool,
    pub note_preview_md: bool,
    pub note_view_tab: NoteViewTab,
    pub explainer_style: ExplainerStyle,
    pub note_revisions: Vec<NoteRevision>,
    pub revisions_open: bool,
    pub note_dictating: bool,
    // Haru surgical 1-section editor
    pub surgical_open: bool,
    pub surgical_section_id: Option<String>,
    pub surgical_instruction: TextEdit,
    pub surgical_patch_input: TextEdit,
    pub surgical_busy: bool,
    pub surgical_report: Option<String>,
    pub surgical_before_body: Option<String>,
    // 10-Mode Interactive Diagram controls
    pub diagram_selected_node: Option<String>,
    pub diagram_reach_dir: &'static str,
    pub diagram_route_mode: bool,
    pub diagram_route_src: Option<String>,
    pub diagram_route_dst: Option<String>,
    pub diagram_delta_only: bool,
    pub diagram_query: TextEdit,
}

impl Default for MemoryNotesState {
    /// Initializes default empty state for all Memory and Documents Studio subpages.
    /// Topic: watchman adaptive
    fn default() -> Self {
        Self {
            memory_tab: MemoryTab::Overview,
            dashboard: MemoryDashboardSnapshot::default(),
            dashboard_loading: false,
            raw_graph: RawMemoryGraph::default(),
            stats: MemoryStatsFull::default(),
            graph_loading: false,
            graph_error: None,
            graph_space: String::new(),
            graph_space_filter: TextEdit::new(""),
            graph_layout: GraphLayoutMode::Star,
            graph_lens_kinds: Vec::new(),
            graph_recency: RecencyWindow::All,
            graph_zoom: 1.0,
            graph_pan_x: 0.0,
            graph_pan_y: 0.0,
            graph_dragging_2d: false,
            graph_drag_last_x: 0.0,
            graph_drag_last_y: 0.0,
            graph_drag_moved: false,
            atlas_theta: 0.48,
            atlas_phi: 0.34,
            atlas_zoom: 1.0,
            atlas_dragging: false,
            atlas_auto_orbit: true,
            selected_graph_node: None,
            hovered_graph_node: None,
            reach_direction: ReachDirection::Both,
            route_source_id: None,
            route_target_id: None,
            route_picking: false,
            find_open: false,
            find_query: TextEdit::new(""),
            diagnosis_open: false,
            graph_conv_messages: Vec::new(),
            graph_conv_loading: false,
            graph_move_menu_open: false,
            graph_move_busy: false,
            graph_move_status: None,
            graph_audit_findings: Vec::new(),
            topics_projects: Vec::new(),
            topics_project: String::new(),
            topics_project_filter: TextEdit::new(""),
            topics_kind: TopicsKindFilter::Subjects,
            topics_find: TextEdit::new(""),
            topics_show_dormant: false,
            topics_rows: Vec::new(),
            topics_merges: Vec::new(),
            topics_loading: false,
            topics_error: None,
            topics_expanded_id: None,
            topics_expanded_view: None,
            topics_expanded_loading: false,
            topics_renaming_id: None,
            topics_rename_input: TextEdit::new(""),
            topics_merges_open: false,
            topics_undo_busy: None,
            records_projects: Vec::new(),
            records_task: String::new(),
            records_project_filter: TextEdit::new(""),
            records_report: None,
            records_recent: Vec::new(),
            records_solved: Vec::new(),
            records_tab: ToolRecordsSubTab::Recent,
            records_loading: false,
            records_error: None,
            // Initial empty adaptive token-gain summary populated on Tool Records load.
            records_gain: None,
            insights_monitoring_on: true,
            insights_share_on: false,
            insights_retention_days: 30,
            insights_status_msg: None,
            insights_manifest_preview: None,
            notes_filter: NotesFilter::Active,
            notes_search: TextEdit::new(""),
            notes_list_width: 280.0,
            notes_grouped: false,
            selected_note_id: None,
            note_title: TextEdit::new(""),
            note_project: TextEdit::new(""),
            note_tags: TextEdit::new(""),
            note_tags_list: Vec::new(),
            note_tag_input: TextEdit::new(""),
            note_body: TextEdit::new(""),
            note_updated_at_ms: 0,
            note_place_open: false,
            note_place_tab: NotePlaceTab::Personal,
            note_place_filter: TextEdit::new(""),
            note_pinned: false,
            note_archived: false,
            note_preview_md: false,
            note_view_tab: NoteViewTab::Source,
            explainer_style: ExplainerStyle::Editorial,
            note_revisions: Vec::new(),
            revisions_open: false,
            note_dictating: false,
            surgical_open: false,
            surgical_section_id: None,
            surgical_instruction: TextEdit::new(""),
            surgical_patch_input: TextEdit::new(""),
            surgical_busy: false,
            surgical_report: None,
            surgical_before_body: None,
            diagram_selected_node: None,
            diagram_reach_dir: "both",
            diagram_route_mode: false,
            diagram_route_src: None,
            diagram_route_dst: None,
            diagram_delta_only: false,
            diagram_query: TextEdit::new(""),
        }
    }
}

impl WatchmanState {
    fn mem_active_cwd(&self) -> String {
        self.current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default()
    }

    /// Immediately removes a deleted/archived project's Topics, Graph nodes/edges, and
    /// Tool Call records from in-memory UI state so nothing lingers on Memory pages.
    pub fn purge_project_memory_views_locally(&mut self, path: &str) {
        // 1. Graph nodes & edges
        self.mem
            .raw_graph
            .nodes
            .retain(|n| !watchman_engine::same_project_ref(&n.space, path));
        let live_ids: std::collections::HashSet<String> = self
            .mem
            .raw_graph
            .nodes
            .iter()
            .map(|n| n.id.clone())
            .collect();
        self.mem
            .raw_graph
            .edges
            .retain(|e| live_ids.contains(&e.from) && live_ids.contains(&e.to));
        self.mem.stats = compute_memory_stats(&self.mem.raw_graph);
        if watchman_engine::same_project_ref(&self.mem.graph_space, path) {
            let sv = space_graph(&self.mem.raw_graph, "");
            self.mem.graph_space = sv.active;
            self.mem.selected_graph_node = None;
            self.mem.hovered_graph_node = None;
            self.mem.graph_conv_messages.clear();
        }

        // 2. Topics project list & rows
        let topics_match = self.mem.topics_projects.iter().any(|p| {
            p.id == self.mem.topics_project
                && (watchman_engine::same_project_ref(&p.name, path)
                    || watchman_engine::same_project_ref(&p.id, path))
        }) || watchman_engine::same_project_ref(&self.mem.topics_project, path);
        self.mem.topics_projects.retain(|p| {
            !watchman_engine::same_project_ref(&p.name, path)
                && !watchman_engine::same_project_ref(&p.id, path)
        });
        if topics_match {
            self.mem.topics_project = self
                .mem
                .topics_projects
                .first()
                .map(|p| p.id.clone())
                .unwrap_or_default();
            self.mem.topics_rows.clear();
            self.mem.topics_merges.clear();
            self.mem.topics_expanded_id = None;
            self.mem.topics_expanded_view = None;
        }

        // 3. Tool Records (Watchman Recorder) projects, runs, solved calls
        let rec_match = self.mem.records_projects.iter().any(|p| {
            p.task == self.mem.records_task
                && (watchman_engine::same_project_ref(&p.task, path)
                    || watchman_engine::same_project_ref(&p.name, path)
                    || p.folders
                        .iter()
                        .any(|f| watchman_engine::same_project_ref(f, path)))
        }) || watchman_engine::same_project_ref(&self.mem.records_task, path);
        self.mem.records_projects.retain(|p| {
            !watchman_engine::same_project_ref(&p.task, path)
                && !watchman_engine::same_project_ref(&p.name, path)
                && !p
                    .folders
                    .iter()
                    .any(|f| watchman_engine::same_project_ref(f, path))
        });
        if rec_match {
            self.mem.records_task = self
                .mem
                .records_projects
                .first()
                .map(|p| p.task.clone())
                .unwrap_or_default();
            self.mem.records_report = None;
            self.mem.records_recent.clear();
            self.mem.records_solved.clear();
        }
    }

    pub fn select_memory_tab(&mut self, tab: MemoryTab) {
        self.mem.memory_tab = tab;
        match tab {
            MemoryTab::Overview | MemoryTab::Graph => {
                if self.mem.raw_graph.nodes.is_empty() && !self.mem.graph_loading {
                    self.refresh_memory_graph_live();
                }
            }
            MemoryTab::Insights => {
                if !self.mem.dashboard_loading {
                    self.refresh_memory_dashboard();
                }
            }
            MemoryTab::Topics => {
                if self.mem.topics_projects.is_empty() && !self.mem.topics_loading {
                    self.refresh_topics_projects_and_list();
                }
            }
            MemoryTab::ToolRecords => {
                if self.mem.records_projects.is_empty() && !self.mem.records_loading {
                    self.refresh_tool_records_projects_and_data();
                }
            }
        }
    }

    /// Refreshes the active Memory subpage (called on Page::Memory open and Refresh button).
    pub fn refresh_memory_dashboard(&mut self) {
        if !self.mem.dashboard_loading {
            let cwd = self.mem_active_cwd();
            self.mem.dashboard_loading = true;
            if let Some(handle) = self.app_handle.clone() {
                std::thread::spawn(move || {
                    let snap = watchman_engine::fetch_memory_dashboard(&cwd);
                    handle.update(move |s, _| {
                        s.mem.dashboard = snap;
                        s.mem.dashboard_loading = false;
                    });
                });
            } else {
                self.mem.dashboard_loading = false;
            }
        }
        match self.mem.memory_tab {
            MemoryTab::Overview | MemoryTab::Graph => self.refresh_memory_graph_live(),
            MemoryTab::Topics => self.refresh_topics_projects_and_list(),
            MemoryTab::ToolRecords => self.refresh_tool_records_projects_and_data(),
            MemoryTab::Insights => {}
        }
    }

    pub fn refresh_memory_graph_live(&mut self) {
        if self.mem.graph_loading {
            return;
        }
        self.mem.graph_loading = true;
        self.mem.graph_error = None;
        let cwd = self.mem_active_cwd();
        let Some(handle) = self.app_handle.clone() else {
            self.mem.graph_loading = false;
            return;
        };
        std::thread::spawn(move || {
            let res = fetch_raw_memory_graph_live(MEMORY_GRAPH_MAX_NODES);
            let findings = if cwd.is_empty() {
                Vec::new()
            } else {
                fetch_audit_findings_live(&cwd).unwrap_or_default()
            };
            handle.update(move |s, _| {
                s.mem.graph_loading = false;
                s.mem.graph_audit_findings = findings;
                match res {
                    Ok(mut raw) => {
                        raw.nodes.retain(|n| !s.is_project_archived_ref(&n.space));
                        let live_ids: std::collections::HashSet<&str> =
                            raw.nodes.iter().map(|n| n.id.as_str()).collect();
                        raw.edges.retain(|e| {
                            live_ids.contains(e.from.as_str()) && live_ids.contains(e.to.as_str())
                        });
                        s.mem.stats = compute_memory_stats(&raw);
                        let sv = space_graph(&raw, &s.mem.graph_space);
                        if s.mem.graph_space.is_empty() || !sv.spaces.iter().any(|sp| sp.name == s.mem.graph_space) {
                            s.mem.graph_space = sv.active;
                        }
                        s.mem.raw_graph = raw;
                        s.mem.graph_error = None;
                    }
                    Err(e) => {
                        s.mem.graph_error = Some(e);
                    }
                }
            });
        });
    }

    pub fn select_graph_space(&mut self, space: String) {
        self.mem.graph_space = space;
        self.mem.selected_graph_node = None;
        self.mem.hovered_graph_node = None;
        self.mem.route_source_id = None;
        self.mem.route_target_id = None;
        self.mem.route_picking = false;
        self.mem.graph_conv_messages.clear();
        self.mem.graph_move_menu_open = false;
        self.mem.graph_move_status = None;
        self.mem.graph_zoom = 1.0;
        self.mem.graph_pan_x = 0.0;
        self.mem.graph_pan_y = 0.0;
    }

    pub fn select_graph_node(&mut self, node_id: Option<String>) {
        if self.mem.route_picking
            && let Some(ref target) = node_id
        {
            if let Some(ref src) = self.mem.route_source_id {
                if src == target {
                    self.mem.route_picking = false;
                    return;
                }
                self.mem.route_target_id = Some(target.clone());
                self.mem.route_picking = false;
                self.mem.selected_graph_node = Some(target.clone());
                self.load_graph_conv_if_needed(target);
                return;
            }
            self.mem.route_source_id = Some(target.clone());
            self.mem.route_target_id = None;
            return;
        }
        self.mem.selected_graph_node = node_id.clone();
        self.mem.graph_move_menu_open = false;
        self.mem.graph_move_status = None;
        self.mem.graph_conv_messages.clear();
        if let Some(ref id) = node_id {
            self.load_graph_conv_if_needed(id);
        }
    }

    fn load_graph_conv_if_needed(&mut self, node_id: &str) {
        let is_conv = node_id.starts_with("conv-")
            || self
                .mem
                .raw_graph
                .nodes
                .iter()
                .any(|n| n.id == node_id && n.kind == "Conversation");
        if !is_conv {
            self.mem.graph_conv_loading = false;
            return;
        }
        self.mem.graph_conv_loading = true;
        let id = node_id.to_string();
        let Some(handle) = self.app_handle.clone() else {
            self.mem.graph_conv_loading = false;
            return;
        };
        std::thread::spawn(move || {
            let msgs = fetch_graph_conversation_messages_live(&id).unwrap_or_default();
            handle.update(move |s, _| {
                if s.mem.selected_graph_node.as_deref() == Some(id.as_str()) {
                    s.mem.graph_conv_messages = msgs;
                    s.mem.graph_conv_loading = false;
                }
            });
        });
    }

    pub fn move_graph_conversation_to(&mut self, node_id: String, target_project: String) {
        if self.mem.graph_move_busy {
            return;
        }
        self.mem.graph_move_busy = true;
        self.mem.graph_move_menu_open = false;
        self.mem.graph_move_status = None;
        let Some(handle) = self.app_handle.clone() else {
            self.mem.graph_move_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = move_graph_conversation_live(&node_id, &target_project);
            handle.update(move |s, _| {
                s.mem.graph_move_busy = false;
                match res {
                    Ok(()) => {
                        s.mem.graph_move_status =
                            Some(format!("Moved to {target_project}. Refreshing graph…"));
                        s.mem.selected_graph_node = None;
                        s.refresh_memory_graph_live();
                    }
                    Err(e) => {
                        s.mem.graph_move_status = Some(e);
                    }
                }
            });
        });
    }

    pub fn toggle_graph_lens_kind(&mut self, kind: &str) {
        if kind.is_empty() {
            self.mem.graph_lens_kinds.clear();
            return;
        }
        if let Some(pos) = self.mem.graph_lens_kinds.iter().position(|k| k == kind) {
            self.mem.graph_lens_kinds.remove(pos);
        } else {
            self.mem.graph_lens_kinds.push(kind.to_string());
        }
    }

    pub fn reset_graph_view(&mut self) {
        self.mem.graph_zoom = 1.0;
        self.mem.graph_pan_x = 0.0;
        self.mem.graph_pan_y = 0.0;
        self.mem.atlas_theta = 0.48;
        self.mem.atlas_phi = 0.34;
        self.mem.atlas_zoom = 1.0;
    }

    // ── Topics Page Live Actions (`TopicsPage.tsx`) ─────────────────────────

    pub fn refresh_topics_projects_and_list(&mut self) {
        if self.mem.topics_loading {
            return;
        }
        self.mem.topics_loading = true;
        self.mem.topics_error = None;
        let current_proj = self.mem.topics_project.clone();
        let kind = self.mem.topics_kind.api_kind().to_string();
        let find = self.mem.topics_find.text.trim().to_string();
        let dormant = self.mem.topics_show_dormant;
        let Some(handle) = self.app_handle.clone() else {
            self.mem.topics_loading = false;
            return;
        };
        std::thread::spawn(move || {
            let projects = fetch_registry_projects_live().unwrap_or_default();
            let active = if !current_proj.is_empty()
                && projects.iter().any(|p| p.id == current_proj)
            {
                current_proj
            } else {
                projects.first().map(|p| p.id.clone()).unwrap_or_default()
            };
            let (rows_res, merges) = if active.is_empty() {
                (Ok(Vec::new()), Vec::new())
            } else {
                let r = fetch_topics_full_live(&active, &kind, &find, dormant);
                let m = fetch_topic_merges_full_live(&active).unwrap_or_default();
                (r, m)
            };
            handle.update(move |s, _| {
                s.mem.topics_loading = false;
                let filtered: Vec<RegistryProjectItem> = projects
                    .into_iter()
                    .filter(|p| {
                        !s.is_project_archived_ref(&p.name) && !s.is_project_archived_ref(&p.id)
                    })
                    .collect();
                let next_active = if !active.is_empty() && filtered.iter().any(|p| p.id == active) {
                    active
                } else {
                    filtered.first().map(|p| p.id.clone()).unwrap_or_default()
                };
                let active_changed = next_active != s.mem.topics_project
                    && !next_active.is_empty()
                    && !filtered.iter().any(|p| p.id == s.mem.topics_project);
                s.mem.topics_projects = filtered;
                s.mem.topics_project = next_active;
                if active_changed {
                    s.mem.topics_rows.clear();
                    s.mem.topics_merges.clear();
                    s.refresh_topics_list_only();
                    return;
                }
                s.mem.topics_merges = merges;
                match rows_res {
                    Ok(rows) => {
                        s.mem.topics_rows = rows;
                        s.mem.topics_error = None;
                    }
                    Err(e) => {
                        s.mem.topics_error = Some(e);
                    }
                }
            });
        });
    }

    pub fn select_topics_project(&mut self, project_id: String) {
        self.mem.topics_project = project_id;
        self.mem.topics_expanded_id = None;
        self.mem.topics_expanded_view = None;
        self.mem.topics_renaming_id = None;
        self.refresh_topics_list_only();
    }

    pub fn refresh_topics_list_only(&mut self) {
        let project = self.mem.topics_project.clone();
        if project.is_empty() {
            return;
        }
        self.mem.topics_loading = true;
        self.mem.topics_error = None;
        let kind = self.mem.topics_kind.api_kind().to_string();
        let find = self.mem.topics_find.text.trim().to_string();
        let dormant = self.mem.topics_show_dormant;
        let Some(handle) = self.app_handle.clone() else {
            self.mem.topics_loading = false;
            return;
        };
        std::thread::spawn(move || {
            let rows_res = fetch_topics_full_live(&project, &kind, &find, dormant);
            let merges = fetch_topic_merges_full_live(&project).unwrap_or_default();
            handle.update(move |s, _| {
                if s.mem.topics_project != project {
                    return;
                }
                s.mem.topics_loading = false;
                s.mem.topics_merges = merges;
                match rows_res {
                    Ok(rows) => {
                        s.mem.topics_rows = rows;
                        s.mem.topics_error = None;
                    }
                    Err(e) => {
                        s.mem.topics_error = Some(e);
                    }
                }
            });
        });
    }

    pub fn toggle_expand_topic(&mut self, topic_id: String) {
        if self.mem.topics_expanded_id.as_deref() == Some(topic_id.as_str()) {
            self.mem.topics_expanded_id = None;
            self.mem.topics_expanded_view = None;
            self.mem.topics_expanded_loading = false;
            return;
        }
        let project = self.mem.topics_project.clone();
        self.mem.topics_expanded_id = Some(topic_id.clone());
        self.mem.topics_expanded_view = None;
        self.mem.topics_expanded_loading = true;
        let Some(handle) = self.app_handle.clone() else {
            self.mem.topics_expanded_loading = false;
            return;
        };
        std::thread::spawn(move || {
            let res = fetch_topic_view_live(&project, &topic_id);
            handle.update(move |s, _| {
                if s.mem.topics_expanded_id.as_deref() != Some(topic_id.as_str()) {
                    return;
                }
                s.mem.topics_expanded_loading = false;
                s.mem.topics_expanded_view = res.ok();
            });
        });
    }

    pub fn submit_topic_rename(&mut self) {
        let Some(id) = self.mem.topics_renaming_id.clone() else {
            return;
        };
        let project = self.mem.topics_project.clone();
        let label = self.mem.topics_rename_input.text.trim().to_string();
        if label.is_empty() || project.is_empty() {
            self.mem.topics_renaming_id = None;
            return;
        }
        self.mem.topics_renaming_id = None;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = rename_topic_full_live(&project, &id, &label);
            handle.update(move |s, _| match res {
                Ok(()) => {
                    for r in &mut s.mem.topics_rows {
                        if r.id == id {
                            r.label = label.clone();
                        }
                    }
                    s.push_notice(
                        NoticeKind::Success,
                        "Topic renamed",
                        Some(label),
                        Some("memory"),
                    );
                }
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Rename failed",
                    Some(e),
                    Some("memory"),
                ),
            });
        });
    }

    pub fn undo_topic_merge_action(&mut self, from: String) {
        let project = self.mem.topics_project.clone();
        if project.is_empty() || self.mem.topics_undo_busy.is_some() {
            return;
        }
        self.mem.topics_undo_busy = Some(from.clone());
        let Some(handle) = self.app_handle.clone() else {
            self.mem.topics_undo_busy = None;
            return;
        };
        std::thread::spawn(move || {
            let res = undo_topic_merge_full_live(&project, &from);
            handle.update(move |s, _| {
                s.mem.topics_undo_busy = None;
                match res {
                    Ok(()) => {
                        s.push_notice(
                            NoticeKind::Success,
                            "Topic merge undone",
                            Some(from),
                            Some("memory"),
                        );
                        s.refresh_topics_list_only();
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Undo merge failed",
                        Some(e),
                        Some("memory"),
                    ),
                }
            });
        });
    }

    // ── Tool Records Page Live Actions (`ToolRecordsPage.tsx`) ──────────────

    /// Loads recorded projects, determinism stats, activity lists, and 7-day adaptive token savings.
    /// Topic: watchman adaptive
    pub fn refresh_tool_records_projects_and_data(&mut self) {
        if self.mem.records_loading {
            return;
        }
        self.mem.records_loading = true;
        self.mem.records_error = None;
        let current_task = self.mem.records_task.clone();
        let Some(handle) = self.app_handle.clone() else {
            self.mem.records_loading = false;
            return;
        };
        std::thread::spawn(move || {
            let projects_res = fetch_recorded_projects_live();
            match projects_res {
                Ok(projects) => {
                    let active = if !current_task.is_empty()
                        && projects.iter().any(|p| p.task == current_task)
                    {
                        current_task
                    } else {
                        projects.first().map(|p| p.task.clone()).unwrap_or_default()
                    };
                    // Load determinism report, recent runs, solved calls, and adaptive token-gain metrics.
                    let (report, recent, solved, gain) = if active.is_empty() {
                        (None, Vec::new(), Vec::new(), fetch_watchman_gain_live("", 7).ok())
                    } else {
                        (
                            fetch_recorder_report_live(&active).ok(),
                            fetch_recent_runs_live(&active).unwrap_or_default(),
                            fetch_solved_calls_live(&active).unwrap_or_default(),
                            fetch_watchman_gain_live(&active, 7).ok(),
                        )
                    };
                    handle.update(move |s, _| {
                        s.mem.records_loading = false;
                        let filtered: Vec<RecordedProjectItem> = projects
                            .into_iter()
                            .filter(|p| {
                                !s.is_project_archived_ref(&p.task)
                                    && !s.is_project_archived_ref(&p.name)
                                    && !p.folders.iter().any(|f| s.is_project_archived_ref(f))
                            })
                            .collect();
                        let next_active = if !active.is_empty()
                            && filtered.iter().any(|p| p.task == active)
                        {
                            active
                        } else {
                            filtered.first().map(|p| p.task.clone()).unwrap_or_default()
                        };
                        let switched = next_active != s.mem.records_task
                            && !filtered.iter().any(|p| p.task == s.mem.records_task);
                        s.mem.records_projects = filtered;
                        s.mem.records_task = next_active;
                        if switched {
                            s.mem.records_report = None;
                            s.mem.records_gain = gain;
                            s.mem.records_recent.clear();
                            s.mem.records_solved.clear();
                            return;
                        }
                        s.mem.records_report = report;
                        s.mem.records_gain = gain;
                        s.mem.records_recent = recent;
                        s.mem.records_solved = solved;
                        s.mem.records_error = None;
                    });
                }
                Err(e) => {
                    handle.update(move |s, _| {
                        s.mem.records_loading = false;
                        s.mem.records_error = Some(e);
                    });
                }
            }
        });
    }

    /// Switches the active Tool Records project and reloads its report, activity, and adaptive gain metrics.
    /// Topic: watchman adaptive
    pub fn select_tool_records_task(&mut self, task: String) {
        self.mem.records_task = task.clone();
        self.mem.records_loading = true;
        self.mem.records_error = None;
        let Some(handle) = self.app_handle.clone() else {
            self.mem.records_loading = false;
            return;
        };
        std::thread::spawn(move || {
            // Fetch selected project's determinism report, activity, and adaptive token savings.
            let report = fetch_recorder_report_live(&task).ok();
            let recent = fetch_recent_runs_live(&task).unwrap_or_default();
            let solved = fetch_solved_calls_live(&task).unwrap_or_default();
            let gain = fetch_watchman_gain_live(&task, 7).ok();
            handle.update(move |s, _| {
                if s.mem.records_task != task {
                    return;
                }
                s.mem.records_loading = false;
                s.mem.records_report = report;
                s.mem.records_gain = gain;
                s.mem.records_recent = recent;
                s.mem.records_solved = solved;
            });
        });
    }

    // ── Notes & Pages Documents Studio actions (1:1 NotesView.tsx) ─────────

    pub fn load_note_into_editor(&mut self, note: &NoteRecord) {
        self.mem.selected_note_id = Some(note.id.clone());
        self.mem.note_title = TextEdit::new(&note.title);
        self.mem.note_project = TextEdit::new(&note.project);
        self.mem.note_tags = TextEdit::new(note.tags.join(", "));
        self.mem.note_tags_list = note.tags.clone();
        self.mem.note_tag_input = TextEdit::new("");
        self.mem.note_body = TextEdit::new(&note.body);
        self.mem.note_updated_at_ms = note.updated_at_ms;
        self.mem.note_place_open = false;
        self.mem.note_place_tab = if note.project.is_empty() || note.project.starts_with("group:") {
            NotePlaceTab::Personal
        } else {
            NotePlaceTab::Projects
        };
        self.mem.note_pinned = note.pinned;
        self.mem.note_archived = note.archived;
        self.mem.note_revisions = load_note_revisions(&note.id);
        self.mem.revisions_open = false;
        self.mem.surgical_open = false;
        self.mem.surgical_report = None;
        self.mem.surgical_before_body = None;
        self.mem.surgical_section_id = slice_document_sections(&note.body)
            .first()
            .map(|s| s.id.clone());
        self.mem.diagram_selected_node = None;
        self.mem.diagram_route_src = None;
        self.mem.diagram_route_dst = None;
        let is_blank = note.body.trim().is_empty()
            && (note.title.trim().is_empty() || note.title.eq_ignore_ascii_case("untitled"));
        let has_rich = !extract_diagram_blocks(&note.body).is_empty();
        self.mem.note_view_tab = if is_blank {
            NoteViewTab::Source
        } else if has_rich {
            NoteViewTab::Page
        } else {
            NoteViewTab::Preview
        };
        self.mem.note_preview_md = self.mem.note_view_tab != NoteViewTab::Source;
        self.preload_active_note_images();
    }

    pub fn preload_active_note_images(&mut self) {
        let body = self.mem.note_body.text.clone();
        for (_, img_path) in crate::pages::notes::editor::extract_local_markdown_images(&body) {
            self.ensure_media_image(&img_path);
        }
    }

    /// Creates a fresh note right away (1:1 `NotesView.tsx::onCreate`) and opens it in Source mode.
    pub fn start_new_note_draft(&mut self) {
        let place = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_else(|| format!("group:{}", self.uma.active_workspace_id));
        match watchman_engine::save_note_full(None, "Untitled", "", false, &place, &[], false) {
            Ok(saved) => {
                self.host.notes = watchman_engine::load_notes();
                self.load_note_into_editor(&saved);
                self.mem.note_title = TextEdit::new("");
                self.mem.note_view_tab = NoteViewTab::Source;
                self.mem.note_preview_md = false;
                self.mem.notes_search = TextEdit::new("");
            }
            Err(_) => {
                self.mem.selected_note_id = Some(format!("draft-{}", watchman_engine::current_unix_ms()));
                self.mem.note_title = TextEdit::new("");
                self.mem.note_project = TextEdit::new(&place);
                self.mem.note_tags = TextEdit::new("");
                self.mem.note_tags_list.clear();
                self.mem.note_tag_input = TextEdit::new("");
                self.mem.note_body = TextEdit::new("");
                self.mem.note_updated_at_ms = watchman_engine::current_unix_ms();
                self.mem.note_pinned = false;
                self.mem.note_archived = false;
                self.mem.note_view_tab = NoteViewTab::Source;
                self.mem.note_preview_md = false;
            }
        }
    }

    pub fn note_add_tag(&mut self, raw: &str) {
        let clean = raw
            .trim()
            .trim_start_matches('#')
            .to_ascii_lowercase()
            .replace(' ', "-");
        self.mem.note_tag_input = TextEdit::new("");
        if clean.is_empty() || self.mem.note_tags_list.len() >= 12 {
            return;
        }
        if !self.mem.note_tags_list.iter().any(|t| t == &clean) {
            self.mem.note_tags_list.push(clean);
            self.mem.note_tags = TextEdit::new(self.mem.note_tags_list.join(", "));
            self.save_active_note_quiet();
        }
    }

    pub fn note_remove_tag(&mut self, tag: &str) {
        self.mem.note_tags_list.retain(|t| t != tag);
        self.mem.note_tags = TextEdit::new(self.mem.note_tags_list.join(", "));
        self.save_active_note_quiet();
    }

    pub fn note_move_to_group(&mut self, group_id: String) {
        self.mem.note_project = TextEdit::new(format!("group:{group_id}"));
        self.mem.note_place_open = false;
        self.mem.note_place_filter = TextEdit::new("");
        self.save_active_note_quiet();
    }

    pub fn note_move_to_project(&mut self, project_path: String) {
        self.mem.note_project = TextEdit::new(&project_path);
        self.mem.note_place_open = false;
        self.mem.note_place_filter = TextEdit::new("");
        self.save_active_note_quiet();
    }

    pub fn save_active_note_quiet(&mut self) {
        let Some(id) = self.mem.selected_note_id.clone() else {
            return;
        };
        let title = self.mem.note_title.text.trim();
        let final_title = if title.is_empty() { "Untitled" } else { title };
        let body = self.mem.note_body.text.clone();
        let project = self.mem.note_project.text.trim().to_string();
        if let Ok(saved) = watchman_engine::save_note_full(
            Some(&id),
            final_title,
            &body,
            self.mem.note_pinned,
            &project,
            &self.mem.note_tags_list,
            self.mem.note_archived,
        ) {
            self.host.notes = watchman_engine::load_notes();
            self.mem.note_updated_at_ms = saved.updated_at_ms;
            self.mem.note_revisions =
                record_note_revision(&saved.id, &saved.title, &saved.body, "Saved");
        }
    }

    pub fn create_explainer_note(&mut self) {
        let default_proj = self
            .current_project()
            .map(|p| p.name.clone())
            .unwrap_or_else(|| "Workspace".into());
        match watchman_engine::save_note_full(
            None,
            "System Architecture Explainer",
            EXPLAINER_PAGE_TEMPLATE,
            false,
            &default_proj,
            &["explainer".into(), "diagram".into()],
            false,
        ) {
            Ok(saved) => {
                self.host.notes = watchman_engine::load_notes();
                let _ = record_note_revision(&saved.id, &saved.title, &saved.body, "Created");
                self.load_note_into_editor(&saved);
                self.mem.note_view_tab = NoteViewTab::Page;
                self.mem.note_preview_md = true;
                self.push_notice(
                    NoticeKind::Success,
                    "Explainer Page created",
                    Some("Conclusion-first page + interactive GPU diagram ready.".into()),
                    Some("notes"),
                );
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Could not create Explainer Page",
                Some(e),
                Some("notes"),
            ),
        }
    }

    pub fn import_document_into_notes(&mut self) {
        let Some(path) = pick_document_file_dialog() else {
            return;
        };
        match import_document_path(&path) {
            Ok(doc) => self.commit_imported_document(doc),
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Document import failed",
                Some(e),
                Some("notes"),
            ),
        }
    }

    pub fn import_document_from_bytes(&mut self, filename: &str, bytes: &[u8]) {
        let doc = import_document_bytes(filename, bytes);
        self.commit_imported_document(doc);
    }

    fn commit_imported_document(&mut self, doc: watchman_engine::ImportedDocument) {
        let default_proj = self
            .current_project()
            .map(|p| p.name.clone())
            .unwrap_or_else(|| "Documents".into());
        let tag = doc.format.to_ascii_lowercase();
        match watchman_engine::save_note_full(
            None,
            &doc.title,
            &doc.markdown,
            false,
            &default_proj,
            &["imported".into(), tag],
            false,
        ) {
            Ok(saved) => {
                self.host.notes = watchman_engine::load_notes();
                let _ = record_note_revision(&saved.id, &saved.title, &saved.body, "Imported");
                self.load_note_into_editor(&saved);
                self.mem.note_view_tab = NoteViewTab::Preview;
                let detail = if doc.warnings.is_empty() {
                    format!("Imported {} cleanly into Pages & Notes", doc.format)
                } else {
                    format!("{} ({})", doc.format, doc.warnings.join("; "))
                };
                self.push_notice(
                    NoticeKind::Success,
                    format!("Imported {}", saved.title),
                    Some(detail),
                    Some("notes"),
                );
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Could not save imported document",
                Some(e),
                Some("notes"),
            ),
        }
    }

    pub fn save_active_note(&mut self) {
        let title = self.mem.note_title.text.trim().to_string();
        let body = self.mem.note_body.text.clone();
        if title.is_empty() && body.trim().is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Empty note",
                Some("Add a title or content before saving.".into()),
                Some("notes"),
            );
            return;
        }
        let final_title = if title.is_empty() {
            "Untitled note".to_string()
        } else {
            title
        };
        let project = self.mem.note_project.text.trim().to_string();
        let tags: Vec<String> = if !self.mem.note_tags_list.is_empty() {
            self.mem.note_tags_list.clone()
        } else {
            self.mem
                .note_tags
                .text
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        };
        match watchman_engine::save_note_full(
            self.mem.selected_note_id.as_deref(),
            &final_title,
            &body,
            self.mem.note_pinned,
            &project,
            &tags,
            self.mem.note_archived,
        ) {
            Ok(saved) => {
                self.host.notes = watchman_engine::load_notes();
                self.mem.note_updated_at_ms = saved.updated_at_ms;
                self.mem.note_revisions =
                    record_note_revision(&saved.id, &saved.title, &saved.body, "Saved");
                self.mem.selected_note_id = Some(saved.id);
                self.push_notice(
                    NoticeKind::Success,
                    "Note saved",
                    Some(saved.title),
                    Some("notes"),
                );
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Note save failed",
                Some(e),
                Some("notes"),
            ),
        }
    }

    pub fn save_note_snapshot(&mut self, label: &str) {
        if self.mem.selected_note_id.is_none() {
            self.save_active_note();
        }
        let Some(id) = self.mem.selected_note_id.clone() else {
            return;
        };
        let title = self.mem.note_title.text.trim().to_string();
        let body = self.mem.note_body.text.clone();
        self.mem.note_revisions = record_note_revision(&id, &title, &body, label);
        self.push_notice(
            NoticeKind::Success,
            "Snapshot saved",
            Some(format!("{} revision(s) stored", self.mem.note_revisions.len())),
            Some("notes"),
        );
    }

    pub fn restore_note_revision(&mut self, rev_id: &str) {
        let Some(rev) = self
            .mem
            .note_revisions
            .iter()
            .find(|r| r.id == rev_id)
            .cloned()
        else {
            return;
        };
        self.mem.note_title = TextEdit::new(&rev.title);
        self.mem.note_body = TextEdit::new(&rev.body);
        self.preload_active_note_images();
        self.mem.revisions_open = false;
        self.push_notice(
            NoticeKind::Info,
            format!("Restored revision ({})", rev.label),
            Some("Click Save to persist this restored version.".into()),
            Some("notes"),
        );
    }

    pub fn open_surgical_for_section(&mut self, section_id: String) {
        self.mem.surgical_open = true;
        self.mem.surgical_section_id = Some(section_id);
        self.mem.surgical_report = None;
    }

    pub fn run_haru_surgical_edit(&mut self) {
        let instruction = self.mem.surgical_instruction.text.trim().to_string();
        if instruction.is_empty() || self.mem.surgical_busy {
            return;
        }
        let body = self.mem.note_body.text.clone();
        let sections = slice_document_sections(&body);
        let section_id = self
            .mem
            .surgical_section_id
            .clone()
            .or_else(|| sections.first().map(|s| s.id.clone()));
        let Some(sec_id) = section_id else {
            return;
        };
        let title = self.mem.note_title.text.trim().to_string();
        self.mem.surgical_busy = true;
        self.mem.surgical_before_body = Some(body.clone());
        self.mem.surgical_report = None;
        let Some(handle) = self.app_handle.clone() else {
            self.mem.surgical_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = haru_surgical_edit_live(&title, &body, &sec_id, &instruction);
            handle.update(move |s, _| {
                s.mem.surgical_busy = false;
                match res {
                    Ok((updated, report)) => {
                        s.mem.note_body = TextEdit::new(&updated);
                        s.preload_active_note_images();
                        s.mem.surgical_instruction = TextEdit::new("");
                        s.mem.surgical_report = Some(format!(
                            "Haru patched section `{sec_id}` cleanly ({} other section(s) untouched, {}% tokens saved).",
                            report.untouched_sections, report.saved_pct
                        ));
                        if let Some(id) = s.mem.selected_note_id.clone() {
                            let t = s.mem.note_title.text.clone();
                            s.mem.note_revisions =
                                record_note_revision(&id, &t, &updated, "Haru surgical edit");
                        }
                    }
                    Err(e) => {
                        s.mem.surgical_report = Some(format!(
                            "Haru local model unavailable ({e}) — use 'Send Section to Chat' or paste a <section_patch>."
                        ));
                    }
                }
            });
        });
    }

    pub fn apply_pasted_section_patch(&mut self) {
        let patch = self.mem.surgical_patch_input.text.trim().to_string();
        if patch.is_empty() {
            return;
        }
        let body = self.mem.note_body.text.clone();
        let sections = slice_document_sections(&body);
        let Some(sec_id) = self
            .mem
            .surgical_section_id
            .clone()
            .or_else(|| sections.first().map(|s| s.id.clone()))
        else {
            return;
        };
        self.mem.surgical_before_body = Some(body.clone());
        match apply_surgical_section_edit(&body, &sec_id, &patch) {
            Ok((updated, report)) => {
                self.mem.note_body = TextEdit::new(&updated);
                self.mem.surgical_patch_input = TextEdit::new("");
                self.mem.surgical_report = Some(format!(
                    "Spliced section `{sec_id}` ({} other section(s) byte-identical, {}% saved).",
                    report.untouched_sections, report.saved_pct
                ));
                if let Some(id) = self.mem.selected_note_id.clone() {
                    let t = self.mem.note_title.text.clone();
                    self.mem.note_revisions =
                        record_note_revision(&id, &t, &updated, "Section patch splice");
                }
            }
            Err(e) => {
                self.mem.surgical_report = Some(format!("Patch rejected: {e}"));
            }
        }
    }

    pub fn revert_surgical_edit(&mut self) {
        if let Some(prev) = self.mem.surgical_before_body.take() {
            self.mem.note_body = TextEdit::new(&prev);
            self.mem.surgical_report = Some("Reverted last surgical edit.".into());
        }
    }

    pub fn send_note_to_chat(&mut self, section_id: Option<String>) {
        let title = if self.mem.note_title.text.trim().is_empty() {
            "Untitled page".to_string()
        } else {
            self.mem.note_title.text.trim().to_string()
        };
        let body = self.mem.note_body.text.clone();
        let prompt = if let Some(sec_id) = section_id {
            let instr = self.mem.surgical_instruction.text.trim();
            let clean_instr = if instr.is_empty() {
                "Tighten and clarify this section while preserving accuracy."
            } else {
                instr
            };
            build_surgical_escalation_prompt(&title, &body, &sec_id, clean_instr)
        } else {
            format!(
                "Context from Pages & Notes — \"{title}\":\n\n{}",
                body.chars().take(6000).collect::<String>()
            )
        };
        self.chat_input = TextEdit::new(&prompt);
        self.navigate(super::Page::Chat);
        self.push_notice(
            NoticeKind::Info,
            "Loaded into Chat composer",
            Some(title),
            Some("notes"),
        );
    }

    pub fn export_explainer_html(&mut self) {
        let title = if self.mem.note_title.text.trim().is_empty() {
            "Watchman Page".to_string()
        } else {
            self.mem.note_title.text.trim().to_string()
        };
        let doc = parse_explainer_from_note(&title, &self.mem.note_body.text);
        let html = build_standalone_explainer_html(&doc, self.mem.explainer_style);
        let slug: String = title
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' })
            .collect();
        let dir = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(|h| std::path::PathBuf::from(h).join("Downloads"))
            .filter(|p| p.is_dir())
            .unwrap_or_else(std::env::temp_dir);
        let path = dir.join(format!("watchman-{slug}.html"));
        match std::fs::write(&path, html) {
            Ok(_) => self.push_notice(
                NoticeKind::Success,
                "Exported Interactive HTML",
                Some(path.display().to_string()),
                Some("notes"),
            ),
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "HTML export failed",
                Some(e.to_string()),
                Some("notes"),
            ),
        }
    }

    pub fn export_diagram_svg(&mut self, diagram_idx: usize) {
        let diagrams = extract_diagram_blocks(&self.mem.note_body.text);
        let Some(diag) = diagrams.get(diagram_idx) else {
            return;
        };
        let svg = render_diagram_svg(diag);
        let slug: String = diag
            .title
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' })
            .collect();
        let dir = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(|h| std::path::PathBuf::from(h).join("Downloads"))
            .filter(|p| p.is_dir())
            .unwrap_or_else(std::env::temp_dir);
        let path = dir.join(format!("watchman-diagram-{slug}.svg"));
        match std::fs::write(&path, svg) {
            Ok(_) => self.push_notice(
                NoticeKind::Success,
                "Exported Diagram SVG",
                Some(path.display().to_string()),
                Some("notes"),
            ),
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "SVG export failed",
                Some(e.to_string()),
                Some("notes"),
            ),
        }
    }

    pub fn toggle_note_dictation(&mut self) {
        if self.mem.note_dictating {
            self.mem.note_dictating = false;
            return;
        }
        self.mem.note_dictating = true;
        let Some(handle) = self.app_handle.clone() else {
            self.mem.note_dictating = false;
            return;
        };
        let _ = rune::task::spawn("watchman-note-dictation", move || {
            let res = watchman_engine::app::dictate_once_to_text(4500);
            handle.update(move |s, _| {
                s.mem.note_dictating = false;
                match res {
                    Ok(transcript) if !transcript.trim().is_empty() => {
                        let mut cur = s.mem.note_body.text.clone();
                        if !cur.is_empty() && !cur.ends_with('\n') {
                            cur.push('\n');
                        }
                        cur.push_str(transcript.trim());
                        s.mem.note_body = TextEdit::new(&cur);
                        s.push_notice(
                            NoticeKind::Success,
                            "Dictation inserted",
                            Some(transcript.trim().chars().take(80).collect()),
                            Some("notes"),
                        );
                    }
                    Ok(_) => s.push_notice(
                        NoticeKind::Info,
                        "No speech captured",
                        Some("Try speaking closer to the microphone.".into()),
                        Some("notes"),
                    ),
                    Err(e) => s.push_notice(
                        NoticeKind::Warning,
                        "Dictation unavailable",
                        Some(e),
                        Some("notes"),
                    ),
                }
            });
        });
    }

    pub fn delete_active_note(&mut self) {
        let Some(id) = self.mem.selected_note_id.clone() else {
            return;
        };
        match watchman_engine::delete_note(&id) {
            Ok(_) => {
                self.host.notes = watchman_engine::load_notes();
                if let Some(next) = self.host.notes.first().cloned() {
                    self.load_note_into_editor(&next);
                } else {
                    self.mem.selected_note_id = None;
                    self.mem.note_title = TextEdit::new("");
                    self.mem.note_body = TextEdit::new("");
                    self.mem.note_tags_list.clear();
                }
                self.push_notice(NoticeKind::Info, "Note deleted", Some(id), Some("notes"));
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Note delete failed",
                Some(e),
                Some("notes"),
            ),
        }
    }

    pub fn paste_clipboard_image_into_note(&mut self) {
        let Some(expected_note_id) = self.mem.selected_note_id.clone() else {
            return;
        };
        static NOTE_IMG_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let save_png = || -> Result<Option<String>, String> {
            let Some(bytes) = watchman_engine::read_clipboard_image_png()? else {
                return Ok(None);
            };
            if bytes.is_empty() {
                return Ok(None);
            }
            let dir = watchman_engine::watchman_data_dir()
                .unwrap_or_else(std::env::temp_dir)
                .join("note-images");
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let ts = watchman_engine::current_unix_ms();
            let seq = NOTE_IMG_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let out = dir.join(format!("note-{ts}-{seq}.png"));
            std::fs::write(&out, bytes).map_err(|e| e.to_string())?;
            Ok(Some(out.display().to_string()))
        };
        let insert_md = move |s: &mut WatchmanState, path: String| {
            if s.mem.selected_note_id.as_deref() != Some(expected_note_id.as_str()) {
                s.push_notice(
                    NoticeKind::Info,
                    "Image saved (note changed before paste finished)",
                    Some(path),
                    Some("notes"),
                );
                return;
            }
            s.ensure_media_image(&path);
            let mut cur = s.mem.note_body.text.clone();
            if !cur.is_empty() && !cur.ends_with('\n') {
                cur.push('\n');
            }
            cur.push_str(&format!("![Pasted image]({path})\n"));
            s.mem.note_body = TextEdit::new(&cur);
            s.save_active_note_quiet();
            s.push_notice(
                NoticeKind::Success,
                "Image pasted into note",
                Some(path),
                Some("notes"),
            );
        };
        if let Some(handle) = self.app_handle.clone() {
            let _ = rune::task::spawn("watchman-note-clip-image", move || {
                let res = save_png();
                handle.update_if(move |s, _| {
                    match res {
                        Ok(Some(path)) => insert_md(s, path),
                        Ok(None) => s.push_notice(
                            NoticeKind::Info,
                            "No image on clipboard",
                            Some("Copy an image or screenshot first.".into()),
                            Some("notes"),
                        ),
                        Err(e) => s.push_notice(
                            NoticeKind::Error,
                            "Clipboard image paste failed",
                            Some(e),
                            Some("notes"),
                        ),
                    }
                    true
                });
            });
            return;
        }
        match save_png() {
            Ok(Some(path)) => insert_md(self, path),
            Ok(None) => self.push_notice(
                NoticeKind::Info,
                "No image on clipboard",
                Some("Copy an image or screenshot first.".into()),
                Some("notes"),
            ),
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Clipboard image paste failed",
                Some(e),
                Some("notes"),
            ),
        }
    }

    pub fn open_notes_page(&mut self) {
        if self.host.notes.is_empty() {
            self.host.notes = watchman_engine::load_notes();
        }
        if self.mem.selected_note_id.is_none()
            && let Some(first) = self.host.notes.first().cloned()
        {
            self.load_note_into_editor(&first);
        }
        self.navigate(super::Page::Notes);
    }

    pub fn decide_guard_approval(&mut self, token: String, decision: &'static str) {
        match watchman_engine::post_owner_decision(&token, decision) {
            Ok(_) => {
                self.mem
                    .dashboard
                    .guard
                    .pending_approvals
                    .retain(|a| a.id != token);
                self.push_notice(
                    NoticeKind::Success,
                    "Decision recorded",
                    Some(format!("{decision} ({token})")),
                    Some("guard"),
                );
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Decision failed",
                Some(e),
                Some("guard"),
            ),
        }
    }
}
