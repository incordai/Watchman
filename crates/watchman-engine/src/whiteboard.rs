//! 1:1 pure-Rust port of Watchman Whiteboard (`whiteboardApi.ts` + `whiteboardMode.ts` +
//! `boardLook.ts` + `boardVoice.ts`):
//! - Zero-MCP HTTP Whiteboard execution via `inmem` `POST /v1/memory/tools/incord_call`
//!   (`name: "whiteboard.<tool>"`) with automatic `open_board`, alias normalization, and `fresh: true`.
//! - Visual / teaching auto-detection (`should_auto_whiteboard`) & prompt protocol hints.
//! - One-Board-One-Tab `wm=1` hash sync (`with_board_look`, `same_board_page`, `is_board_link`).
//! - Live Hands-Free voice character & subtitle mirror (`POST <board-origin>/api/voice`).
//! - Structured local GPU board card extraction so AI drawings (`draw_chart`, `draw_plot`,
//!   `draw_math`, `draw_mermaid`, `draw_table`, `draw_timeline`, `write_answer`, etc.) also render
//!   natively inside Design › Whiteboard even offline!

#![forbid(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::{client_with_timeout, engine_api, post_json, read_owner_token};

pub const MAX_WHITEBOARD_CALLS: usize = 24;
pub const VOICE_TEXT_MAX: usize = 400;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WhiteboardToolCall {
    pub tool: String,
    pub args: Value,
}

#[derive(Clone, Debug, Default)]
pub struct WhiteboardRunResult {
    pub executed: Vec<String>,
    pub failed: Vec<(String, String)>,
    pub board_url: Option<String>,
    pub visual_cards: Vec<WhiteboardVisualCard>,
}

/// Native pure-Rust representation of an AI-drawn board object so Design › Whiteboard can render
/// charts, function plots, math steps, flow diagrams, tables, timelines, and answers directly on GPU.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WhiteboardVisualCard {
    pub tool: String,
    pub title: String,
    pub summary: String,
    pub lines: Vec<String>,
    pub values: Vec<(String, f32)>,
    pub say: Vec<String>,
}

/// Returns true when a user message clearly asks for a visual, diagram, chart, plot, or step-by-step
/// teaching walkthrough (`whiteboardApi.ts::shouldAutoWhiteboard` 1:1).
pub fn should_auto_whiteboard(message: &str) -> bool {
    let trimmed = message.trim();
    if trimmed.len() < 6 {
        return false;
    }
    let low = trimmed.to_ascii_lowercase();
    const EXPLICIT_TRIGGERS: &[&str] = &[
        "whiteboard",
        "on the board",
        "on a board",
        "draw me",
        "draw a ",
        "draw an ",
        "draw the ",
        "sketch me",
        "sketch a ",
        "flowchart",
        "flow chart",
        "mind map",
        "mindmap",
        "venn diagram",
        "block diagram",
        "sequence diagram",
        "architecture diagram",
        "er diagram",
        "org chart",
        "gantt",
        "diagram of",
        "diagram for",
        "plot y=",
        "plot y =",
        "plot f(",
        "graph of",
        "visualize",
        "visualise",
        "illustrate",
        "3d chart",
        "3d plot",
        "3d graph",
        "circuit",
        "molecular structure",
        "molecule",
        "geometry",
        "timeline",
        "water cycle",
        "carbon cycle",
        "life cycle",
        "photosynthesis",
        "mitosis",
        "meiosis",
        "anatomy",
        "musical scale",
        "formula",
        "equation",
        "theorem",
        "derivation",
        "quadratic",
        "trigonometry",
        "algebra",
        "calculus",
        "pythagor",
        "derivative of",
        "integral of",
        "teach me",
        "explain visually",
        "step-by-step",
        "step by step",
    ];
    EXPLICIT_TRIGGERS.iter().any(|kw| low.contains(kw))
}

