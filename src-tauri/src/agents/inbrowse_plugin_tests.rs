// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! `inbrowse_plugin.rs` without Claude Code: what it reads from the CLI's
//! list and what it would run. A stand-in for Claude Code ([`Fake`]) keeps the
//! marketplace and the install as the real one does, so the tests follow the
//! plugin through the switch between GitHub and the bundled copy.

use super::*;
use crate::test_dir::TestDir;

/// The plugin's state is read from `claude plugin list --json`, in both the
/// bare-array form and the `--available` object form.
#[test]
fn the_plugins_state_is_read_from_the_list() {
    let none = json!([{ "id": "playwright@claude-plugins-official", "enabled": true }]);
    assert_eq!(installed(&none), Installed::No);
    let on = json!([{ "id": "inbrowse@inbrowse", "scope": "user", "enabled": true }]);
    assert_eq!(installed(&on), Installed::On);
    let off = json!({ "installed": [{ "id": "inbrowse@inbrowse", "enabled": false }] });
    assert_eq!(
        installed(&off),
        Installed::Off,
        "an install the owner turned off is seen as off"
    );
}

fn bundled(dir: &str) -> Source {
    Source::Bundled(PathBuf::from(dir))
}

/// The install comes from the bundled marketplace, for the user, with the
/// reader's path and the engine's address as the plugin's options.
#[test]
fn the_install_uses_the_bundled_marketplace_and_this_watchmans_reader() {
    let args = install_args(
        &bundled("C:/W/inbrowse-marketplace"),
        Path::new("C:/W/web-reader.exe"),
        "http://127.0.0.1:9180",
    );
    let joined = args.join(" ");
    assert!(
        joined.starts_with(
            "plugin install inbrowse --marketplace C:/W/inbrowse-marketplace --scope user"
        ),
        "{joined}"
    );
    assert!(
        args.contains(&"inbrowse_path=C:/W/web-reader.exe".to_string()),
        "{joined}"
    );
    assert!(
        args.contains(&"ocr_url=http://127.0.0.1:9180".to_string()),
        "{joined}"
    );
}

/// From GitHub the same command names the repository from the settings, not a folder.
#[test]
fn the_github_install_names_the_repository_from_the_settings() {
    let repo = github();
    assert_eq!(repo, "incordai/Inbrowse");
    let args = install_args(
        &Source::Github(repo.clone()),
        Path::new("r.exe"),
        "http://127.0.0.1:9180",
    );
    let at = args
        .iter()
        .position(|a| a == "--marketplace")
        .expect("a --marketplace argument");
    assert_eq!(args[at + 1], repo);
    assert_eq!(&args[..3], ["plugin", "install", "inbrowse"]);
}

/// Tauri's resource folder on Windows is the verbatim `\\?\C:\...` form,
/// which Claude Code refuses as a marketplace source ("Invalid marketplace
/// source format", localtest89); the install passes it plain.
#[test]
fn a_verbatim_resource_folder_reaches_claude_code_in_plain_form() {
    let args = install_args(
        &bundled(r"\\?\C:\Users\x\AppData\Local\Watchman\inbrowse-marketplace"),
        Path::new("r.exe"),
        "http://127.0.0.1:9180",
    );
    let at = args
        .iter()
        .position(|a| a == "--marketplace")
        .expect("a --marketplace argument");
    assert_eq!(
        args[at + 1],
        r"C:\Users\x\AppData\Local\Watchman\inbrowse-marketplace"
    );
}

/// An older Claude Code (2.1.88: no `--marketplace`, no `plugin configure`) answers with its
/// argument parser's words; any other failure is not "too old".
/// FAILS if an old CLI is not told apart, so the install is never retried the old way.
#[test]
fn an_older_claude_codes_refusal_is_told_apart_from_other_failures() {
    assert!(too_old(
        "claude install failed: error: unknown option '--marketplace'"
    ));
    assert!(too_old(
        "claude configure failed: error: unknown command 'configure'"
    ));
    assert!(!too_old(
        "claude install failed: Plugin \"inbrowse\" not found in any marketplace"
    ));
    assert!(!too_old("claude install failed: network unreachable"));
    assert!(already_added("Marketplace 'inbrowse' already exists"));
    assert!(!already_added("Invalid marketplace source format"));
}

