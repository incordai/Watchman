// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Only one Watchman app per machine (the owner, 2026-11-13: duplicate apps).
//!
//! macOS knows every copy of the app it has seen, each registered in Launch
//! Services under the one bundle id: the installed app, a build's own bundle,
//! an old copy since moved or deleted. Spotlight, links and notifications may
//! then open any of them. So:
//!
//! - The INSTALLED app, at its start, takes every other registration of
//!   `ai.incord.watchman` out of Launch Services (`lsregister -u`) and then
//!   collects what is left of gone ones (`lsregister -gc`), once. It never
//!   deletes a file: a build's bundle stays on disk as the next build's cache.
//! - A copy that is NOT the installed app, launched while an installed one
//!   exists, opens the installed one and quits (on every OS: the installed app
//!   is `/Applications/Watchman.app` or `~/Applications/Watchman.app` on macOS,
//!   `%LOCALAPPDATA%\Watchman\watchman.exe` on Windows, `/usr/bin/watchman` on
//!   Linux). Windows and Linux keep no list of copies to clean.
//! - A dev build (`cargo tauri dev`, any debug build) or a launch with
//!   `WATCHMAN_DEV` set does neither: it runs as it is and touches no
//!   registration. The dev bundle has its own id (`macos.rs` DEV_BUNDLE_ID).
//!
//! The decision is `decide`; the Launch Services calls are behind `Registry`,
//! so both are tested without touching the machine's own list.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// The id every copy of the app is registered under (tauri.conf.json `identifier`).
#[cfg(any(target_os = "macos", test))]
pub(crate) const BUNDLE_ID: &str = "ai.incord.watchman";

/// Set (to anything but `0`) to run a copy as a dev build: no hand-off, no clean-up.
const DEV_ENV: &str = "WATCHMAN_DEV";

/// What this launch does about the other copies.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Start {
    /// This is the installed app: the other registrations of its id are taken out.
    Clean { installed: PathBuf },
    /// A copy while the installed app exists: the installed one is opened and this one quits.
    HandOff { installed: PathBuf },
    /// A dev build, or no installed app: nothing is changed.
    Stay,
}

/// The decision for a launch from `running` (the app's bundle on macOS, its
/// executable elsewhere) when the installed app is at `installed`, if anywhere.
pub(crate) fn decide(dev: bool, running: &Path, installed: Option<&Path>) -> Start {
    match installed {
        _ if dev => Start::Stay,
        // macOS runs a quarantined app from a random read-only place: there it
        // cannot tell which copy it is, and handing off could open itself again.
        _ if is_translocated(running) => Start::Stay,
        None => Start::Stay,
        Some(installed) if same_place(running, installed) => Start::Clean {
            installed: installed.to_path_buf(),
        },
        Some(installed) => Start::HandOff {
            installed: installed.to_path_buf(),
        },
    }
}

/// Whether macOS runs this copy from App Translocation's random place.
fn is_translocated(running: &Path) -> bool {
    running
        .components()
        .any(|part| part.as_os_str() == "AppTranslocation")
}

/// A debug build is a dev build; so is a launch with `WATCHMAN_DEV` set to anything but `0`.
pub(crate) fn is_dev(debug_build: bool, env: Option<&str>) -> bool {
    debug_build || env.is_some_and(|value| !value.trim().is_empty() && value.trim() != "0")
}

/// Two paths name one place: the same file once links are followed, or the
/// same text when either is not there to follow.
fn same_place(a: &Path, b: &Path) -> bool {
    let real = |path: &Path| std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    real(a) == real(b)
}

/// The `.app` an executable runs from (`X.app/Contents/MacOS/<exe>`), if it is in one.
pub(crate) fn bundle_of(exe: &Path) -> Option<PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let app = contents.parent()?;
    let named = |path: &Path, name: &str| path.file_name().is_some_and(|n| n == name);
    (named(macos, "MacOS")
        && named(contents, "Contents")
        && app.extension().is_some_and(|e| e == "app"))
    .then(|| app.to_path_buf())
}

/// Where this copy is, as the installed app's place is spelt: its bundle if it
/// runs from one, else its executable.
fn app_location(exe: &Path) -> PathBuf {
    bundle_of(exe).unwrap_or_else(|| exe.to_path_buf())
}

/// The first of `candidates` that is there.
pub(crate) fn first_present(candidates: &[PathBuf]) -> Option<PathBuf> {
    candidates.iter().find(|path| path.exists()).cloned()
}

