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

/// An older Claude Code (2.1.88: no `--marketplace`, no `plugin configure`) answers with its
/// argument parser's words; any other failure is not "too old".
/// FAILS if an old CLI is not told apart, so the install is never retried the old way.
#[test]
fn an_older_claude_codes_refusal_is_told_apart_from_other_failures() {
    assert!(too_old("claude install failed: error: unknown option '--marketplace'"));
    assert!(too_old("claude configure failed: error: unknown command 'configure'"));
    assert!(!too_old("claude install failed: Plugin \"inbrowse\" not found in any marketplace"));
    assert!(!too_old("claude install failed: network unreachable"));
    assert!(already_added("Marketplace 'inbrowse' already exists"));
    assert!(!already_added("Invalid marketplace source format"));
}

/// What an older Claude Code is sent instead: the marketplace by folder, in plain form, then the plugin by id.
#[test]
fn the_older_install_is_two_plain_steps() {
    let [add, install] = two_step_args(Path::new(r"\\?\C:\W\inbrowse-marketplace"));
    assert_eq!(add, ["plugin", "marketplace", "add", r"C:\W\inbrowse-marketplace"]);
    assert_eq!(install, ["plugin", "install", "inbrowse@inbrowse", "--scope", "user"]);
    for step in [&add, &install] {
        assert!(!step.iter().any(|a| a == "--marketplace" || a == "--json" || a == "--config"), "{step:?}");
    }
}

/// A plugin Watchman ships and could not set up shows on the Plugins page as a failed
/// repair that says why, so it is never only a line in a log.
#[test]
fn a_plugin_that_could_not_be_set_up_is_shown_with_its_reason() {
    let notice = crate::claude_plugins::not_set_up(&id(), NEEDS_NEWER_CLAUDE);
    assert_eq!(notice.id, "inbrowse@inbrowse");
    assert_eq!(notice.reason.as_deref(), Some(NEEDS_NEWER_CLAUDE));
    assert!(NEEDS_NEWER_CLAUDE.contains("Update Claude Code"), "plain words, with what to do");
    assert_eq!(format!("{:?}", notice.status), "RepairFailed");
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

/// Inbrowse is on by default: switched on right after the install, and once for one found
/// off with no mark that Watchman ever switched it on (the engine's lean start used to
/// switch it off), never for one already on, and never again after the mark, so an owner
/// who turns it off keeps it off.
/// FAILS if a fresh install is left off, an owner's off is overridden after the mark, or an
/// unmarked off install is left off for ever.
#[test]
fn inbrowse_is_switched_on_once_and_the_owners_off_is_kept_after() {
    assert!(should_enable(Installed::No, false));
    assert!(should_enable(Installed::Off, false), "off with no mark: the lean start did it");
    assert!(!should_enable(Installed::Off, true), "off after the mark: the owner's choice");
    assert!(!should_enable(Installed::On, false));
    assert!(!should_enable(Installed::On, true));
    assert!(already_enabled("Plugin inbrowse@inbrowse is already enabled"));
    assert!(!already_enabled("Plugin not found"));
}