/// What an older Claude Code is sent instead: the marketplace by its source, in plain form, then the plugin by id.
#[test]
fn the_older_install_is_two_plain_steps() {
    let [add, install] = two_step_args(&bundled(r"\\?\C:\W\inbrowse-marketplace"));
    assert_eq!(
        add,
        ["plugin", "marketplace", "add", r"C:\W\inbrowse-marketplace"]
    );
    assert_eq!(
        install,
        ["plugin", "install", "inbrowse@inbrowse", "--scope", "user"]
    );
    for step in [&add, &install] {
        assert!(
            !step
                .iter()
                .any(|a| a == "--marketplace" || a == "--json" || a == "--config"),
            "{step:?}"
        );
    }
    let [add, _] = two_step_args(&Source::Github(github()));
    assert_eq!(add, ["plugin", "marketplace", "add", "incordai/Inbrowse"]);
}

/// A plugin Watchman ships and could not set up shows on the Plugins page as a failed
/// repair that says why, so it is never only a line in a log.
#[test]
fn a_plugin_that_could_not_be_set_up_is_shown_with_its_reason() {
    let notice = crate::claude_plugins::not_set_up(&id(), NEEDS_NEWER_CLAUDE);
    assert_eq!(notice.id, "inbrowse@inbrowse");
    assert_eq!(notice.reason.as_deref(), Some(NEEDS_NEWER_CLAUDE));
    assert!(
        NEEDS_NEWER_CLAUDE.contains("Update Claude Code"),
        "plain words, with what to do"
    );
    assert_eq!(format!("{:?}", notice.status), "RepairFailed");
}

/// The engine's key is never on a command line: it goes only in the values
/// read from stdin, and only when the engine wants one.
#[test]
fn the_engines_key_goes_only_on_stdin_and_only_when_there_is_one() {
    let args = install_args(&bundled("m"), Path::new("r.exe"), "http://127.0.0.1:9180");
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
    assert!(
        should_enable(Installed::Off, false),
        "off with no mark: the lean start did it"
    );
    assert!(
        !should_enable(Installed::Off, true),
        "off after the mark: the owner's choice"
    );
    assert!(!should_enable(Installed::On, false));
    assert!(!should_enable(Installed::On, true));
    assert!(already_enabled(
        "Plugin inbrowse@inbrowse is already enabled"
    ));
    assert!(!already_enabled("Plugin not found"));
}

/// Claude Code's marketplace list is read for the repository's name only, as a list of
/// entries or as an object keyed by name.
#[test]
fn the_registered_marketplace_is_told_by_its_source() {
    let repo = "incordai/Inbrowse";
    // As Claude Code 2.1.318 prints them.
    let from_github = json!([{ "name": "inbrowse", "source": "github", "repo": "incordai/Inbrowse", "installLocation": "/c/plugins/marketplaces/inbrowse" }]);
    let from_folder = json!([{ "name": "inbrowse", "source": "directory", "path": "C:/W/inbrowse-marketplace", "installLocation": "C:/W/inbrowse-marketplace" }]);
    let other_repo = json!([{ "name": "inbrowse", "source": "github", "repo": "someone/else" }]);
    let keyed =
        json!({ "inbrowse": { "source": { "source": "github", "repo": "IncordAI/inbrowse" } } });
    let other =
        json!([{ "name": "claude-plugins-official", "source": { "repo": "incordai/Inbrowse" } }]);
    assert_eq!(
        registered(&from_github, "inbrowse", repo),
        Registered::Github
    );
    assert_eq!(
        registered(&from_folder, "inbrowse", repo),
        Registered::Local
    );
    assert_eq!(
        registered(&other_repo, "inbrowse", repo),
        Registered::Local,
        "another repository is not ours"
    );
    assert_eq!(
        registered(&keyed, "inbrowse", repo),
        Registered::Github,
        "any case, any shape"
    );
    assert_eq!(
        registered(&other, "inbrowse", repo),
        Registered::Missing,
        "another marketplace's entry is not ours"
    );
    assert_eq!(
        registered(&Value::Null, "inbrowse", repo),
        Registered::Missing,
        "a Claude Code that cannot list"
    );
}

