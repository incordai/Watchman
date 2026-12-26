//! Complete 1:1 port of Watchman's Material Icon Theme file, project-doc, and folder icon resolver
//! (`D:\Projects\watchman\src\features\files\ui\resolveFileIcon.ts` + `react-material-icon-theme`).
//!
//! Includes all 1,155 full-color Material Icon Theme SVGs, 2,109 file-name mappings,
//! 1,344 file-extension mappings (including compound extensions like `d.ts`, `test.tsx`, `tar.gz`),
//! 920 named folder mappings (both closed and `-open` variants), and Watchman's custom project
//! document icons (`PRD.md`, `ASSUMPTIONS.md`, `PROCESS.md`, `VERIFICATION.md`, `CONVENTIONS.md`,
//! `RUNBOOK.md`, `PROJECT.md`, `AGENTS.md`, `MEMORY.md`, `PLAN.md`, `DESIGN.md`, `GLOSSARY.md`,
//! `HANDOFF*.md`, `layout.toml`, `watch.toml`, `.incord`, etc.).

#![forbid(unsafe_code)]

use rune::Icon;

mod generated {
    include!(concat!(env!("OUT_DIR"), "/material_gen.rs"));
}

fn base_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

/// Exact Watchman `PROJECT_DOC_ICONS` + `OTHER_FILE_ICONS` + `handoff*.md` from `resolveFileIcon.ts`.
fn watchman_own_file_icon(lower_name: &str) -> Option<&'static str> {
    match lower_name {
        // Project docs (`docs/` and `.incord/`)
        "prd.md" => Some("rocket"),
        "assumptions.md" => Some("todo"),
        "process.md" => Some("pipeline"),
        "verification.md" => Some("verified"),
        "conventions.md" => Some("contributing"),
        "runbook.md" => Some("console"),
        "project.md" => Some("document"),
        "layout.toml" => Some("tree"),
        "watch.toml" => Some("search"),

        // Agent notes, memory, plans, designs, glossaries
        "agents.md" => Some("robot"),
        "memory.md" => Some("database"),
        "plan.md" => Some("roadmap"),
        "design.md" => Some("palette"),
        "glossary.md" => Some("bibliography"),

        // Environment & container settings
        ".env" => Some("tune"),
        ".dockerignore" => Some("docker"),

        // Engine-generated architecture/layout checks
        ".ls-lint.yml"
        | ".dependency-cruiser.json"
        | "eslint.boundaries.mjs"
        | ".importlinter" => Some("settings"),

        // Worktree include list
        ".worktreeinclude" => Some("git"),

        // Rust config files
        "rust-toolchain.toml" | "rustfmt.toml" | ".rustfmt.toml" | "clippy.toml" => Some("rust"),

        // Handoff notes: `HANDOFF.md`, `handoff-<topic>.md`, `handoff_<topic>.md`, `handoff.<topic>.md`
        s if s == "handoff.md"
            || (s.ends_with(".md")
                && (s.starts_with("handoff-")
                    || s.starts_with("handoff_")
                    || s.starts_with("handoff."))) =>
        {
            Some("email")
        }

        _ => None,
    }
}

/// Resolves the canonical Material Icon Theme icon key for any file name or path.
pub fn resolve_file_icon_name(file_name_or_path: &str) -> &'static str {
    let key = base_name(file_name_or_path).to_ascii_lowercase();
    if let Some(own) = watchman_own_file_icon(&key) {
        return own;
    }
    if let Some(exact) = generated::lookup_file_name(&key) {
        return exact;
    }

    // Compound extensions: e.g. `foo.d.ts` tries `d.ts`, then `ts`; leading dot is part of dotfile name.
    let mut parts = key.split('.');
    let first = parts.next().unwrap_or("");
    let rest: Vec<&str> = parts.collect();
    let start_idx = if first.is_empty() { 1 } else { 0 };
    if start_idx < rest.len() {
        for i in start_idx..rest.len() {
            let ext = rest[i..].join(".");
            if let Some(found) = generated::lookup_file_ext(&ext) {
                return found;
            }
        }
    }

    "file"
}

/// Resolves the canonical Material Icon Theme icon key for any folder name or path.
pub fn resolve_folder_icon_name(
    folder_name_or_path: &str,
    is_open: bool,
    is_root: bool,
) -> String {
    if is_root {
        return if is_open {
            "folder-root-open".into()
        } else {
            "folder-root".into()
        };
    }

    let key = base_name(folder_name_or_path).to_ascii_lowercase();
    let base = if key == ".incord" {
        "folder-config"
    } else {
        generated::lookup_folder_name(&key).unwrap_or("folder")
    };

    if is_open {
        let open_name = format!("{base}-open");
        if generated::lookup_material_svg(&open_name).is_some() {
            return open_name;
        }
    }
    base.to_string()
}

