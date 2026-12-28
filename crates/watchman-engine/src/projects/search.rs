//! Full-text project content search (`ProjectSearch.tsx` 1:1) & GitHub PR / combined diff helpers.

#![deny(unsafe_code)]

// Standard library imports for bounded project search and git/gh subprocess helpers.
use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectSearchOptions {
    pub query: String,
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub use_regex: bool,
    pub include_glob: String,
    pub exclude_glob: String,
    pub max_matches: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectSearchMatch {
    pub rel_path: String,
    pub line: usize,
    pub col: usize,
    pub line_text: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitPrStatus {
    pub has_gh: bool,
    pub branch: String,
    pub default_branch: String,
    pub pr_number: Option<u64>,
    pub pr_url: Option<String>,
    pub pr_title: Option<String>,
    pub pr_state: Option<String>,
}

fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
    let t: Vec<char> = text.to_ascii_lowercase().chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_p, mut star_t) = (None, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_p = Some(pi);
            star_t = ti;
            pi += 1;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn matches_glob_list(list: &str, rel_path: &str) -> bool {
    let patterns: Vec<&str> = list
        .split([',', ';'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if patterns.is_empty() {
        return false;
    }
    patterns.iter().any(|pat| {
        let p = pat.trim_start_matches("./");
        glob_match(p, rel_path)
            || rel_path
                .rsplit('/')
                .next()
                .is_some_and(|name| glob_match(p, name))
            || (p.starts_with("**/") && glob_match(&p[3..], rel_path))
    })
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn find_wildcard_span(
    hay: &str,
    parts: &[&str],
    anchored_start: bool,
    anchored_end: bool,
) -> Option<(usize, usize)> {
    // Match `parts[0] .* parts[1] .* ... .* parts[k-1]` against `hay`.
    // Handle empty parts cleanly (e.g., `foo.*$` splits into `["foo", ""]`).
    if parts.is_empty() {
        return Some((0, 0));
    }
    let first = parts[0];
    let last = *parts.last().unwrap_or(&"");
    let end_limit = hay.len();

    // Find candidate start positions for `parts[0]`.
    let mut start_candidates: Vec<(usize, usize)> = Vec::new();
    if first.is_empty() {
        start_candidates.push((0, 0));
    } else if anchored_start {
        if hay.starts_with(first) {
            start_candidates.push((0, first.len()));
        }
    } else {
        let mut s = 0usize;
        while let Some(rel) = hay[s..].find(first) {
            let abs = s + rel;
            start_candidates.push((abs, abs + first.len()));
            let step = hay[abs..].chars().next().map_or(1, char::len_utf8);
            s = abs + step;
            if s > hay.len() {
                break;
            }
        }
    }

    for (match_start, mut pos) in start_candidates {
        if parts.len() == 1 {
            if !anchored_end || pos == end_limit {
                return Some((match_start, pos));
            }
            continue;
        }
        let mid = &parts[1..parts.len() - 1];
        let mut ok = true;
        for &p in mid {
            if p.is_empty() {
                continue;
            }
            if let Some(rel) = hay[pos..].find(p) {
                pos += rel + p.len();
            } else {
                ok = false;
                break;
            }
        }
        if !ok {
            continue;
        }
        if last.is_empty() {
            // Trailing `.*` consumes to end of line when anchored or greedy.
            return Some((match_start, end_limit));
        } else if anchored_end {
            if hay[pos..].ends_with(last) {
                return Some((match_start, end_limit));
            }
        } else if let Some(rel) = hay[pos..].find(last) {
            return Some((match_start, pos + rel + last.len()));
        }
    }
    None
}

fn find_regex_span(
    line: &str,
    opts: &ProjectSearchOptions,
    allow_start_anchor: bool,
) -> Option<(usize, usize)> {
    let q = opts.query.as_str();
    if q.is_empty() {
        return None;
    }
    let hay = if opts.case_sensitive {
        line.to_string()
    } else {
        line.to_ascii_lowercase()
    };
    let mut best: Option<(usize, usize)> = None;
    for alt in q.split('|').filter(|s| !s.is_empty()) {
        let (anchored_start, s1) = match alt.strip_prefix('^') {
            Some(r) => (true, r),
            None => (false, alt),
        };
        if anchored_start && !allow_start_anchor {
            continue;
        }
        let (anchored_end, core) = match s1.strip_suffix('$') {
            Some(r) => (true, r),
            None => (false, s1),
        };
        let needle = if opts.case_sensitive {
            core.to_string()
        } else {
            core.to_ascii_lowercase()
        };
        let span = if needle.contains(".*") {
            let parts: Vec<&str> = needle.split(".*").collect();
            find_wildcard_span(&hay, &parts, anchored_start, anchored_end)
        } else if anchored_start && anchored_end {
            (hay == needle).then_some((0, hay.len()))
        } else if anchored_start {
            hay.starts_with(&needle).then_some((0, needle.len()))
        } else if anchored_end {
            hay.ends_with(&needle)
                .then_some((hay.len().saturating_sub(needle.len()), hay.len()))
        } else {
            hay.find(&needle).map(|idx| (idx, idx + needle.len()))
        };
        if let Some((s, e)) = span
            && best.is_none_or(|(bs, _)| s < bs)
        {
            best = Some((s, e));
        }
    }
    best
}

fn find_match_col(line: &str, opts: &ProjectSearchOptions) -> Option<usize> {
    let q = opts.query.as_str();
    if q.is_empty() {
        return None;
    }
    if opts.use_regex {
        return find_regex_span(line, opts, true).map(|(s, _)| s + 1);
    }

    let hay = if opts.case_sensitive {
        line.to_string()
    } else {
        line.to_ascii_lowercase()
    };
    let needle = if opts.case_sensitive {
        q.to_string()
    } else {
        q.to_ascii_lowercase()
    };
    let mut start = 0usize;
    while let Some(rel) = hay[start..].find(&needle) {
        let abs = start + rel;
        let end = abs + needle.len();
        if !opts.whole_word {
            return Some(abs + 1);
        }
        let left_ok = abs == 0 || !is_word_byte(hay.as_bytes()[abs - 1]);
        let right_ok = end >= hay.len() || !is_word_byte(hay.as_bytes()[end]);
        if left_ok && right_ok {
            return Some(abs + 1);
        }
        let step = hay[abs..].chars().next().map_or(1, char::len_utf8);
        start = abs + step;
        if start >= hay.len() {
            break;
        }
    }
    None
}

/// Fail-loud resource caps for project content search so huge repos or log folders never hang.
/// Topic: project search
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchLimits {
    pub max_duration_ms: u64,
    pub max_file_bytes: u64,
    pub max_total_bytes: u64,
    pub max_entries: usize,
}

impl Default for SearchLimits {
    /// Returns conservative search caps (15s deadline, 8 MiB/file, 64 MiB read, 100k entries).
    /// Topic: project search
    fn default() -> Self {
        Self {
            max_duration_ms: 15_000,
            max_file_bytes: 8 * 1024 * 1024,
            max_total_bytes: 64 * 1024 * 1024,
            max_entries: 100_000,
        }
    }
}

/// Structured result returned by [`search_project_content_bounded`] with explicit limit telemetry.
/// Topic: project search
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectSearchOutcome {
    pub matches: Vec<ProjectSearchMatch>,
    pub entries_visited: usize,
    pub files_scanned: usize,
    pub bytes_read: u64,
    pub limit_hit: Option<String>,
}

/// Mutable budget state threaded through bounded directory recursion.
/// Topic: project search
struct SearchBudget {
    started: Instant,
    limits: SearchLimits,
    entries_visited: usize,
    files_scanned: usize,
    bytes_read: u64,
    limit_hit: Option<String>,
}

impl SearchBudget {
    /// Checks wall-clock, entry-count, and total-byte ceilings and records an explicit reason on hit.
    /// Topic: project search
    fn check(&mut self) -> bool {
        if self.limit_hit.is_some() {
            return false;
        }
        if self.started.elapsed() >= Duration::from_millis(self.limits.max_duration_ms) {
            self.limit_hit = Some(format!(
                "search deadline exceeded ({} ms); narrow include_glob or query",
                self.limits.max_duration_ms
            ));
            return false;
        }
        if self.entries_visited >= self.limits.max_entries {
            self.limit_hit = Some(format!(
                "search entry limit reached ({} entries); narrow include_glob",
                self.limits.max_entries
            ));
            return false;
        }
        if self.bytes_read >= self.limits.max_total_bytes {
            self.limit_hit = Some(format!(
                "search byte cap reached ({} MiB read); narrow include_glob",
                self.limits.max_total_bytes / (1024 * 1024)
            ));
            return false;
        }
        true
    }
}

/// Recursively walks `dir` while enforcing [`SearchBudget`] caps and skipping heavy/internal dirs.
/// Topic: project search
fn walk_and_search(
    root: &Path,
    dir: &Path,
    opts: &ProjectSearchOptions,
    max_matches: usize,
    budget: &mut SearchBudget,
    out: &mut Vec<ProjectSearchMatch>,
) {
    if out.len() >= max_matches || !budget.check() {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        if out.len() >= max_matches || !budget.check() {
            return;
        }
        budget.entries_visited = budget.entries_visited.saturating_add(1);
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if path.is_dir() {
            // Skip VCS, build caches, local `.incord/` metadata, and dependency dirs pre-descent.
            if matches!(
                name,
                ".git"
                    | ".incord"
                    | "node_modules"
                    | "target"
                    | ".next"
                    | "dist"
                    | "build"
                    | ".venv"
                    | "__pycache__"
            ) {
                continue;
            }
            walk_and_search(root, &path, opts, max_matches, budget, out);
            continue;
        }
        if name.ends_with(".log") {
            continue;
        }
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        if meta.len() > budget.limits.max_file_bytes {
            continue;
        }
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        if !opts.include_glob.trim().is_empty() && !matches_glob_list(&opts.include_glob, &rel) {
            continue;
        }
        if !opts.exclude_glob.trim().is_empty() && matches_glob_list(&opts.exclude_glob, &rel) {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        budget.files_scanned = budget.files_scanned.saturating_add(1);
        budget.bytes_read = budget.bytes_read.saturating_add(bytes.len() as u64);
        if bytes.iter().take(1024).any(|&b| b == 0) {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        for (idx, line) in text.lines().enumerate() {
            if let Some(col) = find_match_col(line, opts) {
                let clipped: String = line.trim().chars().take(160).collect();
                out.push(ProjectSearchMatch {
                    rel_path: rel.clone(),
                    line: idx + 1,
                    col,
                    line_text: clipped,
                });
                if out.len() >= max_matches {
                    return;
                }
            }
        }
    }
}

/// Bounded full-text content search returning matches alongside explicit fail-loud `SearchLimits` telemetry.
/// Topic: project search
pub fn search_project_content_bounded(
    cwd: &str,
    opts: &ProjectSearchOptions,
    limits: SearchLimits,
) -> Result<ProjectSearchOutcome, String> {
    let root = Path::new(cwd);
    if !root.is_dir() {
        return Err(format!("Project folder `{cwd}` does not exist."));
    }
    if opts.query.trim().is_empty() {
        return Ok(ProjectSearchOutcome::default());
    }
    let cap = if opts.max_matches == 0 {
        250
    } else {
        opts.max_matches.min(1000)
    };
    let mut budget = SearchBudget {
        started: Instant::now(),
        limits,
        entries_visited: 0,
        files_scanned: 0,
        bytes_read: 0,
        limit_hit: None,
    };
    let mut out = Vec::new();
    walk_and_search(root, root, opts, cap, &mut budget, &mut out);
    Ok(ProjectSearchOutcome {
        matches: out,
        entries_visited: budget.entries_visited,
        files_scanned: budget.files_scanned,
        bytes_read: budget.bytes_read,
        limit_hit: budget.limit_hit,
    })
}

/// Full-text content search across a project directory (`ProjectSearch.tsx` 1:1).
/// Topic: project search
pub fn search_project_content(
    cwd: &str,
    opts: &ProjectSearchOptions,
) -> Result<Vec<ProjectSearchMatch>, String> {
    Ok(search_project_content_bounded(cwd, opts, SearchLimits::default())?.matches)
}

/// Inspects current branch, default branch, and GitHub PR status via `git` & `gh` CLI.
pub fn git_pr_status(cwd: &str) -> GitPrStatus {
    let mut st = GitPrStatus::default();
    if !Path::new(cwd).is_dir() {
        return st;
    }
    let mut br_cmd = Command::new("git");
    br_cmd
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .current_dir(cwd)
        .stdin(Stdio::null());
    hide_window(&mut br_cmd);
    if let Ok(o) = br_cmd.output()
        && o.status.success()
    {
        st.branch = String::from_utf8_lossy(&o.stdout).trim().to_string();
    }
    let mut def_cmd = Command::new("git");
    def_cmd
        .args(["symbolic-ref", "refs/remotes/origin/HEAD"])
        .current_dir(cwd)
        .stdin(Stdio::null());
    hide_window(&mut def_cmd);
    if let Ok(o) = def_cmd.output()
        && o.status.success()
    {
        let raw = String::from_utf8_lossy(&o.stdout).trim().to_string();
        st.default_branch = raw
            .rsplit('/')
            .next()
            .unwrap_or("main")
            .to_string();
    } else {
        st.default_branch = "main".into();
    }
    let mut gh = Command::new("gh");
    gh.args(["pr", "view", "--json", "number,url,title,state"])
        .current_dir(cwd)
        .stdin(Stdio::null());
    hide_window(&mut gh);
    if let Ok(o) = gh.output() {
        st.has_gh = true;
        if o.status.success()
            && let Ok(v) = serde_json::from_slice::<Value>(&o.stdout)
        {
            st.pr_number = v.get("number").and_then(Value::as_u64);
            st.pr_url = v.get("url").and_then(Value::as_str).map(String::from);
            st.pr_title = v.get("title").and_then(Value::as_str).map(String::from);
            st.pr_state = v.get("state").and_then(Value::as_str).map(String::from);
        }
    }
    st
}

/// Creates a GitHub Pull Request via `gh pr create` and returns the created PR URL.
pub fn git_create_pr(cwd: &str, title: &str, body: &str, draft: bool) -> Result<String, String> {
    let mut cmd = Command::new("gh");
    cmd.args(["pr", "create", "--title", title.trim(), "--body", body.trim()])
        .current_dir(cwd)
        .stdin(Stdio::null());
    if draft {
        cmd.arg("--draft");
    }
    hide_window(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("Failed to run `gh pr create` (install GitHub CLI): {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "gh pr create failed".into()
        } else {
            err
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectReplaceReport {
    pub files_changed: usize,
    pub replacements: usize,
    pub touched_files: Vec<String>,
}

fn replace_in_line_literal(
    line: &str,
    query: &str,
    replacement: &str,
    case_sensitive: bool,
    whole_word: bool,
) -> (String, usize) {
    if query.is_empty() {
        return (line.to_string(), 0);
    }
    let hay_cmp = if case_sensitive {
        line.to_string()
    } else {
        line.to_ascii_lowercase()
    };
    let needle_cmp = if case_sensitive {
        query.to_string()
    } else {
        query.to_ascii_lowercase()
    };
    if hay_cmp.len() != line.len() {
        // Fallback for non-ASCII case folding length changes: exact match only.
        if !case_sensitive {
            return (line.to_string(), 0);
        }
    }
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len());
    let mut pos = 0usize;
    let mut count = 0usize;
    while pos <= hay_cmp.len() {
        let Some(rel) = hay_cmp[pos..].find(&needle_cmp) else {
            out.push_str(&line[pos..]);
            break;
        };
        let abs = pos + rel;
        let end = abs + needle_cmp.len();
        let word_ok = if whole_word {
            let before_ok = abs == 0 || !is_word_byte(bytes[abs - 1]);
            let after_ok = end >= bytes.len() || !is_word_byte(bytes[end]);
            before_ok && after_ok
        } else {
            true
        };
        if word_ok {
            out.push_str(&line[pos..abs]);
            out.push_str(replacement);
            pos = end;
            count += 1;
        } else {
            let step = line[abs..].chars().next().map_or(1, char::len_utf8);
            out.push_str(&line[pos..abs + step]);
            pos = abs + step;
        }
    }
    (out, count)
}

fn replace_in_line_regex(
    line: &str,
    opts: &ProjectSearchOptions,
    replacement: &str,
) -> (String, usize) {
    if opts.query.is_empty() {
        return (line.to_string(), 0);
    }
    let mut out = String::with_capacity(line.len());
    let mut pos = 0usize;
    let mut count = 0usize;
    loop {
        let slice = &line[pos..];
        let Some((rel_s, rel_e)) = find_regex_span(slice, opts, pos == 0) else {
            out.push_str(slice);
            break;
        };
        out.push_str(&slice[..rel_s]);
        out.push_str(replacement);
        count += 1;
        if rel_e == rel_s {
            if pos + rel_e >= line.len() {
                break;
            }
            let step = line[pos + rel_e..]
                .chars()
                .next()
                .map_or(1, char::len_utf8);
            out.push_str(&line[pos + rel_e..pos + rel_e + step]);
            pos += rel_e + step;
        } else {
            pos += rel_e;
            if pos >= line.len() {
                break;
            }
        }
    }
    (out, count)
}

fn walk_candidate_files(
    root: &Path,
    dir: &Path,
    opts: &ProjectSearchOptions,
    out: &mut Vec<String>,
) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if path.is_dir() {
            if matches!(
                name,
                ".git" | "node_modules" | "target" | ".next" | "dist" | "build" | ".venv" | "__pycache__"
            ) {
                continue;
            }
            walk_candidate_files(root, &path, opts, out);
            continue;
        }
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        if meta.len() > 512 * 1024 {
            continue;
        }
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        if !opts.include_glob.trim().is_empty() && !matches_glob_list(&opts.include_glob, &rel) {
            continue;
        }
        if !opts.exclude_glob.trim().is_empty() && matches_glob_list(&opts.exclude_glob, &rel) {
            continue;
        }
        out.push(rel);
    }
}

/// Project-wide Search & Replace (`GAP-P1-07`) honoring case-sensitivity, whole-word, regex, and include/exclude globs without a 1,000-match cap.
pub fn replace_in_project_files(
    cwd: &str,
    opts: &ProjectSearchOptions,
    replacement: &str,
) -> Result<ProjectReplaceReport, String> {
    let root = Path::new(cwd);
    if !root.is_dir() {
        return Err(format!("Project folder `{cwd}` does not exist."));
    }
    if opts.query.is_empty() {
        return Ok(ProjectReplaceReport::default());
    }
    let mut candidate_files: Vec<String> = Vec::new();
    walk_candidate_files(root, root, opts, &mut candidate_files);
    let mut report = ProjectReplaceReport::default();
    for rel in candidate_files {
        let path = root.join(&rel);
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        if bytes.iter().take(1024).any(|&b| b == 0) {
            continue;
        }
        let Ok(raw) = String::from_utf8(bytes) else {
            continue;
        };
        let trailing_nl = raw.ends_with('\n');
        let crlf = raw.contains("\r\n");
        let mut file_reps = 0usize;
        let mut new_lines = Vec::new();
        for line in raw.lines() {
            let (replaced, n) = if opts.use_regex {
                replace_in_line_regex(line, opts, replacement)
            } else {
                replace_in_line_literal(
                    line,
                    &opts.query,
                    replacement,
                    opts.case_sensitive,
                    opts.whole_word,
                )
            };
            file_reps += n;
            new_lines.push(replaced);
        }
        if file_reps > 0 {
            let sep = if crlf { "\r\n" } else { "\n" };
            let mut next = new_lines.join(sep);
            if trailing_nl {
                next.push_str(sep);
            }
            fs::write(&path, next).map_err(|e| format!("Failed writing `{rel}`: {e}"))?;
            report.files_changed += 1;
            report.replacements += file_reps;
            report.touched_files.push(rel);
        }
    }
    Ok(report)
}

/// Stages a single unified diff hunk patch into the Git index (`git apply --cached --unidiff-zero`).
pub fn git_stage_hunk(cwd: &str, patch: &str) -> Result<(), String> {
    apply_git_patch(cwd, patch, &["apply", "--cached", "--unidiff-zero", "-"])
}

/// Reverts a single unified diff hunk patch from the working tree (`git apply -R --unidiff-zero`).
pub fn git_revert_hunk(cwd: &str, patch: &str) -> Result<(), String> {
    apply_git_patch(cwd, patch, &["apply", "-R", "--unidiff-zero", "-"])
}

fn apply_git_patch(cwd: &str, patch: &str, args: &[&str]) -> Result<(), String> {
    if patch.trim().is_empty() {
        return Err("Patch text is empty.".into());
    }
    let mut cmd = Command::new("git");
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(&mut cmd);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn git apply: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        use std::io::Write;
        stdin
            .write_all(patch.as_bytes())
            .map_err(|e| format!("Failed writing patch to git apply: {e}"))?;
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("git apply failed: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "git apply rejected hunk".into()
        } else {
            err
        });
    }
    Ok(())
}

/// One recently modified project file returned by [`collect_recent_project_files`].
///
/// Topic: project search
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecentProjectFile {
    pub rel_path: String,
    pub modified_unix_secs: u64,
    pub size_bytes: u64,
}

/// Collects project files sorted newest-first by modification time, capped at a bounded pool
/// (`max_entries.clamp(1, 20_000)`) while skipping VCS/build/internal folders so fast file
/// pickers stay responsive on large workspaces.
///
/// Topic: project search
pub fn collect_recent_project_files(
    root: &str,
    max_entries: usize,
) -> Result<Vec<RecentProjectFile>, String> {
    let root_path = Path::new(root);
    if !root_path.is_dir() {
        return Err(format!("Project folder does not exist: `{root}`"));
    }
    let cap = max_entries.clamp(1, 20_000);
    let mut stack = vec![root_path.to_path_buf()];
    let mut collected = Vec::new();
    while let Some(dir) = stack.pop() {
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                if matches!(
                    name.as_str(),
                    ".git" | ".incord" | "target" | "node_modules" | "dist" | "build" | ".venv"
                ) {
                    continue;
                }
                stack.push(path);
                continue;
            }
            if !ft.is_file() {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let modified_unix_secs = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let rel = path
                .strip_prefix(root_path)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            collected.push(RecentProjectFile {
                rel_path: rel,
                modified_unix_secs,
                size_bytes: meta.len(),
            });
            if collected.len() >= cap {
                break;
            }
        }
        if collected.len() >= cap {
            break;
        }
    }
    collected.sort_by(|a, b| {
        b.modified_unix_secs
            .cmp(&a.modified_unix_secs)
            .then_with(|| a.rel_path.cmp(&b.rel_path))
    });
    Ok(collected)
}

/// Deterministic benchmark/regression metric written to `scores.jsonl`.
///
/// Topic: project search
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BenchScoreEntry {
    pub ts_unix_ms: i64,
    pub metric: String,
    pub value: f64,
    pub unit: String,
    pub passed: bool,
}

/// Appends one deterministic benchmark measurement line to a JSONL score log.
///
/// Topic: project search
pub fn append_bench_score_jsonl(path: &Path, entry: &BenchScoreEntry) -> Result<(), String> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create score dir failed: {e}"))?;
    }
    let line = serde_json::to_string(entry).map_err(|e| format!("serialize score failed: {e}"))?;
    let mut f = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| format!("open score log failed: {e}"))?;
    writeln!(f, "{line}").map_err(|e| format!("write score log failed: {e}"))
}

/// Returns combined unified diff for all staged or unstaged files (`Open All Changes`).
pub fn git_all_changes_diff(cwd: &str, staged: bool) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.arg("diff");
    if staged {
        cmd.arg("--cached");
    }
    cmd.current_dir(cwd).stdin(Stdio::null());
    hide_window(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("Failed to run git diff: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_content_with_case_whole_word_regex_and_globs() {
        let tmp = std::env::temp_dir().join(format!("wm-search-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join("src")).unwrap();
        fs::write(tmp.join("src/main.rs"), "fn alpha_beta() {}\nfn beta() {}\n").unwrap();
        fs::write(tmp.join("README.md"), "Beta guide\n").unwrap();

        let hits = search_project_content(
            tmp.to_str().unwrap(),
            &ProjectSearchOptions {
                query: "beta".into(),
                case_sensitive: true,
                whole_word: true,
                use_regex: false,
                include_glob: "*.rs".into(),
                exclude_glob: String::new(),
                max_matches: 50,
            },
        )
        .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].rel_path, "src/main.rs");
        assert_eq!(hits[0].line, 2);

        let rep = replace_in_project_files(
            tmp.to_str().unwrap(),
            &ProjectSearchOptions {
                query: "beta".into(),
                case_sensitive: true,
                whole_word: true,
                use_regex: false,
                include_glob: "*.rs".into(),
                exclude_glob: String::new(),
                max_matches: 50,
            },
            "gamma",
        )
        .unwrap();
        assert_eq!(rep.files_changed, 1);
        assert_eq!(rep.replacements, 1);
        let updated = fs::read_to_string(tmp.join("src/main.rs")).unwrap();
        assert_eq!(updated, "fn alpha_beta() {}\nfn gamma() {}\n");

        // Regression: UTF-8 multi-byte whole_word must not panic on non-boundary advance
        assert_eq!(
            find_match_col(
                "aé é",
                &ProjectSearchOptions {
                    query: "é".into(),
                    case_sensitive: true,
                    whole_word: true,
                    use_regex: false,
                    ..Default::default()
                },
            ),
            Some(5)
        );
        let (utf8_rep, utf8_n) = replace_in_line_literal("aé é", "é", "e", true, true);
        assert_eq!(utf8_n, 1);
        assert_eq!(utf8_rep, "aé e");

        // Regression: regex `foo.*$` and `a.*b$` and regex project replace
        assert_eq!(
            find_match_col(
                "foo bar",
                &ProjectSearchOptions {
                    query: "foo.*$".into(),
                    use_regex: true,
                    ..Default::default()
                },
            ),
            Some(1)
        );
        assert_eq!(
            find_match_col(
                "a b b",
                &ProjectSearchOptions {
                    query: "a.*b$".into(),
                    use_regex: true,
                    ..Default::default()
                },
            ),
            Some(1)
        );
        let rep_rx = replace_in_project_files(
            tmp.to_str().unwrap(),
            &ProjectSearchOptions {
                query: "alpha_beta|gamma".into(),
                case_sensitive: true,
                whole_word: false,
                use_regex: true,
                include_glob: "*.rs".into(),
                exclude_glob: String::new(),
                max_matches: 50,
            },
            "delta",
        )
        .unwrap();
        assert_eq!(rep_rx.replacements, 2);
        assert_eq!(
            fs::read_to_string(tmp.join("src/main.rs")).unwrap(),
            "fn delta() {}\nfn delta() {}\n"
        );
        // Regression: `.*` does not double-replace empty trailing slice; `^a|b` replaces all `b`
        assert_eq!(
            replace_in_line_regex(
                "foo",
                &ProjectSearchOptions { query: ".*".into(), use_regex: true, ..Default::default() },
                "X"
            ),
            ("X".into(), 1)
        );
        assert_eq!(
            replace_in_line_regex(
                "x b b",
                &ProjectSearchOptions { query: "^a|b".into(), use_regex: true, ..Default::default() },
                "Z"
            ),
            ("x Z Z".into(), 2)
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    /// Verifies fail-loud `SearchLimits` telemetry and pre-descent skipping of `.incord/` and `.log`.
    /// Topic: tests
    #[test]
    fn bounded_search_skips_incord_and_reports_limit_hit() {
        let tmp = std::env::temp_dir().join(format!("wm-search-lim-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join(".incord")).unwrap();
        fs::create_dir_all(tmp.join("src")).unwrap();
        fs::write(tmp.join(".incord/internal.txt"), "needle\n").unwrap();
        fs::write(tmp.join("debug.log"), "needle\n").unwrap();
        fs::write(tmp.join("src/a.rs"), "const A: &str = \"needle\";\n").unwrap();
        fs::write(tmp.join("src/b.rs"), "const B: &str = \"needle\";\n").unwrap();

        let clean = search_project_content_bounded(
            tmp.to_str().unwrap(),
            &ProjectSearchOptions { query: "needle".into(), ..Default::default() },
            SearchLimits::default(),
        )
        .unwrap();
        assert_eq!(clean.matches.len(), 2);
        assert!(clean.limit_hit.is_none());

        let capped = search_project_content_bounded(
            tmp.to_str().unwrap(),
            &ProjectSearchOptions { query: "needle".into(), ..Default::default() },
            SearchLimits { max_entries: 1, ..Default::default() },
        )
        .unwrap();
        assert!(capped.limit_hit.as_deref().is_some_and(|m| m.contains("entry limit")));
        let _ = fs::remove_dir_all(&tmp);
    }

    /// Verifies recency-weighted project file collection skips build/internal directories
    /// and deterministic benchmark score JSONL logging appends valid records.
    ///
    /// Topic: tests
    #[test]
    fn recent_project_files_skips_build_dirs_and_logs_scores_jsonl() {
        let tmp = std::env::temp_dir().join(format!("wm-recent-files-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join("src")).unwrap();
        fs::create_dir_all(tmp.join("target")).unwrap();
        fs::create_dir_all(tmp.join(".incord")).unwrap();
        fs::write(tmp.join("src/a.rs"), "fn a() {}\n").unwrap();
        fs::write(tmp.join("target/ignored.rs"), "fn ign() {}\n").unwrap();
        fs::write(tmp.join(".incord/ignored.md"), "internal\n").unwrap();

        let files = collect_recent_project_files(tmp.to_str().unwrap(), 100).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].rel_path, "src/a.rs");

        let score_path = tmp.join("scores.jsonl");
        let entry = BenchScoreEntry {
            ts_unix_ms: 1_735_000_000_000,
            metric: "mermaid_layout_ms".into(),
            value: 0.42,
            unit: "ms".into(),
            passed: true,
        };
        append_bench_score_jsonl(&score_path, &entry).unwrap();
        let line = fs::read_to_string(&score_path).unwrap();
        let parsed: BenchScoreEntry = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(parsed, entry);
        let _ = fs::remove_dir_all(&tmp);
    }
}