/// Where an installed Watchman is, in the order looked at.
fn installed_candidates() -> Vec<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let mut places = vec![PathBuf::from("/Applications/Watchman.app")];
        if let Some(home) = std::env::var_os("HOME") {
            places.push(PathBuf::from(home).join("Applications/Watchman.app"));
        }
        places
    }
    #[cfg(windows)]
    {
        std::env::var_os("LOCALAPPDATA")
            .map(|dir| PathBuf::from(dir).join("Watchman").join("watchman.exe"))
            .into_iter()
            .collect()
    }
    #[cfg(target_os = "linux")]
    {
        vec![PathBuf::from("/usr/bin/watchman")]
    }
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    {
        Vec::new()
    }
}

/// Opens the installed app with this launch's arguments.
fn open_installed(installed: &Path, args: &[OsString]) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let mut open = std::process::Command::new("/usr/bin/open");
        open.arg("-a").arg(installed);
        if !args.is_empty() {
            open.arg("--args").args(args);
        }
        let status = open.status().map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("open exited with {status}"))
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        std::process::Command::new(installed)
            .args(args)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

static START: OnceLock<Start> = OnceLock::new();

/// At launch, before the app starts (`main.rs`, not for `watchman serve`): a
/// copy that is not the installed app opens the installed one and quits. If the
/// installed one cannot be opened, this copy runs and says why.
pub fn hand_off_if_copy() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let dev = is_dev(
        cfg!(debug_assertions),
        std::env::var(DEV_ENV).ok().as_deref(),
    );
    let installed = first_present(&installed_candidates());
    let start = decide(dev, &app_location(&exe), installed.as_deref());
    if let Start::HandOff { installed } = &start {
        let args: Vec<OsString> = std::env::args_os().skip(1).collect();
        match open_installed(installed, &args) {
            Ok(()) => {
                eprintln!(
                    "watchman: the installed app is {}; opened it, this copy quits",
                    installed.display()
                );
                std::process::exit(0);
            }
            Err(e) => eprintln!(
                "watchman: could not open the installed app at {}: {e}; this copy runs",
                installed.display()
            ),
        }
    }
    let _ = START.set(start);
}

/// In setup, once the log is open: what this launch decided, and on macOS the
/// installed app's clean-up of the other registrations, on its own thread
/// (`lsregister -dump` takes a moment).
pub(crate) fn clean_up_registrations() {
    let Some(start) = START.get().cloned() else {
        return;
    };
    match start {
        Start::Clean { installed } => {
            crate::app_log::line("single_app.installed", &installed.display().to_string());
            #[cfg(target_os = "macos")]
            std::thread::spawn(move || {
                let detail = match clean_registrations(&LaunchServices, &installed) {
                    Ok(cleanup) => cleanup.describe(),
                    Err(e) => format!("could not read the registrations: {e}"),
                };
                crate::app_log::line("single_app.clean", &detail);
            });
        }
        Start::HandOff { installed } => crate::app_log::line(
            "single_app.copy",
            &format!(
                "could not hand off to {}; this copy runs",
                installed.display()
            ),
        ),
        Start::Stay => crate::app_log::line(
            "single_app.stay",
            "a dev build or no installed app: registrations untouched",
        ),
    }
}

/// The OS's list of the apps it knows, by bundle id (Launch Services on macOS).
#[cfg(any(target_os = "macos", test))]
pub(crate) trait Registry {
    /// Every app registered under `bundle_id`, whether its files are still there or not.
    fn registered(&self, bundle_id: &str) -> Result<Vec<PathBuf>, String>;
    /// Takes `app` out of the list; its files stay.
    fn unregister(&self, app: &Path) -> Result<(), String>;
    /// Drops what is left of apps that are gone.
    fn collect_garbage(&self) -> Result<(), String>;
}

/// What a clean-up did.
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Cleanup {
    /// Registrations of the installed app itself, left as they are.
    pub kept: usize,
    pub unregistered: Vec<PathBuf>,
    /// Each with why it could not be taken out.
    pub failed: Vec<String>,
    /// Whether the garbage collection ran, and how it ended.
    pub collected: Option<Result<(), String>>,
}

#[cfg(any(target_os = "macos", test))]
impl Cleanup {
    fn describe(&self) -> String {
        let removed: Vec<String> = self
            .unregistered
            .iter()
            .map(|path| path.display().to_string())
            .collect();
        format!(
            "kept={} unregistered=[{}] failed=[{}] gc={}",
            self.kept,
            removed.join(", "),
            self.failed.join(", "),
            match &self.collected {
                None => "not needed".to_string(),
                Some(Ok(())) => "done".to_string(),
                Some(Err(e)) => format!("failed: {e}"),
            }
        )
    }
}