/// Prompt instructions appended when Whiteboard mode is explicitly ON (`whiteboardMode.ts`).
pub fn whiteboard_mode_instructions() -> String {
    [
        "<watchman_whiteboard_mode>",
        "Whiteboard mode is on for this chat: the student sees your answer on Watchman Whiteboard, and hears your chat reply.",
        "- Answer on the board with your whiteboard tools (via Watchman's Whiteboard HTTP API / whiteboard.<tool>). Call open_board first.",
        "- Check mathematics with check_math before you write it, then write working with draw_math (one step per line, LaTeX; \\ce for chemistry, \\pu for quantities).",
        "- Use draw_plot for functions, draw_chart for data with its explanation, draw_geometry for constructions, draw_molecule for structures, draw_chart3d for 3D, draw_table and draw_mermaid for tables and diagrams, and write_answer for a few words.",
        "- For other subjects: draw_timeline (history), draw_cycle (processes), draw_parts (labelled parts), draw_circuit, draw_map, draw_music; board_index lists every subject tool.",
        "- When asked to answer as a structured interactive Page/Doc, emit clean Markdown with conclusion-first summary, ## panels, and fenced ```diagram JSON (architecture|workflow|sequence|dataflow|lifecycle|erd|class|tree|timeline|waterfall).",
        "- When revising an existing Page or document, edit ONLY the requested section wrapped in <section_patch>...</section_patch> — NEVER regenerate untouched sections.",
        "- Give each drawing a say narration, one short sentence per part, and keep your chat reply to 1–3 clear spoken sentences.",
        "</watchman_whiteboard_mode>",
    ]
    .join("\n")
}

/// Compact HTTP ```` ```whiteboard ```` JSON-lines protocol hint (`whiteboardApi.ts`).
pub fn whiteboard_api_protocol_hint(explicit_mode: bool) -> String {
    let opening = if explicit_mode {
        "To execute Whiteboard tools (routed directly through Watchman's fast HTTP API — no MCP needed), emit one fenced ```whiteboard``` block containing one JSON object per line, followed by your short spoken summary:".to_string()
    } else {
        [
            "<watchman_whiteboard_auto>",
            "Watchman Whiteboard is available via fast local HTTP API for this turn because the user asked for a visual, diagram, plot, or teaching walkthrough.",
            "- If drawing on the board helps explain clearly, include ONE fenced ```whiteboard``` block with one JSON tool call per line (`open_board` first, then `draw_mermaid`, `draw_math`, `draw_plot`, `draw_chart`, `draw_geometry`, `draw_molecule`, `draw_chart3d`, `draw_table`, `draw_timeline`, `draw_cycle`, `draw_parts`, `draw_circuit`, `draw_map`, `draw_music`, `write_answer`, `edit_items`, `delete_items`).",
            "- Watchman strips the ```whiteboard``` block automatically before displaying your reply.",
            "- If plain text is better, simply answer normally without a ```whiteboard``` block.",
        ]
        .join("\n")
    };
    let example = [
        "Exact JSON schemas (pass `\"fresh\":true` on the first drawing of a new topic):",
        "```whiteboard",
        r#"{"tool":"open_board","args":{}}"#,
        r#"{"tool":"draw_chart","args":{"kind":"line","fresh":true,"title":"Trend","categories":["D1","D2","D3"],"series":[{"name":"Value","values":[10,24,38]}],"explain":"Rising trend.","say":["Here is the chart."]}}"#,
        r#"{"tool":"draw_plot","args":{"fresh":true,"title":"y = x^2","functions":[{"expr":"x^2","label":"y = x^2"}],"x":[-5,5],"say":["Plotting y equals x squared."]}}"#,
        r#"{"tool":"draw_math","args":{"fresh":true,"steps":[{"tex":"a^2 + b^2 = c^2","note":"Pythagorean theorem"}],"say":["Here is the formula."]}}"#,
        r#"{"tool":"draw_mermaid","args":{"fresh":true,"source":"flowchart LR\n  A[Start] --> B[End]","say":["Start here.","Finish at the end."]}}"#,
        "```",
    ]
    .join("\n");
    if explicit_mode {
        format!("{opening}\n{example}")
    } else {
        format!("{opening}\n{example}\n</watchman_whiteboard_auto>")
    }
}