/// WHERE THE PLUGIN COMES FROM. A plugin that is not installed comes from GitHub when
/// it can be reached and from the bundled copy otherwise; an installed one is moved or
/// updated only when GitHub answers.
#[test]
fn the_plan_follows_where_github_can_be_reached() {
    use Installed::{No, Off, On};
    use Registered::{Github, Local, Missing};
    use Step::*;
    // Not installed.
    assert_eq!(
        plan(No, Missing, true, true),
        [InstallGithub, InstallBundled],
        "GitHub first, the bundled copy behind it"
    );
    assert_eq!(plan(No, Local, true, true), [InstallGithub, InstallBundled]);
    assert_eq!(
        plan(No, Missing, false, true),
        [InstallBundled],
        "unreachable: the bundled copy"
    );
    assert_eq!(plan(No, Local, false, true), [InstallBundled]);
    assert_eq!(
        plan(No, Github, false, true),
        [InstallRegistered, InstallBundled],
        "GitHub's clone on disk needs no network"
    );
    assert_eq!(
        plan(No, Github, true, true),
        [InstallRegistered, InstallGithub, InstallBundled]
    );
    assert_eq!(
        plan(No, Missing, true, false),
        [InstallGithub],
        "a build with no bundled copy"
    );
    assert!(
        plan(No, Missing, false, false).is_empty(),
        "nothing to install from"
    );
    // Installed.
    for state in [On, Off] {
        assert_eq!(
            plan(state, Local, true, true),
            [SwitchToGithub],
            "later reachable: back to GitHub"
        );
        assert_eq!(
            plan(state, Local, false, true),
            [Keep],
            "unreachable: stay on the bundled copy"
        );
        assert_eq!(plan(state, Github, true, true), [UpdateFromGithub]);
        assert_eq!(plan(state, Github, false, true), [Keep]);
        assert_eq!(plan(state, Missing, true, true), [Keep]);
    }
}

// ---- a stand-in for Claude Code ----

/// What Claude Code holds: one marketplace under the plugin's marketplace name,
/// the install and whether it is on, and the ways it can refuse.
#[derive(Default)]
struct Fake {
    /// The source (`marketplace add`'s argument) of the registered marketplace.
    market: Option<String>,
    installed: bool,
    enabled: bool,
    /// Whether the GitHub repository can be fetched.
    github_works: bool,
    /// Removing a marketplace uninstalls its plugin and deletes its saved options (as the real
    /// one does, tried on the Mac, 2026-11-12).
    remove_uninstalls: bool,
    /// The plugin's saved options, `--config` values given at install.
    options: std::collections::BTreeMap<String, String>,
    /// Claude Code will not remove the marketplace.
    remove_fails: bool,
    /// An older Claude Code: no `--marketplace`, `--config`, `--json` on install.
    old: bool,
    /// Where the registered marketplace is on disk, for `marketplace list`.
    location: Option<PathBuf>,
    /// Every command run, in order.
    log: Vec<String>,
}

impl Fake {
    fn add(&mut self, source: &str) -> Result<String, String> {
        if source == github() && !self.github_works {
            return Err("claude marketplace failed: could not clone the repository".into());
        }
        let held = self.market.clone();
        match held.as_deref() {
            Some(held) if held == source => Err("claude marketplace failed: Marketplace 'inbrowse' already exists".into()),
            // As the real one: a held name is not added from another source.
            Some(_) => Err("claude marketplace failed: Cannot add marketplace \"inbrowse\": its source doesn't match its extraKnownMarketplaces entry in user or managed settings".into()),
            None => {
                self.market = Some(source.to_string());
                Ok(String::new())
            }
        }
    }

    fn install(&mut self, args: &[&str]) -> Result<String, String> {
        if self.old
            && args
                .iter()
                .any(|a| matches!(*a, "--marketplace" | "--config" | "--json"))
        {
            return Err("claude install failed: error: unknown option '--marketplace'".into());
        }
        if let Some(at) = args.iter().position(|a| *a == "--marketplace") {
            let source = args[at + 1];
            let held = self.market.clone();
            match held.as_deref() {
                Some(held) if held != source => {
                    return Err(
                        "claude install failed: Marketplace 'inbrowse' already exists".into(),
                    )
                }
                Some(_) => {}
                None => {
                    self.add(source)?;
                }
            }
        } else if self.market.is_none() {
            return Err(
                "claude install failed: Plugin \"inbrowse\" not found in any marketplace".into(),
            );
        }
        self.installed = true;
        self.enabled = true;
        for pair in args.windows(2).filter(|pair| pair[0] == "--config") {
            if let Some((key, value)) = pair[1].split_once('=') {
                self.options.insert(key.to_string(), value.to_string());
            }
        }
        Ok(String::new())
    }