/// Takes every registration of the app's id but the installed app's out of
/// `registry`, then collects garbage once if there was any other.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn clean_registrations(
    registry: &impl Registry,
    installed: &Path,
) -> Result<Cleanup, String> {
    let mut cleanup = Cleanup::default();
    for app in registry.registered(BUNDLE_ID)? {
        if same_place(&app, installed) {
            cleanup.kept += 1;
            continue;
        }
        match registry.unregister(&app) {
            Ok(()) => cleanup.unregistered.push(app),
            Err(e) => cleanup.failed.push(format!("{}: {e}", app.display())),
        }
    }
    if !cleanup.unregistered.is_empty() || !cleanup.failed.is_empty() {
        cleanup.collected = Some(registry.collect_garbage());
    }
    Ok(cleanup)
}

/// The apps registered under `bundle_id` in the text of `lsregister -dump`:
/// records split by lines of dashes, each with a `path:` and an `identifier:`
/// whose values may end in a reference such as ` (0x1a2b)`.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn registrations_in_dump(dump: &str, bundle_id: &str) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = Vec::new();
    let mut path: Option<&str> = None;
    let mut identifier: Option<&str> = None;
    for line in dump.lines() {
        let line = line.trim_end();
        if line.len() >= 8 && line.chars().all(|c| c == '-') {
            keep_record(&mut found, path.take(), identifier.take(), bundle_id);
        } else if let Some(value) = dump_field(line, "path:") {
            path.get_or_insert(value);
        } else if let Some(value) = dump_field(line, "identifier:") {
            identifier.get_or_insert(value);
        }
    }
    keep_record(&mut found, path, identifier, bundle_id);
    found
}

/// Adds a record's app to `found` when it is an app of `bundle_id` not already there.
#[cfg(any(target_os = "macos", test))]
fn keep_record(
    found: &mut Vec<PathBuf>,
    path: Option<&str>,
    identifier: Option<&str>,
    bundle_id: &str,
) {
    if let (Some(app), Some(id)) = (path, identifier) {
        if id == bundle_id
            && app.ends_with(".app")
            && !found.iter().any(|known| known == Path::new(app))
        {
            found.push(PathBuf::from(app));
        }
    }
}

/// A record's field value, without the reference the dump may put after it.
#[cfg(any(target_os = "macos", test))]
fn dump_field<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let value = line.strip_prefix(key)?.trim();
    let without_ref = value
        .strip_suffix(')')
        .and_then(|rest| rest.rsplit_once(" (0x"))
        .filter(|(_, hex)| !hex.is_empty() && hex.chars().all(|c| c.is_ascii_hexdigit()))
        .map(|(kept, _)| kept.trim_end());
    Some(without_ref.unwrap_or(value)).filter(|value| !value.is_empty())
}

/// Launch Services, through its own command line tool.
#[cfg(target_os = "macos")]
struct LaunchServices;

#[cfg(target_os = "macos")]
const LSREGISTER: &str =
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

#[cfg(target_os = "macos")]
fn lsregister(args: &[&std::ffi::OsStr]) -> Result<Vec<u8>, String> {
    let out = std::process::Command::new(LSREGISTER)
        .args(args)
        .output()
        .map_err(|e| format!("lsregister: {e}"))?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(format!(
            "lsregister exited with {}: {}",
            out.status,
            String::from_utf8_lossy(&out.stderr).trim()
        ))
    }
}

#[cfg(target_os = "macos")]
impl Registry for LaunchServices {
    fn registered(&self, bundle_id: &str) -> Result<Vec<PathBuf>, String> {
        let dump = lsregister(&["-dump".as_ref()])?;
        Ok(registrations_in_dump(
            &String::from_utf8_lossy(&dump),
            bundle_id,
        ))
    }

    fn unregister(&self, app: &Path) -> Result<(), String> {
        lsregister(&["-u".as_ref(), app.as_os_str()]).map(|_| ())
    }