/// Resolves a file name or path to its full-color Material Icon Theme `rune::Icon`.
pub fn resolve_file_icon(file_name_or_path: &str) -> &'static Icon {
    let icon_name = resolve_file_icon_name(file_name_or_path);
    generated::lookup_material_svg(icon_name)
        .or_else(|| generated::lookup_material_svg("file"))
        .unwrap_or(&crate::FILE)
}

/// Resolves a folder name or path to its full-color Material Icon Theme `rune::Icon`
/// (with dedicated closed/open and root variants).
pub fn resolve_folder_icon(
    folder_name_or_path: &str,
    is_open: bool,
    is_root: bool,
) -> &'static Icon {
    let icon_name = resolve_folder_icon_name(folder_name_or_path, is_open, is_root);
    generated::lookup_material_svg(&icon_name)
        .or_else(|| {
            generated::lookup_material_svg(if is_open { "folder-open" } else { "folder" })
        })
        .unwrap_or(if is_open {
            &crate::FOLDER_OPEN
        } else {
            &crate::FOLDER
        })
}

/// Lookup any Material icon directly by name (e.g. `"pdf"`, `"rust"`, `"rocket"`).
pub fn material_icon_by_name(name: &str) -> Option<&'static Icon> {
    generated::lookup_material_svg(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_watchman_project_docs_and_common_files_and_folders() {
        // Watchman custom project docs
        assert_eq!(resolve_file_icon_name("docs/PRD.md"), "rocket");
        assert_eq!(resolve_file_icon_name("ASSUMPTIONS.md"), "todo");
        assert_eq!(resolve_file_icon_name("PROCESS.md"), "pipeline");
        assert_eq!(resolve_file_icon_name("VERIFICATION.md"), "verified");
        assert_eq!(resolve_file_icon_name("CONVENTIONS.md"), "contributing");
        assert_eq!(resolve_file_icon_name("RUNBOOK.md"), "console");
        assert_eq!(resolve_file_icon_name(".incord/PROJECT.md"), "document");
        assert_eq!(resolve_file_icon_name("layout.toml"), "tree");
        assert_eq!(resolve_file_icon_name("watch.toml"), "search");
        assert_eq!(resolve_file_icon_name("AGENTS.md"), "robot");
        assert_eq!(resolve_file_icon_name("MEMORY.md"), "database");
        assert_eq!(resolve_file_icon_name("PLAN.md"), "roadmap");
        assert_eq!(resolve_file_icon_name("DESIGN.md"), "palette");
        assert_eq!(resolve_file_icon_name("HANDOFF-auth.md"), "email");

        // Standard code, doc, media & config files
        assert_eq!(resolve_file_icon_name("README.md"), "readme");
        assert_eq!(resolve_file_icon_name("CHANGELOG.md"), "changelog");
        assert_eq!(resolve_file_icon_name("ARCHITECTURE.md"), "architecture");
        assert_eq!(resolve_file_icon_name("ROADMAP.md"), "roadmap");
        assert_eq!(resolve_file_icon_name("SECURITY.md"), "lock");
        assert_eq!(resolve_file_icon_name("LICENSE"), "license");
        assert_eq!(resolve_file_icon_name("report.pdf"), "pdf");
        assert_eq!(resolve_file_icon_name("spec.docx"), "word");
        assert_eq!(resolve_file_icon_name("budget.xlsx"), "table");
        assert_eq!(resolve_file_icon_name("src/main.rs"), "rust");
        assert_eq!(resolve_file_icon_name("Cargo.toml"), "toml");
        assert_eq!(resolve_file_icon_name("rustfmt.toml"), "rust");
        assert_eq!(resolve_file_icon_name("package.json"), "nodejs");
        assert_eq!(resolve_file_icon_name("index.tsx"), "react_ts");
        assert_eq!(resolve_file_icon_name("types.d.ts"), "typescript-def");
        assert_eq!(resolve_file_icon_name("app.py"), "python");
        assert_eq!(resolve_file_icon_name("Dockerfile"), "docker");
        assert_eq!(resolve_file_icon_name(".env"), "tune");

        // Named folders (closed & open) + root + `.incord`
        assert_eq!(resolve_folder_icon_name("src", false, false), "folder-src");
        assert_eq!(resolve_folder_icon_name("src", true, false), "folder-src-open");
        assert_eq!(resolve_folder_icon_name("docs", false, false), "folder-docs");
        assert_eq!(resolve_folder_icon_name(".incord", false, false), "folder-config");
        assert_eq!(resolve_folder_icon_name(".incord", true, false), "folder-config-open");
        assert_eq!(resolve_folder_icon_name("my-app", false, true), "folder-root");
        assert_eq!(resolve_folder_icon_name("my-app", true, true), "folder-root-open");
    }

    #[test]
    fn every_bundled_material_svg_has_valid_viewbox() {
        assert!(generated::ALL_MATERIAL_SVGS.len() > 1000);
        for (name, ic) in generated::ALL_MATERIAL_SVGS {
            assert!(
                ic.view_box().is_some(),
                "Material icon `{name}` has missing/invalid viewBox"
            );
        }
    }
}