fn valid_tool_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.len() < 2 || bytes.len() > 64 {
        return false;
    }
    bytes[0].is_ascii_lowercase()
        && bytes
            .iter()
            .all(|&b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

fn parse_call_value(v: &Value) -> Option<WhiteboardToolCall> {
    let obj = v.as_object()?;
    let raw_name = obj
        .get("tool")
        .or_else(|| obj.get("name"))
        .and_then(Value::as_str)?;
    let norm = raw_name
        .trim()
        .strip_prefix("whiteboard.")
        .unwrap_or(raw_name.trim())
        .to_ascii_lowercase();
    if !valid_tool_name(&norm) {
        return None;
    }
    let args = obj
        .get("args")
        .or_else(|| obj.get("arguments"))
        .filter(|a| a.is_object())
        .cloned()
        .unwrap_or_else(|| json!({}));
    Some(WhiteboardToolCall { tool: norm, args })
}

fn parse_block_body(body: &str) -> Vec<WhiteboardToolCall> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if let Ok(whole) = serde_json::from_str::<Value>(trimmed) {
        if let Some(arr) = whole.as_array() {
            return arr.iter().filter_map(parse_call_value).collect();
        }
        if let Some(single) = parse_call_value(&whole) {
            return vec![single];
        }
    }
    trimmed
        .lines()
        .filter_map(|line| {
            let clean = line.trim();
            if clean.is_empty() {
                return None;
            }
            serde_json::from_str::<Value>(clean)
                .ok()
                .and_then(|v| parse_call_value(&v))
        })
        .collect()
}

/// Extracts all fenced ```` ```whiteboard ```` blocks from a model reply and returns
/// `(calls, cleaned_reply_text)`.
pub fn extract_whiteboard_calls(reply: &str) -> (Vec<WhiteboardToolCall>, String) {
    let mut calls = Vec::new();
    let mut clean = String::with_capacity(reply.len());
    let mut rest = reply;
    while let Some(start) = find_whiteboard_fence(rest) {
        clean.push_str(&rest[..start]);
        let after_start = &rest[start..];
        let Some(nl) = after_start.find('\n') else {
            clean.push_str(after_start);
            rest = "";
            break;
        };
        let body_start = &after_start[nl + 1..];
        if let Some(end) = body_start.find("```") {
            let body = &body_start[..end];
            for c in parse_block_body(body) {
                if calls.len() < MAX_WHITEBOARD_CALLS {
                    calls.push(c);
                }
            }
            rest = &body_start[end + 3..];
        } else {
            clean.push_str(after_start);
            rest = "";
            break;
        }
    }
    clean.push_str(rest);
    while clean.contains("\n\n\n") {
        clean = clean.replace("\n\n\n", "\n\n");
    }
    (calls, clean.trim().to_string())
}

fn find_whiteboard_fence(s: &str) -> Option<usize> {
    let low = s.to_ascii_lowercase();
    let mut off = 0usize;
    while let Some(pos) = low[off..].find("```whiteboard") {
        let abs = off + pos;
        let tail = &low[abs + "```whiteboard".len()..];
        if tail.starts_with('\n') || tail.starts_with('\r') || tail.starts_with(' ') || tail.starts_with('\t') {
            return Some(abs);
        }
        off = abs + 3;
    }
    None
}

fn supports_fresh(tool: &str) -> bool {
    matches!(
        tool,
        "draw_chart"
            | "draw_plot"
            | "draw_math"
            | "draw_mermaid"
            | "draw_table"
            | "draw_geometry"
            | "draw_molecule"
            | "draw_chart3d"
            | "draw_timeline"
            | "draw_cycle"
            | "draw_parts"
            | "draw_circuit"
            | "draw_map"
            | "draw_music"
    )
}