    /// The commands that change something, in order: everything but the reads.
    fn changes(&self) -> Vec<&str> {
        self.log
            .iter()
            .map(String::as_str)
            .filter(|c| !c.ends_with(" list --json") && !c.contains("marketplace list"))
            .collect()
    }
}

impl Cli for Fake {
    fn run(
        &mut self,
        args: &[String],
        _input: Option<&[u8]>,
        _limit: Duration,
    ) -> Result<String, String> {
        self.log.push(args.join(" "));
        let a: Vec<&str> = args.iter().map(String::as_str).collect();
        match a.as_slice() {
            ["plugin", "list", "--json"] => Ok(if self.installed {
                json!([{ "id": "inbrowse@inbrowse", "version": "0.4.0", "scope": "user", "enabled": self.enabled }]).to_string()
            } else {
                "[]".to_string()
            }),
            // Claude Code's own shapes: a repository, or a folder.
            ["plugin", "marketplace", "list", "--json"] => Ok(match &self.market {
                Some(source) if *source == github() => json!([{
                    "name": "inbrowse",
                    "source": "github",
                    "repo": source,
                    "installLocation": self.location.as_ref().map(|p| p.to_string_lossy().into_owned()),
                }])
                .to_string(),
                Some(source) => json!([{
                    "name": "inbrowse",
                    "source": "directory",
                    "path": source,
                    "installLocation": self.location.as_ref().map(|p| p.to_string_lossy().into_owned()),
                }])
                .to_string(),
                None => "[]".to_string(),
            }),
            ["plugin", "marketplace", "add", source] => self.add(source),
            ["plugin", "marketplace", "remove", _] => {
                if self.remove_fails {
                    return Err("claude marketplace failed: cannot remove".into());
                }
                self.market = None;
                if self.remove_uninstalls {
                    self.installed = false;
                    self.options.clear();
                }
                Ok(String::new())
            }
            ["plugin", "marketplace", "update", _] => {
                if self.market.as_deref() == Some(github().as_str()) && self.github_works {
                    Ok(String::new())
                } else {
                    Err("claude marketplace failed: could not fetch".into())
                }
            }
            ["plugin", "install", ..] => self.install(&a),
            ["plugin", "update", _] if self.installed => Ok(String::new()),
            ["plugin", "disable", _] => {
                self.enabled = false;
                Ok(String::new())
            }
            ["plugin", "enable", _] => {
                self.enabled = true;
                Ok(String::new())
            }
            ["plugin", "configure", ..] => Ok(String::new()),
            other => Err(format!("claude failed: unexpected {other:?}")),
        }
    }
}

fn ctx() -> Ctx {
    Ctx {
        reader: PathBuf::from("web-reader"),
        origin: "http://127.0.0.1:9180".into(),
        bundled: Some(PathBuf::from("BUNDLED")),
        github_limit: Duration::from_secs(1),
        program: Some((0, 4, 0)),
        carried: Vec::new(),
    }
}

const BUNDLED: &str = "BUNDLED";

/// A FRESH INSTALL COMES FROM GITHUB WHEN IT CAN BE REACHED, from the bundled copy when
/// it cannot, and from the bundled copy when GitHub answered a first look but could not
/// be fetched in the end.
#[test]
fn a_fresh_install_is_from_github_when_reachable_else_from_the_bundled_copy() {
    let mut up = Fake {
        github_works: true,
        ..Fake::default()
    };
    let did = converge(&mut up, &ctx(), Installed::No, true).unwrap();
    assert_eq!(did, "installed from GitHub");
    assert_eq!(up.market.as_deref(), Some("incordai/Inbrowse"));
    assert!(up.installed && up.enabled);
    assert!(
        up.changes()
            .iter()
            .any(|c| c.starts_with("plugin install inbrowse --marketplace incordai/Inbrowse")),
        "{:?}",
        up.log
    );

    let mut down = Fake::default();
    let did = converge(&mut down, &ctx(), Installed::No, false).unwrap();
    assert!(did.starts_with("installed from the bundled copy"), "{did}");
    assert_eq!(down.market.as_deref(), Some(BUNDLED));
    assert!(down.installed);
    assert!(
        down.log.iter().all(|c| !c.contains("incordai")),
        "GitHub is not even tried when it is not reachable: {:?}",
        down.log
    );

    let mut fails = Fake {
        github_works: false,
        ..Fake::default()
    };
    let did = converge(&mut fails, &ctx(), Installed::No, true).unwrap();
    assert!(did.starts_with("installed from the bundled copy"), "{did}");
    assert_eq!(
        fails.market.as_deref(),
        Some(BUNDLED),
        "the failed GitHub registration is taken out for the bundled copy"
    );
    assert!(fails.installed);
}

