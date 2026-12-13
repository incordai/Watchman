// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! A PROJECT'S SECRETS ARE USED, NEVER SEEN (the owner, 2026-11-23): a key hidden by the tool is gone from the code, which
//! reads it from the environment; a command Watchman starts in the project gets it there; and no answer an agent can get
//! holds the value. The store is an in-memory one; the project is a real git repository in a temporary folder.

use super::*;

const KEY: &str = "sk-live-4f9a8b7c6d5e4f3a2b1c9d8e";

/// A fresh folder of its own under the OS temp dir, removed when dropped.
struct Folder(std::path::PathBuf);

impl Folder {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "watchman-secrets-{name}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn git(dir: &std::path::Path, args: &[&str]) {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["-c", "user.name=Test", "-c", "user.email=test@localhost"])
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// An imported project with a key hard-coded in a committed config file.
fn project() -> Folder {
    let folder = Folder::new("project");
    let root = &folder.0;
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(
        root.join("src/config.js"),
        format!("const API_KEY = \"{KEY}\";\nmodule.exports = {{ API_KEY }};\n"),
    )
    .unwrap();
    git(root, &["init", "-q", "-b", "main"]);
    git(root, &["add", "-A"]);
    git(root, &["commit", "-q", "-m", "imported"]);
    folder
}

/// Every text an agent can be handed about the project's secrets, joined: the tool's answer, the list, the index file, the
/// code, the example file and the ignore file.
fn everything(root: &std::path::Path, answers: &[String]) -> String {
    let read = |p: &str| std::fs::read_to_string(root.join(p)).unwrap_or_default();
    [
        answers.join("\n"),
        read("src/config.js"),
        read(".env.example"),
        read(".gitignore"),
        read(INDEX_FILE),
    ]
    .join("\n")
}

/// THE WHOLE TOOL ON AN IMPORTED PROJECT: `secret.hide` moves the key into the store, the code reads `process.env.API_KEY`,
/// `.env.example` names it with no value, `.gitignore` holds the env files, the key is said to be in git history (rotate
/// it); `secret.list` names it; and the value is in no answer, file or list. Fails if the value is left anywhere an agent
/// reads, or the code does not read the environment.
#[test]
fn a_hidden_key_is_gone_from_the_code_and_in_no_answer() {
    let folder = project();
    let root = &folder.0;
    let store = MemoryStore::default();
    let hidden = hide(&store, root, "src/config.js", 1).expect("the key is hidden");
    assert_eq!(
        (hidden.name.as_str(), hidden.kind.as_str(), hidden.rotate),
        ("API_KEY", "api_key", true),
        "{hidden:?}"
    );
    let code = std::fs::read_to_string(root.join("src/config.js")).unwrap();
    assert!(
        code.starts_with("const API_KEY = process.env.API_KEY;"),
        "{code}"
    );
    assert!(std::fs::read_to_string(root.join(".env.example"))
        .unwrap()
        .lines()
        .any(|l| l == "API_KEY="));
    let ignore = std::fs::read_to_string(root.join(".gitignore")).unwrap();
    assert!(
        ignore.lines().any(|l| l == ".env") && ignore.lines().any(|l| l == ".env.local"),
        "{ignore}"
    );
    assert_eq!(
        store.get(root, "API_KEY").unwrap().as_deref(),
        Some(KEY),
        "the store holds the value"
    );

    let listed = list(root);
    assert_eq!(
        listed
            .iter()
            .map(|s| (s.name.as_str(), s.kind.as_str()))
            .collect::<Vec<_>>(),
        [("API_KEY", "api_key")]
    );
    let answers = [
        serde_json::to_string(&hidden).unwrap(),
        serde_json::to_string(&listed).unwrap(),
    ];
    let all = everything(root, &answers);
    assert!(
        !all.contains(KEY) && !all.contains("sk-live"),
        "the value is where an agent reads: {all}"
    );

    // Hiding again finds nothing to hide on that line, and says so.
    assert!(
        hide(&store, root, "src/config.js", 1)
            .unwrap_err()
            .contains("no secret"),
        "the line holds no value now"
    );
}

/// A COMMAND WATCHMAN STARTS IN THE PROJECT GETS THE SECRET IN ITS ENVIRONMENT, by name, and what it prints is redacted for
/// the value before anyone sees it. Fails if the command does not get it, or the value reaches the output an agent reads.
#[test]
fn a_command_in_the_project_gets_the_secret_and_its_output_is_redacted() {
    let folder = project();
    let root = &folder.0;
    let store = MemoryStore::default();
    hide(&store, root, "src/config.js", 1).unwrap();
    let mut cmd = if cfg!(windows) {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "echo %API_KEY%"]);
        c
    } else {
        let mut c = std::process::Command::new("sh");
        c.args(["-c", "echo \"$API_KEY\""]);
        c
    };
    cmd.current_dir(root);
    inject(&store, &mut cmd, root);
    let out = cmd.output().unwrap();
    let printed = String::from_utf8_lossy(&out.stdout).to_string();
    assert!(
        printed.contains(KEY),
        "the command got the secret in its environment: {printed}"
    );
    let seen = redact(&store, root, &printed);
    assert!(
        !seen.contains(KEY) && seen.contains("[secret:API_KEY]"),
        "{seen}"
    );
}