fn normalize_say(raw: Option<&Value>) -> Option<Value> {
    match raw {
        Some(Value::String(s)) => {
            let clean: String = s.trim().chars().take(200).collect();
            (!clean.is_empty()).then(|| json!([clean]))
        }
        Some(Value::Array(arr)) => {
            let items: Vec<String> = arr
                .iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().chars().take(200).collect::<String>())
                .filter(|s| !s.is_empty())
                .take(20)
                .collect();
            (!items.is_empty()).then(|| json!(items))
        }
        _ => None,
    }
}

fn to_f64_vec(v: Option<&Value>, cap: usize) -> Vec<f64> {
    let Some(arr) = v.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| match item {
            Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
            Value::String(s) => s
                .replace(['$', ',', '%', ' '], "")
                .parse::<f64>()
                .ok()
                .filter(|f| f.is_finite()),
            _ => None,
        })
        .take(cap)
        .collect()
}

/// Normalizes common model-emitted aliases (`labels`/`datasets`/`type`, `latex`, `fn`, `code`,
/// string `say`, auto `fresh: true`) into strict Whiteboard server schemas (`whiteboardApi.ts`).
pub fn normalize_whiteboard_args(tool: &str, raw_args: &Value, is_first_draw: bool) -> Value {
    let mut map = raw_args.as_object().cloned().unwrap_or_default();
    if let Some(say) = normalize_say(map.get("say")) {
        map.insert("say".into(), say);
    } else {
        map.remove("say");
    }
    if is_first_draw
        && supports_fresh(tool)
        && !map.contains_key("fresh")
        && !map.contains_key("replace")
    {
        map.insert("fresh".into(), Value::Bool(true));
    }

    match tool {
        "draw_chart" => {
            let raw_kind = map
                .get("kind")
                .or_else(|| map.get("type"))
                .or_else(|| map.get("chartType"))
                .or_else(|| map.get("chart_type"))
                .and_then(Value::as_str)
                .unwrap_or("line")
                .trim()
                .to_ascii_lowercase();
            let kind = if raw_kind.contains("bar") || raw_kind.contains("column") {
                "bar"
            } else if raw_kind.contains("scatter") {
                "scatter"
            } else if raw_kind.contains("hist") {
                "histogram"
            } else if raw_kind.contains("box") {
                "box"
            } else {
                "line"
            };
            let mut out = Map::new();
            for k in ["at", "bins", "color", "fit", "fresh", "groups", "prefix", "replace", "say", "title"] {
                if let Some(v) = map.get(k) {
                    out.insert(k.into(), v.clone());
                }
            }
            out.insert("kind".into(), json!(kind));
            if let Some(xl) = map.get("xLabel").or_else(|| map.get("x_label")).and_then(Value::as_str) {
                out.insert("xLabel".into(), json!(xl.trim()));
            }
            if let Some(yl) = map.get("yLabel").or_else(|| map.get("y_label")).and_then(Value::as_str) {
                out.insert("yLabel".into(), json!(yl.trim()));
            }
            if let Some(ex) = map
                .get("explain")
                .or_else(|| map.get("explanation"))
                .or_else(|| map.get("summary"))
                .and_then(Value::as_str)
            {
                out.insert("explain".into(), json!(ex.trim()));
            }
            let cats: Vec<String> = map
                .get("categories")
                .or_else(|| map.get("labels"))
                .or_else(|| map.get("xLabels"))
                .or_else(|| map.get("dates"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .map(|v| match v {
                            Value::String(s) => s.trim().to_string(),
                            other => other.to_string(),
                        })
                        .filter(|s| !s.is_empty())
                        .take(40)
                        .collect()
                })
                .unwrap_or_default();
            if !cats.is_empty() {
                out.insert("categories".into(), json!(cats));
            }
            if let Some(raw_series) = map
                .get("series")
                .or_else(|| map.get("datasets"))
                .and_then(Value::as_array)
            {
                let norm_series: Vec<Value> = raw_series
                    .iter()
                    .filter_map(|entry| {
                        let rec = entry.as_object()?;
                        let vals = to_f64_vec(
                            rec.get("values")
                                .or_else(|| rec.get("data"))
                                .or_else(|| rec.get("y")),
                            40,
                        );
                        if vals.is_empty() {
                            return None;
                        }
                        let mut s = Map::new();
                        if let Some(nm) = rec
                            .get("name")
                            .or_else(|| rec.get("label"))
                            .and_then(Value::as_str)
                        {
                            s.insert("name".into(), json!(nm.trim()));
                        }
                        s.insert("values".into(), json!(vals));
                        Some(Value::Object(s))
                    })
                    .take(6)
                    .collect();
                if !norm_series.is_empty() {
                    out.insert("series".into(), Value::Array(norm_series));
                }
            } else {
                let top_vals = to_f64_vec(map.get("values").or_else(|| map.get("y")), 40);
                if !top_vals.is_empty() {
                    out.insert("series".into(), json!([{ "name": "Series", "values": top_vals }]));
                }
            }
            Value::Object(out)
        }
        "draw_plot" => {
            let mut out = Map::new();
            for k in [
                "at", "equalAxes", "fresh", "grid", "points", "prefix", "replace", "say", "title",
                "x", "xLabel", "y", "yLabel",
            ] {
                if let Some(v) = map.get(k) {
                    out.insert(k.into(), v.clone());
                }
            }
            if let Some(fns) = map
                .get("functions")
                .or_else(|| map.get("expressions"))
                .or_else(|| map.get("curves"))
                .and_then(Value::as_array)
            {
                let mapped: Vec<Value> = fns
                    .iter()
                    .filter_map(|e| match e {
                        Value::String(s) => Some(json!({ "expr": s.trim() })),
                        Value::Object(o) => {
                            let expr = o
                                .get("expr")
                                .or_else(|| o.get("fn"))
                                .or_else(|| o.get("formula"))
                                .or_else(|| o.get("equation"))
                                .and_then(Value::as_str)?;
                            let mut fo = Map::new();
                            fo.insert("expr".into(), json!(expr.trim()));
                            if let Some(lbl) = o.get("label").and_then(Value::as_str) {
                                fo.insert("label".into(), json!(lbl.trim()));
                            }
                            Some(Value::Object(fo))
                        }
                        _ => None,
                    })
                    .take(8)
                    .collect();
                if !mapped.is_empty() {
                    out.insert("functions".into(), Value::Array(mapped));
                }
            } else if let Some(expr) = map
                .get("fn")
                .or_else(|| map.get("expr"))
                .or_else(|| map.get("equation"))
                .and_then(Value::as_str)
            {
                out.insert("functions".into(), json!([{ "expr": expr.trim() }]));
            }
            Value::Object(out)
        }
        "draw_math" => {
            let mut out = Map::new();
            for k in ["at", "fresh", "prefix", "replace", "say"] {
                if let Some(v) = map.get(k) {
                    out.insert(k.into(), v.clone());
                }
            }
            if let Some(steps) = map
                .get("steps")
                .or_else(|| map.get("lines"))
                .or_else(|| map.get("equations"))
                .and_then(Value::as_array)
            {
                let norm: Vec<Value> = steps
                    .iter()
                    .filter_map(|e| match e {
                        Value::String(s) => Some(json!({ "tex": s.trim() })),
                        Value::Object(o) => {
                            let tex = o
                                .get("tex")
                                .or_else(|| o.get("latex"))
                                .or_else(|| o.get("equation"))
                                .or_else(|| o.get("formula"))
                                .and_then(Value::as_str)?;
                            let mut so = Map::new();
                            so.insert("tex".into(), json!(tex.trim()));
                            if let Some(note) = o
                                .get("note")
                                .or_else(|| o.get("explanation"))
                                .and_then(Value::as_str)
                            {
                                so.insert("note".into(), json!(note.trim()));
                            }
                            Some(Value::Object(so))
                        }
                        _ => None,
                    })
                    .take(30)
                    .collect();
                if !norm.is_empty() {
                    out.insert("steps".into(), Value::Array(norm));
                }
            } else if let Some(tex) = map
                .get("latex")
                .or_else(|| map.get("tex"))
                .or_else(|| map.get("equation"))
                .and_then(Value::as_str)
            {
                out.insert("steps".into(), json!([{ "tex": tex.trim() }]));
            }
            Value::Object(out)
        }
        "draw_mermaid" => {
            let mut out = Map::new();
            for k in ["at", "block", "file", "fresh", "heading", "say", "source", "stripStyles"] {
                if let Some(v) = map.get(k) {
                    out.insert(k.into(), v.clone());
                }
            }
            if !out.contains_key("source")
                && let Some(src) = map
                    .get("code")
                    .or_else(|| map.get("diagram"))
                    .or_else(|| map.get("mermaid"))
                    .and_then(Value::as_str)
            {
                out.insert("source".into(), json!(src.trim()));
            }
            Value::Object(out)
        }
        _ => Value::Object(map),
    }
}