/// A stale registration of the bundled copy, with nothing installed from it, is replaced by GitHub's.
#[test]
fn a_stale_bundled_registration_with_no_install_gives_way_to_github() {
    let mut claude = Fake {
        market: Some(BUNDLED.into()),
        github_works: true,
        ..Fake::default()
    };
    converge(&mut claude, &ctx(), Installed::No, true).unwrap();
    assert_eq!(claude.market.as_deref(), Some("incordai/Inbrowse"));
    assert!(claude.installed);

    // GitHub then fails: the bundled copy is back and installed.
    let mut claude = Fake {
        market: Some(BUNDLED.into()),
        github_works: false,
        ..Fake::default()
    };
    converge(&mut claude, &ctx(), Installed::No, true).unwrap();
    assert_eq!(claude.market.as_deref(), Some(BUNDLED));
    assert!(claude.installed);
}

/// An older Claude Code installs in two plain steps, from GitHub as from the folder.
#[test]
fn an_older_claude_code_installs_from_github_in_two_steps() {
    let mut claude = Fake {
        old: true,
        github_works: true,
        ..Fake::default()
    };
    converge(&mut claude, &ctx(), Installed::No, true).unwrap();
    assert_eq!(claude.market.as_deref(), Some("incordai/Inbrowse"));
    assert!(claude.installed);
    assert!(
        claude
            .log
            .iter()
            .any(|c| c == "plugin marketplace add incordai/Inbrowse"),
        "{:?}",
        claude.log
    );
}

/// WHEN GITHUB CAN BE REACHED an install of the bundled copy moves to GitHub, once. Claude
/// Code refuses the name from another source and removing the marketplace uninstalls the
/// plugin, so: removed, added from GitHub, installed again, never left uninstalled.
#[test]
fn an_install_of_the_bundled_copy_moves_to_github_and_is_never_left_uninstalled() {
    let mut claude = Fake {
        market: Some(BUNDLED.into()),
        installed: true,
        enabled: true,
        github_works: true,
        remove_uninstalls: true,
        ..Fake::default()
    };
    let did = converge(&mut claude, &ctx(), Installed::On, true).unwrap();
    assert!(did.starts_with("moved to GitHub"), "{did}");
    assert_eq!(claude.market.as_deref(), Some("incordai/Inbrowse"));
    assert!(
        claude.installed && claude.enabled,
        "installed again at the end: {:?}",
        claude.log
    );
    let order: Vec<&str> = claude.changes();
    let at = |prefix: &str| {
        order
            .iter()
            .position(|c| c.starts_with(prefix))
            .unwrap_or_else(|| panic!("{prefix} was not run: {order:?}"))
    };
    assert!(
        at("plugin marketplace remove") < at("plugin marketplace add"),
        "{order:?}"
    );
    assert!(
        at("plugin marketplace add") < at("plugin install"),
        "{order:?}"
    );

    // Once: from GitHub it is only updated, and with GitHub down nothing changes, so it never goes back.
    let again = converge(&mut claude, &ctx(), Installed::On, true).unwrap();
    assert_eq!(again, "updated from GitHub");
    claude.log.clear();
    claude.github_works = false;
    converge(&mut claude, &ctx(), Installed::On, false).unwrap();
    converge(&mut claude, &ctx(), Installed::On, true).unwrap();
    assert_eq!(
        claude.market.as_deref(),
        Some("incordai/Inbrowse"),
        "still GitHub's"
    );
    assert!(
        claude
            .changes()
            .iter()
            .all(|c| !c.contains("remove") && !c.contains(BUNDLED)),
        "{:?}",
        claude.changes()
    );
}