/// EACH STACK READS THE ENVIRONMENT ITS OWN WAY, and a file that cannot is refused, never half-rewritten: the line keeps its
/// value and the owner decides. Fails if a stack's line is wrong, a refused line is changed, or a value is too short to hide.
#[test]
fn each_stack_reads_the_environment_its_own_way() {
    let cases = [
        (
            "app.ts",
            "export const apiKey = 'abc123def456';",
            "export const apiKey = process.env.API_KEY;",
            "API_KEY",
        ),
        (
            "client.ts",
            "const apiKey: string = \"abc123def456\";",
            "const apiKey: string = process.env.API_KEY;",
            "API_KEY",
        ),
        (
            "settings.py",
            "DB_PASSWORD = \"hunter2hunter2\"",
            "DB_PASSWORD = os.environ[\"DB_PASSWORD\"]",
            "DB_PASSWORD",
        ),
        (
            "config.rb",
            "API_TOKEN = 'tok_123456789'",
            "API_TOKEN = ENV[\"API_TOKEN\"]",
            "API_TOKEN",
        ),
        (
            "index.php",
            "$client_secret = \"cs_live_abcdef\";",
            "$client_secret = getenv('CLIENT_SECRET');",
            "CLIENT_SECRET",
        ),
        (
            "deploy.sh",
            "export DEPLOY_TOKEN=abc123def456",
            "export DEPLOY_TOKEN=\"${DEPLOY_TOKEN}\"",
            "DEPLOY_TOKEN",
        ),
    ];
    for (file, line, want, name) in cases {
        let got = rewrite(file, line).unwrap_or_else(|e| panic!("{file}: {e}"));
        assert_eq!(
            (got.line.as_str(), got.name.as_str()),
            (want, name),
            "{file}"
        );
        assert!(
            !got.line.contains(&got.value),
            "{file}: the value is left in the line"
        );
    }
    assert!(
        rewrite("settings.yaml", "api_key: abc123def456").is_err(),
        "a file that cannot read the environment is refused"
    );
    assert!(
        rewrite("app.js", "const token = 'abc';").is_err(),
        "a value too short to be a secret is not one"
    );
    assert_eq!(
        rewrite(".env", "DB_PASSWORD=hunter2hunter2").unwrap().line,
        "",
        "an env file's line is moved out whole"
    );
    assert_eq!(secret_name("apiKey"), "API_KEY");
    assert_eq!(secret_name("client_secret"), "CLIENT_SECRET");
}