    fn collect_garbage(&self) -> Result<(), String> {
        lsregister(&["-gc".as_ref()]).map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;
    use std::cell::RefCell;

    #[test]
    fn a_dev_build_never_hands_off_or_cleans() {
        let dir = TestDir::new("single-app-dev");
        let installed = dir.join("Watchman.app");
        std::fs::create_dir_all(&installed).unwrap();
        assert_eq!(decide(true, &installed, Some(&installed)), Start::Stay);
        assert_eq!(
            decide(true, &dir.join("build/Watchman.app"), Some(&installed)),
            Start::Stay
        );
    }

    #[test]
    fn the_installed_app_cleans_and_a_copy_hands_off_to_it() {
        let dir = TestDir::new("single-app-decide");
        let installed = dir.join("Applications/Watchman.app");
        let build = dir.join("target/release/bundle/macos/Watchman.app");
        std::fs::create_dir_all(&installed).unwrap();
        std::fs::create_dir_all(&build).unwrap();
        assert_eq!(
            decide(false, &installed, Some(&installed)),
            Start::Clean {
                installed: installed.clone()
            }
        );
        // The same place spelt another way is still the installed app.
        let spelt = dir.join("Applications/../Applications/Watchman.app");
        assert_eq!(
            decide(false, &spelt, Some(&installed)),
            Start::Clean {
                installed: installed.clone()
            }
        );
        assert_eq!(
            decide(false, &build, Some(&installed)),
            Start::HandOff {
                installed: installed.clone()
            }
        );
    }

    #[test]
    fn with_no_installed_app_a_copy_runs_as_it_is() {
        assert_eq!(
            decide(false, Path::new("/tmp/build/Watchman.app"), None),
            Start::Stay
        );
    }

    #[test]
    fn a_translocated_copy_never_hands_off_so_it_cannot_open_itself_again() {
        let dir = TestDir::new("single-app-translocated");
        let installed = dir.join("Watchman.app");
        std::fs::create_dir_all(&installed).unwrap();
        let translocated =
            Path::new("/private/var/folders/x/T/AppTranslocation/1234-ABCD/d/Watchman.app");
        assert_eq!(decide(false, translocated, Some(&installed)), Start::Stay);
    }

    #[test]
    fn a_dev_build_is_a_debug_build_or_one_with_the_flag() {
        assert!(is_dev(true, None));
        assert!(is_dev(false, Some("1")));
        assert!(is_dev(false, Some("yes")));
        assert!(!is_dev(false, None));
        assert!(!is_dev(false, Some("0")));
        assert!(!is_dev(false, Some(" ")));
    }

    #[test]
    fn finds_the_bundle_an_executable_runs_from() {
        assert_eq!(
            bundle_of(Path::new(
                "/Applications/Watchman.app/Contents/MacOS/watchman"
            )),
            Some(PathBuf::from("/Applications/Watchman.app"))
        );
        assert_eq!(bundle_of(Path::new("/usr/bin/watchman")), None);
        assert_eq!(bundle_of(Path::new("/x/target/release/watchman")), None);
        assert_eq!(
            bundle_of(Path::new("/x/Watchman/Contents/MacOS/watchman")),
            None
        );
        assert_eq!(
            app_location(Path::new("/usr/bin/watchman")),
            PathBuf::from("/usr/bin/watchman")
        );
    }

    #[test]
    fn the_installed_app_is_the_first_place_that_is_there() {
        let dir = TestDir::new("single-app-places");
        let user = dir.join("home/Applications/Watchman.app");
        std::fs::create_dir_all(&user).unwrap();
        let system = dir.join("Applications/Watchman.app");
        assert_eq!(
            first_present(&[system.clone(), user.clone()]),
            Some(user.clone())
        );
        std::fs::create_dir_all(&system).unwrap();
        assert_eq!(first_present(&[system.clone(), user]), Some(system));
        assert_eq!(first_present(&[dir.join("nowhere.app")]), None);
    }

    const DUMP: &str = "\
Checking data integrity......done.
Status: Database is seeded.
--------------------------------------------------------------------------------
bundle id:                  4120
path:                       /Applications/Watchman.app (0x1a2b)
name:                       Watchman
identifier:                 ai.incord.watchman (0x8e78)
--------------------------------------------------------------------------------
bundle id:                  4188
path:                       /Users/me/Desktop/Projects/wt/x (copy)/src-tauri/target/release/bundle/macos/Watchman.app (0x1c3c)
identifier:                 ai.incord.watchman
--------------------------------------------------------------------------------
bundle id:                  4190
path:                       /Volumes/Watchman/Watchman.app
identifier:                 ai.incord.watchman (0x8e78)
--------------------------------------------------------------------------------
bundle id:                  301
path:                       /Applications/Safari.app (0x9a4)
identifier:                 com.apple.Safari (0x77)
--------------------------------------------------------------------------------
bundle id:                  4200
path:                       /Applications/Watchman Dev.app
identifier:                 com.watchman.desktop
--------------------------------------------------------------------------------
claim id:                   88
identifier:                 ai.incord.watchman
--------------------------------------------------------------------------------
bundle id:                  4120
path:                       /Applications/Watchman.app (0x1a2b)
identifier:                 ai.incord.watchman (0x8e78)
";

    #[test]
    fn reads_every_registration_of_the_id_from_the_dump() {
        assert_eq!(
            registrations_in_dump(DUMP, BUNDLE_ID),
            vec![
                PathBuf::from("/Applications/Watchman.app"),
                PathBuf::from("/Users/me/Desktop/Projects/wt/x (copy)/src-tauri/target/release/bundle/macos/Watchman.app"),
                PathBuf::from("/Volumes/Watchman/Watchman.app"),
            ]
        );
        assert_eq!(
            registrations_in_dump(DUMP, "com.apple.Safari"),
            vec![PathBuf::from("/Applications/Safari.app")]
        );
        assert!(registrations_in_dump("", BUNDLE_ID).is_empty());
    }

    /// Launch Services as a list in memory, saying what was asked of it.
    struct FakeRegistry {
        apps: Result<Vec<PathBuf>, String>,
        refuse: Option<PathBuf>,
        calls: RefCell<Vec<String>>,
    }

    impl FakeRegistry {
        fn with(apps: &[&str]) -> Self {
            FakeRegistry {
                apps: Ok(apps.iter().map(PathBuf::from).collect()),
                refuse: None,
                calls: RefCell::new(Vec::new()),
            }
        }
        fn calls(&self) -> Vec<String> {
            self.calls.borrow().clone()
        }
    }

    impl Registry for FakeRegistry {
        fn registered(&self, bundle_id: &str) -> Result<Vec<PathBuf>, String> {
            self.calls.borrow_mut().push(format!("dump {bundle_id}"));
            self.apps.clone()
        }
        fn unregister(&self, app: &Path) -> Result<(), String> {
            self.calls
                .borrow_mut()
                .push(format!("-u {}", app.display()));
            if self.refuse.as_deref() == Some(app) {
                Err("refused".into())
            } else {
                Ok(())
            }
        }
        fn collect_garbage(&self) -> Result<(), String> {
            self.calls.borrow_mut().push("-gc".into());
            Ok(())
        }
    }

    #[test]
    fn takes_out_every_other_registration_and_collects_garbage_once() {
        let registry = FakeRegistry::with(&[
            "/Applications/Watchman.app",
            "/b/Watchman.app",
            "/gone/Watchman.app",
        ]);
        let cleanup =
            clean_registrations(&registry, Path::new("/Applications/Watchman.app")).unwrap();
        assert_eq!(cleanup.kept, 1);
        assert_eq!(
            cleanup.unregistered,
            vec![
                PathBuf::from("/b/Watchman.app"),
                PathBuf::from("/gone/Watchman.app")
            ]
        );
        assert_eq!(cleanup.collected, Some(Ok(())));
        assert_eq!(
            registry.calls(),
            vec![
                "dump ai.incord.watchman",
                "-u /b/Watchman.app",
                "-u /gone/Watchman.app",
                "-gc"
            ]
        );
        assert!(cleanup.describe().contains("gc=done"));
    }

    #[test]
    fn leaves_the_list_alone_when_only_the_installed_app_is_in_it() {
        let registry = FakeRegistry::with(&["/Applications/Watchman.app"]);
        let cleanup =
            clean_registrations(&registry, Path::new("/Applications/Watchman.app")).unwrap();
        assert_eq!(
            cleanup,
            Cleanup {
                kept: 1,
                ..Cleanup::default()
            }
        );
        assert_eq!(registry.calls(), vec!["dump ai.incord.watchman"]);
        assert!(cleanup.describe().contains("gc=not needed"));
    }

    #[test]
    fn goes_on_past_a_registration_it_cannot_take_out_and_reports_it() {
        let mut registry = FakeRegistry::with(&["/a/Watchman.app", "/b/Watchman.app"]);
        registry.refuse = Some(PathBuf::from("/a/Watchman.app"));
        let cleanup =
            clean_registrations(&registry, Path::new("/Applications/Watchman.app")).unwrap();
        assert_eq!(cleanup.unregistered, vec![PathBuf::from("/b/Watchman.app")]);
        assert_eq!(cleanup.failed, vec!["/a/Watchman.app: refused".to_string()]);
        assert_eq!(registry.calls().last().map(String::as_str), Some("-gc"));
    }

    #[test]
    fn changes_nothing_when_the_list_cannot_be_read() {
        let registry = FakeRegistry {
            apps: Err("no lsregister".into()),
            refuse: None,
            calls: RefCell::new(Vec::new()),
        };
        assert_eq!(
            clean_registrations(&registry, Path::new("/Applications/Watchman.app")),
            Err("no lsregister".into())
        );
        assert_eq!(registry.calls(), vec!["dump ai.incord.watchman"]);
    }
}
