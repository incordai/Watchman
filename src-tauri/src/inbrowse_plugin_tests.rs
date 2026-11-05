//! `inbrowse_plugin.rs` without Claude Code: what it reads from the CLI's
//! list and what it would run.

use super::*;

/// The plugin's state is read from `claude plugin list --json`, in both the
/// bare-array form and the `--available` object form.
#[test]
fn the_plugins_state_is_read_from_the_list() {
    let none = json!([{ "id": "playwright@claude-plugins-official", "enabled": true }]);
    assert_eq!(installed(&none), Installed::No);
    let on = json!([{ "id": "inbrowse@inbrowse", "scope": "user", "enabled": true }]);
    assert_eq!(installed(&on), Installed::On);
    let off = json!({ "installed": [{ "id": "inbrowse@inbrowse", "enabled": false }] });
    assert_eq!(installed(&off), Installed::Off, "an install the owner turned off is seen as off");
}

/// The install comes from the bundled marketplace, for the user, with the
/// reader's path and the engine's address as the plugin's options.
#[test]
fn the_install_uses_the_bundled_marketplace_and_this_watchmans_reader() {
    let args = install_args(Path::new("C:/W/inbrowse-marketplace"), Path::new("C:/W/web-reader.exe"), "http://127.0.0.1:9180");
    let joined = args.join(" ");
    assert!(joined.starts_with("plugin install inbrowse --marketplace C:/W/inbrowse-marketplace --scope user"), "{joined}");
    assert!(args.contains(&"inbrowse_path=C:/W/web-reader.exe".to_string()), "{joined}");
    assert!(args.contains(&"ocr_url=http://127.0.0.1:9180".to_string()), "{joined}");
}

/// Tauri's resource folder on Windows is the verbatim `\\?\C:\...` form,
/// which Claude Code refuses as a marketplace source ("Invalid marketplace
/// source format", localtest89); the install passes it plain.
#[test]
fn a_verbatim_resource_folder_reaches_claude_code_in_plain_form() {
    let args = install_args(Path::new(r"\\?\C:\Users\x\AppData\Local\Watchman\inbrowse-marketplace"), Path::new("r.exe"), "http://127.0.0.1:9180");
    let at = args.iter().position(|a| a == "--marketplace").expect("a --marketplace argument");
    assert_eq!(args[at + 1], r"C:\Users\x\AppData\Local\Watchman\inbrowse-marketplace");
}

/// The engine's key is never on a command line: it goes only in the values
/// read from stdin, and only when the engine wants one.
#[test]
fn the_engines_key_goes_only_on_stdin_and_only_when_there_is_one() {
    let args = install_args(Path::new("m"), Path::new("r.exe"), "http://127.0.0.1:9180");
    assert!(!args.iter().any(|a| a.contains("ocr_key")), "{args:?}");
    let keyless = option_values(Path::new("r.exe"), "http://127.0.0.1:9180", None);
    assert!(keyless.get("ocr_key").is_none(), "{keyless}");
    let keyed = option_values(Path::new("r.exe"), "http://127.0.0.1:9180", Some("k-1"));
    assert_eq!(keyed["ocr_key"], "k-1");
    assert_eq!(keyed["inbrowse_path"], "r.exe");
}