/// THE OWNER'S SAVED OPTIONS SURVIVE THE SWITCH: removing the marketplace deletes them, so they are
/// passed back on the reinstall with `--config`, beside the two Watchman sets.
#[test]
fn the_owners_saved_options_survive_the_switch() {
    let mut claude = Fake {
        market: Some(BUNDLED.into()),
        installed: true,
        enabled: true,
        github_works: true,
        remove_uninstalls: true,
        ..Fake::default()
    };
    claude
        .options
        .insert("route_webfetch".into(), "false".into());
    claude
        .options
        .insert("inbrowse_path".into(), "old-reader".into());
    let with_options = Ctx {
        carried: vec![
            ("prefer_inbrowse".into(), "false".into()),
            ("route_webfetch".into(), "false".into()),
        ],
        ..ctx()
    };
    converge(&mut claude, &with_options, Installed::On, true).unwrap();
    assert_eq!(
        claude.options.get("route_webfetch").map(String::as_str),
        Some("false")
    );
    assert_eq!(
        claude.options.get("prefer_inbrowse").map(String::as_str),
        Some("false")
    );
    assert_eq!(
        claude.options.get("inbrowse_path").map(String::as_str),
        Some("web-reader"),
        "Watchman's own two are set to this Watchman's"
    );
    assert_eq!(
        claude.options.get("ocr_url").map(String::as_str),
        Some("http://127.0.0.1:9180")
    );
    assert!(
        !claude.options.contains_key("ocr_key"),
        "a secret is never on a command line"
    );
    assert!(claude.log.iter().all(|c| !c.contains("ocr_key")));
}

/// What is carried is read from Claude Code's `settings.json`: the plugin's non-secret options only.
#[test]
fn the_carried_options_are_read_from_the_settings_file() {
    let text = r#"{
        "theme": "dark",
        "pluginConfigs": {
            "inbrowse@inbrowse": { "options": {
                "inbrowse_path": "C:/old/reader.exe", "ocr_url": "http://x", "route_webfetch": false,
                "prefer_inbrowse": true, "note": "a b", "limit": 3, "nested": { "a": 1 }, "empty": null
            } },
            "other@market": { "options": { "route_webfetch": true } }
        }
    }"#;
    assert_eq!(
        carried_options(text, "inbrowse@inbrowse"),
        [
            ("limit".to_string(), "3".to_string()),
            ("note".to_string(), "a b".to_string()),
            ("prefer_inbrowse".to_string(), "true".to_string()),
            ("route_webfetch".to_string(), "false".to_string()),
        ],
        "Watchman's two are left, objects and nulls are not carried"
    );
    assert!(carried_options(text, "absent@market").is_empty());
    assert!(carried_options("not json", "inbrowse@inbrowse").is_empty());
    assert!(carried_options("{}", "inbrowse@inbrowse").is_empty());
    let args = install_registered_args(
        Path::new("r.exe"),
        "http://e",
        &[("route_webfetch".into(), "false".into())],
    );
    assert!(
        args.windows(2)
            .any(|w| w[0] == "--config" && w[1] == "route_webfetch=false"),
        "{args:?}"
    );
}

/// A PLUGIN THE OWNER TURNED OFF STAYS OFF through the switch.
#[test]
fn a_turned_off_plugin_stays_off_through_the_switch() {
    {
        let mut claude = Fake {
            market: Some(BUNDLED.into()),
            installed: true,
            enabled: false,
            github_works: true,
            remove_uninstalls: true,
            ..Fake::default()
        };
        converge(&mut claude, &ctx(), Installed::Off, true).unwrap();
        assert_eq!(claude.market.as_deref(), Some("incordai/Inbrowse"));
        assert!(claude.installed);
        assert!(!claude.enabled, "turned off again: {:?}", claude.log);
    }
    // Nothing in converge turns a plugin on.
    let mut claude = Fake {
        market: Some("incordai/Inbrowse".into()),
        installed: true,
        enabled: false,
        github_works: true,
        ..Fake::default()
    };
    converge(&mut claude, &ctx(), Installed::Off, true).unwrap();
    assert!(!claude.enabled);
    assert!(
        claude.log.iter().all(|c| !c.starts_with("plugin enable")),
        "{:?}",
        claude.log
    );
}