/// THE BASELINE HIDES WHAT THE SCAN FOUND BEFORE IT COMMITS (the owner, 2026-11-23: a secret is a fix, never a block): two
/// secrets of one Python file are both hidden, `import os` added once and every line still right; a line in a file that
/// cannot read the environment is left, said, and unchanged. Fails if a line number goes stale, a value stays in the code,
/// or a left line is touched.
#[test]
fn the_baseline_hides_every_found_line_and_leaves_what_it_cannot() {
    let folder = Folder::new("baseline");
    let root = &folder.0;
    std::fs::write(root.join("settings.py"), "DEBUG = True\nDB_PASSWORD = \"hunter2hunter2\"\nNAME = \"shop\"\nAPI_TOKEN = 'tok_123456789'\n").unwrap();
    std::fs::write(root.join("app.yaml"), "api_key: abc123def456\n").unwrap();
    git(root, &["init", "-q", "-b", "main"]);
    let found =
        [("settings.py", 2), ("settings.py", 4), ("app.yaml", 1)].map(|(file, line)| FoundLine {
            file: file.into(),
            line,
            name: None,
            left: None,
        });
    let store = MemoryStore::default();
    let done = hide_found(&store, root, &found);
    let named: Vec<(&str, usize, Option<&str>)> = done
        .iter()
        .map(|f| (f.file.as_str(), f.line, f.name.as_deref()))
        .collect();
    assert_eq!(
        named,
        [
            ("app.yaml", 1, None),
            ("settings.py", 4, Some("API_TOKEN")),
            ("settings.py", 2, Some("DB_PASSWORD"))
        ]
    );
    assert!(
        done[0]
            .left
            .as_deref()
            .is_some_and(|why| why.contains("cannot read the environment")),
        "{done:?}"
    );
    let py = std::fs::read_to_string(root.join("settings.py")).unwrap();
    assert_eq!(py, "import os\nDEBUG = True\nDB_PASSWORD = os.environ[\"DB_PASSWORD\"]\nNAME = \"shop\"\nAPI_TOKEN = os.environ[\"API_TOKEN\"]\n");
    assert_eq!(
        std::fs::read_to_string(root.join("app.yaml")).unwrap(),
        "api_key: abc123def456\n",
        "a left line is unchanged"
    );
    assert_eq!(
        store.get(root, "API_TOKEN").unwrap().as_deref(),
        Some("tok_123456789")
    );
    assert_eq!(
        store.get(root, "DB_PASSWORD").unwrap().as_deref(),
        Some("hunter2hunter2")
    );
}

/// REDACTION KNOWS EXACTLY THE STORED VALUES: each is replaced by its name wherever it appears; text without one is left as
/// it is. Fails if a value survives or other text is changed.
#[test]
fn redaction_replaces_each_stored_value_by_its_name() {
    let values = vec![
        ("API_KEY".to_string(), KEY.to_string()),
        ("DB_PASSWORD".to_string(), "hunter2hunter2".to_string()),
    ];
    let text = format!("connecting with {KEY} and hunter2hunter2, twice: {KEY}");
    assert_eq!(
        redact_values(&text, &values),
        "connecting with [secret:API_KEY] and [secret:DB_PASSWORD], twice: [secret:API_KEY]"
    );
    assert_eq!(
        redact_values("nothing secret here", &values),
        "nothing secret here"
    );
}