/// Converts any normalized Whiteboard tool call into a native `WhiteboardVisualCard` for our
/// pure-Rust GPU Whiteboard renderer.
pub fn visual_card_from_call(tool: &str, args: &Value) -> Option<WhiteboardVisualCard> {
    if tool == "open_board" || tool == "board_index" {
        return None;
    }
    let obj = args.as_object()?;
    let say: Vec<String> = obj
        .get("say")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    let title = obj
        .get("title")
        .or_else(|| obj.get("heading"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| tool.replace('_', " ").to_uppercase());
    let summary = obj
        .get("explain")
        .or_else(|| obj.get("text"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();

    let mut lines = Vec::new();
    let mut values = Vec::new();

    match tool {
        "draw_chart" => {
            let cats: Vec<String> = obj
                .get("categories")
                .or_else(|| obj.get("labels"))
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
                .unwrap_or_default();
            if let Some(first) = obj
                .get("series")
                .and_then(Value::as_array)
                .and_then(|s| s.first())
                .and_then(Value::as_object)
            {
                let nums = to_f64_vec(first.get("values"), 40);
                for (i, v) in nums.into_iter().enumerate() {
                    let lbl = cats.get(i).cloned().unwrap_or_else(|| format!("#{}", i + 1));
                    values.push((lbl, v as f32));
                }
            } else {
                let nums = to_f64_vec(obj.get("values"), 40);
                for (i, v) in nums.into_iter().enumerate() {
                    let lbl = cats.get(i).cloned().unwrap_or_else(|| format!("#{}", i + 1));
                    values.push((lbl, v as f32));
                }
            }
        }
        "draw_math" => {
            if let Some(steps) = obj.get("steps").and_then(Value::as_array) {
                for st in steps {
                    if let Some(so) = st.as_object() {
                        let tex = so.get("tex").and_then(Value::as_str).unwrap_or("");
                        let note = so.get("note").and_then(Value::as_str).unwrap_or("");
                        if note.is_empty() {
                            lines.push(tex.to_string());
                        } else {
                            lines.push(format!("{tex}  —  {note}"));
                        }
                    }
                }
            }
        }
        "draw_plot" => {
            if let Some(fns) = obj.get("functions").and_then(Value::as_array) {
                for f in fns {
                    if let Some(expr) = f.get("expr").and_then(Value::as_str) {
                        lines.push(format!("f(x) = {expr}"));
                    }
                }
            }
        }
        "draw_mermaid" => {
            if let Some(src) = obj.get("source").and_then(Value::as_str) {
                for l in src.lines().take(18) {
                    let t = l.trim();
                    if !t.is_empty() {
                        lines.push(t.to_string());
                    }
                }
            }
        }
        "write_answer" => {
            if let Some(txt) = obj
                .get("text")
                .or_else(|| obj.get("answer"))
                .and_then(Value::as_str)
            {
                lines.push(txt.trim().to_string());
            }
        }
        _ => {
            if !summary.is_empty() {
                lines.push(summary.clone());
            } else {
                lines.push(args.to_string().chars().take(180).collect());
            }
        }
    }

    Some(WhiteboardVisualCard {
        tool: tool.to_string(),
        title,
        summary,
        lines,
        values,
        say,
    })
}

fn extract_board_url_from_result(val: &Value) -> Option<String> {
    let scan_str = |s: &str| -> Option<String> {
        for tok in s.split_whitespace() {
            let clean = tok.trim_matches(|c: char| matches!(c, '"' | '\'' | '(' | ')' | ',' | ';'));
            if is_board_link(clean) {
                return Some(clean.to_string());
            }
        }
        None
    };
    match val {
        Value::String(s) => scan_str(s),
        Value::Object(m) => {
            for k in ["url", "board_url", "link", "href"] {
                if let Some(u) = m.get(k).and_then(Value::as_str).filter(|u| is_board_link(u)) {
                    return Some(u.to_string());
                }
            }
            for v in m.values() {
                if let Some(u) = extract_board_url_from_result(v) {
                    return Some(u);
                }
            }
            None
        }
        Value::Array(arr) => arr.iter().find_map(extract_board_url_from_result),
        _ => None,
    }
}

/// Calls `inmem`'s pooled HTTP Whiteboard proxy (`POST /v1/memory/tools/incord_call`).
pub fn call_whiteboard_http(tool: &str, args: &Value) -> Result<Value, String> {
    let clean = tool.trim().strip_prefix("whiteboard.").unwrap_or(tool.trim());
    if !valid_tool_name(clean) {
        return Err(format!("Invalid whiteboard tool name: {tool}"));
    }
    let url = engine_api::memory::tools_incord_call();
    let body = json!({
        "name": format!("whiteboard.{clean}"),
        "arguments": args,
    });
    let agent = client_with_timeout(30_000);
    let token = read_owner_token();
    let res = post_json(&agent, &url, body, token.as_deref())?;
    if res.get("isError").and_then(Value::as_bool) == Some(true)
        || res.get("ok").and_then(Value::as_bool) == Some(false)
    {
        let msg = res
            .get("error")
            .or_else(|| res.get("message"))
            .and_then(Value::as_str)
            .unwrap_or("Whiteboard tool rejected arguments");
        return Err(msg.to_string());
    }
    Ok(res)
}

/// Executes extracted ```` ```whiteboard ```` calls sequentially via `inmem` HTTP API AND captures
/// both any returned `wm=1` board tab URL and local GPU `WhiteboardVisualCard` previews.
pub fn run_whiteboard_calls(calls: &[WhiteboardToolCall]) -> WhiteboardRunResult {
    let mut out = WhiteboardRunResult::default();
    if calls.is_empty() {
        return out;
    }
    let mut queue = calls.to_vec();
    let has_open = queue.iter().any(|c| c.tool == "open_board");
    let has_draw = queue.iter().any(|c| {
        c.tool.starts_with("draw_")
            || matches!(c.tool.as_str(), "write_answer" | "edit_items" | "delete_items")
    });
    if !has_open && has_draw {
        queue.insert(
            0,
            WhiteboardToolCall {
                tool: "open_board".into(),
                args: json!({}),
            },
        );
    }

    let mut first_draw_pending = true;
    for call in queue {
        let is_draw = call.tool.starts_with("draw_");
        let norm_args = normalize_whiteboard_args(&call.tool, &call.args, is_draw && first_draw_pending);
        if is_draw {
            first_draw_pending = false;
        }
        if let Some(card) = visual_card_from_call(&call.tool, &norm_args) {
            out.visual_cards.push(card);
        }
        let qualified = format!("whiteboard.{}", call.tool);
        match call_whiteboard_http(&call.tool, &norm_args) {
            Ok(res) => {
                if out.board_url.is_none() {
                    out.board_url = extract_board_url_from_result(&res);
                }
                out.executed.push(qualified);
            }
            Err(err) => {
                out.failed.push((qualified, err));
            }
        }
    }
    out
}

/* ── Board Look (`boardLook.ts` 1:1) & Voice Mirror (`boardVoice.ts` 1:1) ── */

/// True when `url` is a local loopback Watchman Whiteboard link containing `#...wm=1`.
pub fn is_board_link(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    let is_local = lower.starts_with("http://127.0.0.1")
        || lower.starts_with("http://localhost")
        || lower.starts_with("https://127.0.0.1")
        || lower.starts_with("https://localhost");
    if !is_local {
        return false;
    }
    let Some((_, hash)) = url.split_once('#') else {
        return false;
    };
    hash.split('&').any(|pair| pair == "wm=1")
}

/// Appends Watchman's live `theme=dark|light&glass=1|0` parameters into a `wm=1` board hash.
pub fn with_board_look(url: &str, dark: bool, see_through: bool) -> String {
    if !is_board_link(url) {
        return url.to_string();
    }
    let Some((base, hash)) = url.split_once('#') else {
        return url.to_string();
    };
    let mut parts: Vec<String> = hash
        .split('&')
        .filter(|p| !p.is_empty() && !p.starts_with("theme=") && !p.starts_with("glass="))
        .map(String::from)
        .collect();
    parts.push(format!("theme={}", if dark { "dark" } else { "light" }));
    parts.push(format!("glass={}", if see_through { "1" } else { "0" }));
    format!("{base}#{}", parts.join("&"))
}

/// Extracts `(endpoint, token)` (`<origin>/api/voice`, `t`) from a `wm=1` board URL.
pub fn board_voice_target(url: &str) -> Option<(String, String)> {
    if !is_board_link(url) {
        return None;
    }
    let (before_hash, hash) = url.split_once('#')?;
    let token = hash
        .split('&')
        .find_map(|p| p.strip_prefix("t="))
        .filter(|t| !t.is_empty())?
        .to_string();
    let after_scheme = before_hash
        .find("://")
        .map(|i| i + 3)
        .unwrap_or(0);
    let origin_end = before_hash[after_scheme..]
        .find('/')
        .map(|i| after_scheme + i)
        .unwrap_or(before_hash.len());
    let origin = &before_hash[..origin_end];
    Some((format!("{origin}/api/voice"), token))
}

/// Mirrors live Hands-Free speech & subtitle state to an open Whiteboard's `/api/voice` endpoint.
pub fn post_board_voice(
    board_url: &str,
    speaking: bool,
    present: bool,
    text: &str,
    name: &str,
) -> bool {
    let Some((endpoint, token)) = board_voice_target(board_url) else {
        return false;
    };
    let body = json!({
        "speaking": speaking,
        "present": present,
        "text": text.trim().chars().take(VOICE_TEXT_MAX).collect::<String>(),
        "name": name.chars().take(40).collect::<String>(),
    });
    let agent = client_with_timeout(4_000);
    agent
        .post(&endpoint)
        .header("content-type", "application/json")
        .header("x-board-token", &token)
        .send_json(&body)
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whiteboard_detects_extracts_normalizes_and_styles_board_links() {
        assert!(should_auto_whiteboard("Draw a flowchart of OAuth2"));
        assert!(should_auto_whiteboard("Teach me the quadratic formula step by step"));
        assert!(!should_auto_whiteboard("hi"));
        assert!(!should_auto_whiteboard("fix typo in readme"));

        let reply = "Here is the flow.\n```whiteboard\n{\"tool\":\"draw_chart\",\"args\":{\"type\":\"bar\",\"labels\":[\"Q1\",\"Q2\"],\"datasets\":[{\"label\":\"Rev\",\"data\":[12,28]}]}}\n```\nAll done.";
        let (calls, clean) = extract_whiteboard_calls(reply);
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].tool, "draw_chart");
        assert!(!clean.contains("```whiteboard"));
        let norm = normalize_whiteboard_args(&calls[0].tool, &calls[0].args, true);
        assert_eq!(norm["kind"], "bar");
        assert_eq!(norm["fresh"], true);
        assert_eq!(norm["categories"], json!(["Q1", "Q2"]));

        let link = "http://127.0.0.1:4190/#wm=1&t=abc123";
        assert!(is_board_link(link));
        let styled = with_board_look(link, true, true);
        assert!(styled.contains("theme=dark") && styled.contains("glass=1"));
        assert_eq!(
            board_voice_target(&styled),
            Some(("http://127.0.0.1:4190/api/voice".into(), "abc123".into()))
        );
    }
}