/// IF GITHUB FAILS AFTER THE MARKETPLACE WAS TAKEN OUT, the bundled copy is put back and installed
/// (off again if it was off); if Claude Code will not take the marketplace out, nothing changes.
#[test]
fn a_switch_that_fails_puts_the_bundled_copy_back() {
    for enabled in [true, false] {
        let mut claude = Fake {
            market: Some(BUNDLED.into()),
            installed: true,
            enabled,
            github_works: false,
            remove_uninstalls: true,
            ..Fake::default()
        };
        let state = if enabled {
            Installed::On
        } else {
            Installed::Off
        };
        let did = converge(&mut claude, &ctx(), state, true).unwrap();
        assert!(did.starts_with("kept on the bundled copy"), "{did}");
        assert_eq!(claude.market.as_deref(), Some(BUNDLED));
        assert!(claude.installed, "never left uninstalled: {:?}", claude.log);
        assert_eq!(claude.enabled, enabled, "as the owner had it");
    }
    let mut stuck = Fake {
        market: Some(BUNDLED.into()),
        installed: true,
        enabled: true,
        github_works: true,
        remove_fails: true,
        ..Fake::default()
    };
    let did = converge(&mut stuck, &ctx(), Installed::On, true).unwrap();
    assert!(did.starts_with("kept on the bundled copy"), "{did}");
    assert!(stuck.installed && stuck.enabled && stuck.market.as_deref() == Some(BUNDLED));
}

/// With GitHub down an installed plugin is left alone: nothing is run that could change it.
#[test]
fn with_github_down_an_installed_plugin_is_left_alone() {
    for market in [BUNDLED, "incordai/Inbrowse"] {
        let mut claude = Fake {
            market: Some(market.into()),
            installed: true,
            enabled: true,
            github_works: false,
            ..Fake::default()
        };
        converge(&mut claude, &ctx(), Installed::On, false).unwrap();
        assert!(
            claude.changes().is_empty(),
            "{market}: {:?}",
            claude.changes()
        );
    }
}

/// An install from GitHub is kept up to date by Claude Code: the marketplace and the plugin are
/// updated; a GitHub that does not answer is a result, not an error, and changes nothing.
#[test]
fn an_install_from_github_is_updated_through_claude_code() {
    let mut claude = Fake {
        market: Some("incordai/Inbrowse".into()),
        installed: true,
        enabled: true,
        github_works: true,
        ..Fake::default()
    };
    let did = converge(&mut claude, &ctx(), Installed::On, true).unwrap();
    assert_eq!(did, "updated from GitHub");
    assert_eq!(
        claude.changes(),
        [
            "plugin marketplace update inbrowse",
            "plugin update inbrowse@inbrowse"
        ]
    );

    let mut slow = Fake {
        market: Some("incordai/Inbrowse".into()),
        installed: true,
        enabled: true,
        github_works: false,
        ..Fake::default()
    };
    let did = converge(&mut slow, &ctx(), Installed::On, true).unwrap();
    assert!(did.starts_with("kept as it is"), "{did}");
    assert!(slow.installed);
    assert_eq!(
        slow.changes(),
        ["plugin marketplace update inbrowse"],
        "no plugin update after a failed fetch"
    );
}