/// AN ENCODED VALUE IS REDACTED TOO: a command that prints a secret as base64 (alone, or inside a longer encoding such as an
/// HTTP Basic header at each byte offset), URL-safe base64, hex in either case or percent-encoded shows only its name. Fails
/// if any of those forms, or more than two characters of one, survives.
#[test]
fn an_encoded_value_is_redacted_too() {
    use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
    use base64::Engine;
    let value = "p@ss/w0rd+key?=xyz";
    let values = vec![("DB_PASSWORD".to_string(), value.to_string())];
    let hex: String = value.bytes().map(|b| format!("{b:02x}")).collect();
    // Each printed text, and how many of its characters are a prefix's own (not the value's).
    let mut printed = vec![
        (STANDARD.encode(value), 0),
        (URL_SAFE_NO_PAD.encode(value), 0),
        (hex.clone(), 0),
        (hex.to_ascii_uppercase(), 0),
        ("p%40ss%2Fw0rd%2Bkey%3F%3Dxyz".to_string(), 0),
    ];
    for prefix in ["u", "us", "user:"] {
        printed.push((
            STANDARD.encode(format!("{prefix}{value}")),
            (prefix.len() * 8).div_ceil(6),
        ));
    }
    for (text, own) in printed {
        let seen = redact_values(&format!("Authorization: Basic {text}"), &values);
        assert!(seen.contains("[secret:DB_PASSWORD]"), "{text} -> {seen}");
        let left = seen
            .trim_start_matches("Authorization: Basic ")
            .replace("[secret:DB_PASSWORD]", "");
        // At most the character mixing the prefix's bits with the value's at each end, beyond the prefix's own.
        assert!(
            left.trim_end_matches('=').len() <= own + 2,
            "more than the edges of {text} survives: {seen}"
        );
    }
}

/// NO PROJECT SECRET IN AN AGENT CLI'S ENVIRONMENT (the owner, 2026-11-23: used, never seen): the agent's own shell inherits
/// it and prints straight to the model, past every redaction, so `harness.rs` prepare_child, which prepares every agent CLI,
/// hands it none. Read from the source, since the OS credential store is not one a test may fill. Fails if prepare_child
/// injects a project's secrets again.
#[test]
fn an_agent_cli_gets_no_project_secret() {
    let source =
        std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/harness/env.rs"))
            .unwrap();
    let start = source
        .find("pub(crate) fn prepare_child(")
        .expect("prepare_child is in harness/env.rs");
    // Its body ends at the first closing brace in the first column (a checkout may end lines with CR LF).
    let body = &source[start..start + source[start..].find("\n}").expect("its body ends")];
    assert!(
        !body.contains("project_secrets::inject"),
        "prepare_child injects the project's secrets into an agent CLI:\n{body}"
    );
}

#[test]
fn list_with_status_reports_missing_vs_saved_without_exposing_values() {
    let dir = Folder::new("status");
    let root = dir.0.as_path();
    let store = MemoryStore::default();
    let req = request(&store, root, "STRIPE_SECRET_KEY", None, None, None).unwrap();
    assert!(!req.already_set);

    let before = list_with_status(&store, root);
    assert_eq!(before.len(), 1);
    assert_eq!(before[0].name, "STRIPE_SECRET_KEY");
    assert_eq!(before[0].has_value, Some(false));

    store
        .set(root, "STRIPE_SECRET_KEY", "sk_live_abc123456")
        .unwrap();
    let after = list_with_status(&store, root);
    assert_eq!(after[0].has_value, Some(true));
    // Committed `.incord/secrets.json` must never persist `has_value` or any secret value.
    let index_raw = std::fs::read_to_string(root.join(INDEX_FILE)).unwrap();
    assert!(!index_raw.contains("has_value"));
    assert!(!index_raw.contains("sk_live_abc123456"));
}

#[test]
fn import_env_files_merges_per_environment_with_vault_precedence_and_prod_isolation() {
    let dir = Folder::new("env-import");
    let root = dir.0.as_path();
    let store = MemoryStore::default();
    // Existing Vault secret in `default` MUST NOT be overwritten by `.env`.
    store
        .set(root, "EXISTING_KEY", "vault_wins_999999")
        .unwrap();

    std::fs::write(
        root.join(".env"),
        "# comment\nEXISTING_KEY=from_dotenv_111\nAPI_TOKEN=base_token_12345\nSHARED_KEY=shared_base_12345\nNODE_ENV=development\n",
    )
    .unwrap();
    std::fs::write(
        root.join(".env.development"),
        "API_TOKEN=dev_override_67890\nDEV_SECRET=dev_only_secret_42\n",
    )
    .unwrap();
    std::fs::write(
        root.join(".env.production"),
        "API_TOKEN=prod_override_98765\nPROD_ONLY_KEY=prod_secret_98765\n",
    )
    .unwrap();
    std::fs::write(
        root.join(".env.example"),
        "EXAMPLE_ONLY=placeholder_value\n",
    )
    .unwrap();

    let scan = scan_env_files(root);
    assert_eq!(scan.production_files, vec![".env.production".to_string()]);
    assert!(scan
        .files
        .iter()
        .any(|f| f.file == ".env" && f.env == "default"));
    assert!(scan
        .files
        .iter()
        .any(|f| f.file == ".env.development" && f.env == "development"));
    assert!(scan
        .files
        .iter()
        .any(|f| f.file == ".env.production" && f.env == "production"));
    assert!(!scan.files.iter().any(|f| f.file == ".env.example"));

    // Import across all environments: each env gets its own Vault slot with ZERO collision!
    let res = import_env_files(&store, root, false, true).unwrap();
    assert_eq!(
        res.files,
        vec![
            ".env".to_string(),
            ".env.development".to_string(),
            ".env.production".to_string()
        ]
    );
    assert!(res.imported.contains(&"API_TOKEN".to_string()));
    assert!(res
        .imported
        .contains(&"API_TOKEN (development)".to_string()));
    assert!(res.imported.contains(&"API_TOKEN (production)".to_string()));
    assert!(res
        .imported
        .contains(&"DEV_SECRET (development)".to_string()));
    assert!(res
        .imported
        .contains(&"PROD_ONLY_KEY (production)".to_string()));
    assert_eq!(res.already_in_vault, vec!["EXISTING_KEY".to_string()]);
    assert!(res.stripped_files.is_empty());

    // Vault holds distinct encrypted values per env scope; existing default Vault value preserved.
    assert_eq!(
        store.get(root, "EXISTING_KEY").unwrap().as_deref(),
        Some("vault_wins_999999")
    );
    assert_eq!(
        store.get(root, "API_TOKEN").unwrap().as_deref(),
        Some("base_token_12345")
    );
    assert_eq!(
        store.get(root, "development:API_TOKEN").unwrap().as_deref(),
        Some("dev_override_67890")
    );
    assert_eq!(
        store.get(root, "production:API_TOKEN").unwrap().as_deref(),
        Some("prod_override_98765")
    );
    assert_eq!(
        store
            .get(root, "production:PROD_ONLY_KEY")
            .unwrap()
            .as_deref(),
        Some("prod_secret_98765")
    );

    // Local runtime injection merges `default` + `development` (development wins) and NEVER injects production!
    let local_env: std::collections::BTreeMap<String, String> =
        runtime_values(&store, root).into_iter().collect();
    assert_eq!(
        local_env.get("SHARED_KEY").map(String::as_str),
        Some("shared_base_12345")
    );
    assert_eq!(
        local_env.get("API_TOKEN").map(String::as_str),
        Some("dev_override_67890")
    );
    assert_eq!(
        local_env.get("DEV_SECRET").map(String::as_str),
        Some("dev_only_secret_42")
    );
    assert_eq!(
        local_env.get("PROD_ONLY_KEY"),
        None,
        "production secrets must NEVER be injected into local terminals"
    );

    // Redaction (`values`) covers ALL environments including production so prod values can never leak!
    let redacted = redact(
        &store,
        root,
        "leaked prod_secret_98765 and dev_override_67890",
    );
    assert!(!redacted.contains("prod_secret_98765"));
    assert!(!redacted.contains("dev_override_67890"));
    assert!(redacted.contains("[secret:PROD_ONLY_KEY]"));
    assert!(redacted.contains("[secret:API_TOKEN]"));

    // .gitignore and .env.example updated
    let gitignore = std::fs::read_to_string(root.join(".gitignore")).unwrap();
    assert!(gitignore.contains(".env.development"));
    assert!(gitignore.contains(".env.production"));
    let example = std::fs::read_to_string(root.join(".env.example")).unwrap();
    assert!(example.contains("DEV_SECRET="));

    // Explicit strip_files=true removes migrated plaintext lines while keeping comments/non-secret lines.
    let stripped = import_env_files(&store, root, true, false).unwrap();
    assert_eq!(
        stripped.stripped_files,
        vec![".env".to_string(), ".env.development".to_string()]
    );
    let env_after = std::fs::read_to_string(root.join(".env")).unwrap();
    assert!(env_after.contains("# comment"));
    assert!(env_after.contains("NODE_ENV=development"));
    assert!(!env_after.contains("base_token_12345"));
}