/// A plugin that needs a newer Inbrowse than is in use waits: the engine updates the program first.
#[test]
fn a_newer_plugin_waits_for_the_program() {
    assert!(waits_for_the_program(Some((0, 5, 0)), Some((0, 4, 0))));
    assert!(!waits_for_the_program(Some((0, 4, 0)), Some((0, 4, 0))));
    assert!(!waits_for_the_program(Some((0, 4, 0)), Some((0, 5, 1))));
    assert!(
        !waits_for_the_program(None, Some((0, 4, 0))),
        "unknown: nothing to wait for"
    );
    assert!(!waits_for_the_program(Some((0, 9, 0)), None));

    // The plugin's version is read from the marketplace Claude Code fetched.
    let dir = TestDir::new("inbrowse-market");
    let write = |path: &str, text: &str| {
        let file = dir.path().join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text).unwrap();
    };
    write(
        ".claude-plugin/marketplace.json",
        r#"{ "name": "inbrowse", "plugins": [{ "name": "inbrowse", "source": "./plugin/inbrowse" }] }"#,
    );
    write(
        "plugin/inbrowse/.claude-plugin/plugin.json",
        r#"{ "name": "inbrowse", "version": "0.5.0" }"#,
    );
    let list = json!([{ "name": "inbrowse", "installLocation": dir.path().to_string_lossy() }]);
    assert_eq!(
        available_version(&list, "inbrowse", "inbrowse"),
        Some((0, 5, 0))
    );
    assert_eq!(available_version(&list, "inbrowse", "other"), None);
    assert_eq!(available_version(&json!([]), "inbrowse", "inbrowse"), None);

    for (program, updates) in [((0, 4, 0), false), ((0, 5, 0), true)] {
        let mut claude = Fake {
            market: Some("incordai/Inbrowse".into()),
            installed: true,
            enabled: true,
            github_works: true,
            location: Some(dir.path().to_path_buf()),
            ..Fake::default()
        };
        let waiting = Ctx {
            program: Some(program),
            ..ctx()
        };
        let did = converge(&mut claude, &waiting, Installed::On, true).unwrap();
        assert_eq!(
            claude.log.iter().any(|c| c.starts_with("plugin update")),
            updates,
            "program {program:?}: {did}"
        );
        assert!(
            claude
                .log
                .iter()
                .any(|c| c.starts_with("plugin marketplace update")),
            "the marketplace is fetched either way"
        );
    }
}

/// With nothing to install from, the failure is said, so the Plugins page shows it.
#[test]
fn an_install_with_no_source_says_so() {
    let mut claude = Fake::default();
    let no_copy = Ctx {
        bundled: None,
        ..ctx()
    };
    let why = converge(&mut claude, &no_copy, Installed::No, false).unwrap_err();
    assert!(why.contains("could not be reached"), "{why}");
}

/// The plugin runs the Inbrowse the engine says it uses, while that file is there; else the bundled reader.
#[test]
fn the_plugin_runs_the_engines_inbrowse_when_there_is_one() {
    let dir = TestDir::new("inbrowse-in-use");
    let downloaded = dir.path().join("inbrowse");
    std::fs::write(&downloaded, b"x").unwrap();
    let bundled_reader = Path::new("web-reader");

    let text = json!({ "bin": downloaded.to_string_lossy(), "version": "0.4.1" }).to_string();
    let used = read_in_use(&text).unwrap();
    assert_eq!(used.version, Some((0, 4, 1)));
    assert_eq!(
        choose_reader(Some(&used), bundled_reader),
        downloaded,
        "the updated download"
    );

    std::fs::remove_file(&downloaded).unwrap();
    assert_eq!(
        choose_reader(Some(&used), bundled_reader),
        bundled_reader,
        "a download that is gone"
    );
    assert_eq!(
        choose_reader(None, bundled_reader),
        bundled_reader,
        "no word from the engine"
    );

    assert!(read_in_use("not json").is_none());
    assert!(read_in_use(r#"{ "bin": "" }"#).is_none());
    assert_eq!(
        read_in_use(r#"{ "bin": "p", "version": null }"#)
            .unwrap()
            .version,
        None
    );
}

/// Versions are read as the engine and the plugin write them.
#[test]
fn a_version_is_three_numbers() {
    assert_eq!(version_of("0.4.0"), Some((0, 4, 0)));
    assert_eq!(version_of("v0.4.1"), Some((0, 4, 1)));
    assert_eq!(version_of("0.4.0-dev+abc1234"), Some((0, 4, 0)));
    assert_eq!(version_of("1.10.2"), Some((1, 10, 2)));
    for not_one in ["", "latest", "0.4", "0.4.0.1"] {
        assert_eq!(version_of(not_one), None, "{not_one}");
    }
}

/// The settings that name the sources are there, and the bundled release is pinned in them, not in code.
#[test]
fn the_settings_name_the_github_source_and_the_bundled_release() {
    assert_eq!(github(), "incordai/Inbrowse");
    assert_eq!(marketplace_name(), "inbrowse");
    assert!(id().ends_with(&format!("@{}", marketplace_name())));
    let tag = crate::memory_engine::settings().setup_sources["tools"]["inbrowse"]["bundled_tag"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    assert_eq!(
        version_of(&tag),
        Some((0, 4, 0)),
        "the bundled release is pinned in the settings file"
    );
    assert!(seconds("reach_secs", 1) >= Duration::from_secs(1));
}