#[test]
fn project_profile_and_server_ssh_keep_credentials_in_vault_and_isolate_production() {
    let dir = Folder::new("server-profile");
    let root = dir.0.as_path();
    let store = MemoryStore::default();

    save_profile_links(
        root,
        "https://github.com/incordai/Watchman".into(),
        "https://incord.ai".into(),
        String::new(),
        "http://localhost:5173".into(),
        "npm run build".into(),
        "npm test".into(),
        "bash deploy.sh".into(),
    )
    .unwrap();

    save_server_config(
        &store,
        root,
        Some("development"),
        "Mac Test Box".into(),
        "192.168.1.3".into(),
        "ravikash".into(),
        22,
        "password".into(),
        "/Users/ravikash/Desktop/Projects/watchman".into(),
        Some("mac_dev_pass_1234".into()),
    )
    .unwrap();

    save_server_config(
        &store,
        root,
        Some("production"),
        "VPS Prod".into(),
        "62.171.168.196".into(),
        "root".into(),
        22,
        "ssh_key".into(),
        "/usr/local/bin".into(),
        Some("-----BEGIN OPENSSH PRIVATE KEY-----\nprod_secret_key_body_999".into()),
    )
    .unwrap();

    let prof = get_profile(&store, root);
    assert_eq!(prof.github_url, "https://github.com/incordai/Watchman");
    assert_eq!(prof.live_url, "https://incord.ai");
    assert_eq!(prof.servers.len(), 2);
    assert!(prof.servers.iter().all(|s| s.has_credential == Some(true)));

    // Committed `.incord/project-profile.json` MUST NEVER contain passwords or private keys!
    let raw_profile = std::fs::read_to_string(root.join(PROFILE_FILE)).unwrap();
    assert!(!raw_profile.contains("mac_dev_pass_1234"));
    assert!(!raw_profile.contains("prod_secret_key_body_999"));
    assert!(!raw_profile.contains("has_credential"));

    // Local runtime env injects development server host + pass, NEVER production server!
    let local_env: std::collections::BTreeMap<String, String> =
        runtime_values(&store, root).into_iter().collect();
    assert_eq!(
        local_env.get("SERVER_HOST").map(String::as_str),
        Some("192.168.1.3")
    );
    assert_eq!(
        local_env.get("SERVER_USER").map(String::as_str),
        Some("ravikash")
    );
    assert_eq!(
        local_env.get("SERVER_SSH_PASS").map(String::as_str),
        Some("mac_dev_pass_1234")
    );
    assert_eq!(
        local_env.get("SERVER_SSH_KEY"),
        None,
        "production SSH key must never enter local dev terminal"
    );

    // Redaction covers BOTH dev password and production SSH key!
    let redacted = redact(
        &store,
        root,
        "leak mac_dev_pass_1234 and -----BEGIN OPENSSH PRIVATE KEY-----\nprod_secret_key_body_999",
    );
    assert!(!redacted.contains("mac_dev_pass_1234"));
    assert!(!redacted.contains("prod_secret_key_body_999"));

    // Deleting production server removes it from profile AND removes its Vault key.
    delete_server_config(&store, root, Some("production")).unwrap();
    let after = get_profile(&store, root);
    assert_eq!(after.servers.len(), 1);
    assert_eq!(store.get(root, "production:SERVER_SSH_KEY").unwrap(), None);
}
