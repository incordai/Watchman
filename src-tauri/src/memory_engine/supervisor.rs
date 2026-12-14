// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The OS service that keeps the memory engine running whether Watchman is
//! open or not: a Task Scheduler task on Windows, a LaunchAgent on macOS, a
//! systemd user unit on Linux. Each starts the engine at log-on and starts it
//! again if it stops, with exactly the environment in `memory-engine.json`.
//!
//! The definitions are built by plain functions (`windows_launcher`,
//! `windows_task_xml`, `macos_plist`, `linux_unit`) so tests read what is
//! written; `register` and `start` hand them to the OS. Called by
//! `memory_engine/host.rs` (`SystemOps`). The installer's hooks
//! (`src-tauri/windows/hooks.nsh`) stop, disable and remove the same task by
//! the same name, read from the same settings at build time.
//!
//! Replaces what the Incord Memory app did (`incord-dashboard/src-tauri/src/
//! lib.rs` ensure_service_supervisor): its Windows task had no repeat, so a
//! dead engine stayed dead until the next log-on, and its app-started engine
//! ran with a different environment from the task's. Here one definition is
//! the only starter.

use std::path::Path;

use super::config::EngineConfig;

/// Text for a `set "K=V"` line in a batch file: `%` doubled so cmd does not
/// expand it. A value cmd cannot carry inside quotes is refused.
fn batch_value(v: &str) -> Result<String, String> {
    if v.contains(['"', '\r', '\n']) {
        return Err(format!(
            "an engine setting can't hold a quote or a line break: {v:?}"
        ));
    }
    Ok(v.replace('%', "%%"))
}

/// The batch file the task runs: the environment, a guard that leaves an
/// engine already serving alone, the console log rolled past its limit, then
/// the engine in the background with what it prints appended to the console
/// log. The engine writes its own log itself (`MEMORY_LOG_PATH`, from
/// `log_file`); what it prints is only a crash's output.
///
/// The guard asks for a process of the engine's image whose command line
/// carries `serve`: every agent hook runs the same file (`<exe> hook …`), so
/// the image name alone would find a hook and skip starting a dead engine.
/// If PowerShell fails the script starts the engine anyway; the engine itself
/// exits cleanly when the address is already served.
pub fn windows_launcher(cfg: &EngineConfig, engine: &Path) -> Result<String, String> {
    let mut script = String::from("@echo off\r\n");
    for (k, v) in &cfg.env {
        script.push_str(&format!("set \"{k}={}\"\r\n", batch_value(v)?));
    }
    let image = cfg.file_name();
    let serve = cfg.commands.serve.join(" ");
    let first = cfg.commands.serve.first().cloned().unwrap_or_default();
    script.push_str(&format!(
        "powershell -NoProfile -NonInteractive -Command \"if (Get-CimInstance Win32_Process -Filter 'Name=''{image}''' | Where-Object {{ $_.CommandLine -match '\\s{first}(\\s|$)' }}) {{ exit 0 }} else {{ exit 1 }}\" >nul 2>&1 && exit /b 0\r\n"
    ));
    let log = batch_value(&cfg.console_log.display().to_string())?;
    script.push_str(&format!(
        "for %%A in (\"{log}\") do if exist \"{log}\" if %%~zA GTR {} move /Y \"{log}\" \"{log}.1\" >nul 2>&1\r\n",
        cfg.log_roll_bytes
    ));
    let exe = batch_value(&engine.display().to_string())?;
    script.push_str(&format!(
        "start \"\" /b cmd /c \"\"{exe}\" {serve} >> \"{log}\" 2>&1\"\r\n"
    ));
    Ok(script)
}

/// The script that runs the batch file with no console window.
pub fn windows_hidden_launcher(launcher: &Path) -> String {
    let path = launcher.display().to_string().replace('"', "\"\"");
    format!("CreateObject(\"Wscript.Shell\").Run \"\"\"{path}\"\"\", 0, False\r\n")
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// The task: at `user`'s log-on, and on the clock every `windows_repeat`, run
/// the hidden launcher, which starts the engine only when none is serving. One
/// run at a time; a failed run is retried. As the user, with their own rights
/// (no elevation).
///
/// TWO TRIGGERS, because a log-on trigger's repeat runs only after a log-on:
/// a task created mid-session (Watchman's first launch) or disabled and enabled
/// again (every install, `windows/hooks.nsh`) had no next run until the user
/// next logged on, so an engine that crashed stayed down — seen 2026-10-13 after
/// the 1.0.2 install. The clock trigger repeats from `windows_repeat_from`
/// whatever the log-on history; the log-on trigger starts the engine at once.
pub fn windows_task_xml(cfg: &EngineConfig, user: &str) -> String {
    let s = &cfg.supervisor;
    let user = xml_escape(user);
    let repeat = xml_escape(&s.windows_repeat);
    let repeat_from = xml_escape(&s.windows_repeat_from);
    let vbs = xml_escape(&s.windows_hidden_launcher.display().to_string());
    let name = xml_escape(&s.windows_task);
    let count = s.windows_restart_count;
    format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Author>Watchman</Author>
    <Description>{name}: keeps the memory engine running.</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>{user}</UserId>
      <Repetition>
        <Interval>{repeat}</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
    </LogonTrigger>
    <TimeTrigger>
      <Enabled>true</Enabled>
      <StartBoundary>{repeat_from}</StartBoundary>
      <Repetition>
        <Interval>{repeat}</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>{user}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RestartOnFailure>
      <Interval>{repeat}</Interval>
      <Count>{count}</Count>
    </RestartOnFailure>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>wscript.exe</Command>
      <Arguments>//nologo "{vbs}"</Arguments>
    </Exec>
  </Actions>
</Task>
"#
    )
}

/// `text` as UTF-16 little-endian with its byte-order mark: the encoding
/// `schtasks /create /xml` reads.
pub fn utf16le_with_bom(text: &str) -> Vec<u8> {
    let mut bytes = vec![0xFF, 0xFE];
    for unit in text.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    bytes
}

fn unix_service_path(cfg: &EngineConfig) -> String {
    let mut entries: Vec<String> = Vec::new();
    // Derive user home from `cfg.console_log` (`~/.incord/engine-service.log`) or `HOME` so
    // background checks (`cargo`, `insi`, `node`, `npm`, `python3`, `gh`) work under launchd/systemd.
    let home = cfg
        .console_log
        .parent()
        .and_then(|p| p.parent())
        .map(|p| p.to_path_buf())
        .or_else(|| std::env::var_os("HOME").map(std::path::PathBuf::from));
    if let Some(h) = home {
        let hs = h.display().to_string();
        if !hs.is_empty() && hs != "/" {
            entries.push(format!("{hs}/.cargo/bin"));
            entries.push(format!("{hs}/.local/bin"));
        }
    }
    for dir in [
        "/opt/homebrew/bin",
        "/opt/homebrew/sbin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
    ] {
        entries.push(dir.to_string());
    }
    entries.join(":")
}

/// The LaunchAgent: started at log-in and kept alive, its output in the log.
pub fn macos_plist(cfg: &EngineConfig, engine: &Path) -> String {
    let esc = |s: &str| xml_escape(s);
    let mut args = format!(
        "    <string>{}</string>\n",
        esc(&engine.display().to_string())
    );
    for a in &cfg.commands.serve {
        args.push_str(&format!("    <string>{}</string>\n", esc(a)));
    }
    let mut env: String = cfg
        .env
        .iter()
        .map(|(k, v)| format!("    <key>{}</key><string>{}</string>\n", esc(k), esc(v)))
        .collect();
    if !cfg.env.iter().any(|(k, _)| k == "PATH") {
        let path_val = unix_service_path(cfg);
        env.push_str(&format!(
            "    <key>PATH</key><string>{}</string>\n",
            esc(&path_val)
        ));
    }
    let log = esc(&cfg.console_log.display().to_string());
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>{label}</string>
  <key>ProgramArguments</key><array>
{args}  </array>
  <key>EnvironmentVariables</key><dict>
{env}  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>{log}</string>
  <key>StandardErrorPath</key><string>{log}</string>
</dict></plist>
"#,
        label = esc(&cfg.supervisor.macos_label),
    )
}

/// The systemd user unit: started with the user's session, restarted when it
/// stops.
pub fn linux_unit(cfg: &EngineConfig, engine: &Path) -> String {
    // systemd's own quoting: each value in double quotes, `\` and `"` escaped.
    let quote = |s: &str| format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""));
    let exec = std::iter::once(engine.display().to_string())
        .chain(cfg.commands.serve.iter().cloned())
        .map(|a| quote(&a))
        .collect::<Vec<_>>()
        .join(" ");
    let mut env: String = cfg
        .env
        .iter()
        .map(|(k, v)| format!("Environment={}\n", quote(&format!("{k}={v}"))))
        .collect();
    if !cfg.env.iter().any(|(k, _)| k == "PATH") {
        let path_val = unix_service_path(cfg);
        env.push_str(&format!(
            "Environment={}\n",
            quote(&format!("PATH={path_val}"))
        ));
    }
    format!(
        "[Unit]\nDescription=Incord memory engine\nAfter=network-online.target\n\n\
         [Service]\nType=simple\nExecStart={exec}\n{env}Restart=always\nRestartSec={}\n\n\
         [Install]\nWantedBy=default.target\n",
        cfg.supervisor.linux_restart_secs
    )
}

fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    std::fs::write(path, bytes).map_err(|e| format!("{}: {e}", path.display()))
}

/// Run an OS tool with no console window; its error text when it fails.
fn run(program: &str, args: &[&str]) -> Result<(), String> {
    let mut cmd = std::process::Command::new(program);
    cmd.args(args);
    crate::hide_window_console(&mut cmd);
    let out = cmd.output().map_err(|e| format!("{program}: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&out.stderr).trim().to_string();
    let said = if said.is_empty() {
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    } else {
        said
    };
    Err(format!(
        "{program} {} failed ({}): {said}",
        args.join(" "),
        out.status
    ))
}

#[cfg(target_os = "macos")]
fn launchd_is_healthy(label: &str) -> bool {
    let mut cmd = std::process::Command::new("launchctl");
    cmd.args(["print", label]);
    let Ok(out) = cmd.output() else {
        return false;
    };
    if !out.status.success() {
        return false;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    !text.contains("spawn failed") && !text.contains("needs LWCR update")
}

/// Whether the definition on disk is the one wanted, byte for byte: then the OS
/// has nothing to change and a running service need not be stopped to be registered.
pub fn service_is_current(on_disk: Option<&str>, wanted: &str) -> bool {
    on_disk == Some(wanted)
}

/// What it takes to stop and remove the OS service an engine installed under the old name
/// registered: OS commands (each may fail, because the service may not exist) and the files it
/// wrote. As plain data so tests read it; `remove_old` runs it. For machines installed under
/// the old name; goes in the release after this one.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Removal {
    pub commands: Vec<Vec<String>>,
    pub files: Vec<std::path::PathBuf>,
}

fn words(list: &[&str]) -> Vec<String> {
    list.iter().map(|w| w.to_string()).collect()
}

/// The old Task Scheduler task, ended and deleted, and its launchers and definition.
pub fn windows_removal(cfg: &EngineConfig) -> Removal {
    let o = &cfg.old;
    if o.windows_task.is_empty() {
        return Removal::default();
    }
    Removal {
        commands: vec![
            words(&["schtasks", "/end", "/tn", &o.windows_task]),
            words(&["schtasks", "/delete", "/f", "/tn", &o.windows_task]),
        ],
        files: vec![
            o.windows_launcher.clone(),
            o.windows_hidden_launcher.clone(),
            o.windows_task_xml.clone(),
        ],
    }
}

/// The old LaunchAgent, booted out of the user's domain `target` (`gui/<uid>`) and its plist
/// removed. Booting it out ends its engine the way the new definition's own replacement does:
/// with the signal the engine treats as a request to stop.
pub fn macos_removal(cfg: &EngineConfig, target: &str) -> Removal {
    let o = &cfg.old;
    if o.macos_label.is_empty() {
        return Removal::default();
    }
    Removal {
        commands: vec![words(&[
            "launchctl",
            "bootout",
            &format!("{target}/{}", o.macos_label),
        ])],
        files: vec![o.macos_plist.clone()],
    }
}

/// The old systemd user unit, disabled and stopped, and its file removed.
pub fn linux_removal(cfg: &EngineConfig) -> Removal {
    let o = &cfg.old;
    if o.linux_unit.is_empty() {
        return Removal::default();
    }
    Removal {
        commands: vec![words(&[
            "systemctl",
            "--user",
            "disable",
            "--now",
            &o.linux_unit,
        ])],
        files: vec![o.linux_unit_file.clone()],
    }
}

/// Run a [`Removal`]: every command, whatever the outcome of the one before (an old service that
/// is not there is the ordinary case), then every file; a file that is already gone is fine.
fn apply(removal: &Removal) {
    for command in &removal.commands {
        if let Some((program, args)) = command.split_first() {
            let args: Vec<&str> = args.iter().map(String::as_str).collect();
            let _ = run(program, &args);
        }
    }
    for file in &removal.files {
        let _ = std::fs::remove_file(file);
    }
}

/// Stop and remove the service an engine installed under the old name registered, when this
/// machine has one, so the engine the new service starts is the only one on the port: a
/// service left behind would start the old engine again the moment it is stopped. Called by
/// [`register`] before it writes the new definition. For machines installed under the old name;
/// goes in the release after this one.
fn remove_old(cfg: &EngineConfig) {
    #[cfg(windows)]
    {
        let o = &cfg.old;
        if !o.windows_task.is_empty()
            && run("schtasks", &["/query", "/tn", &o.windows_task]).is_ok()
        {
            apply(&windows_removal(cfg));
        }
    }
    #[cfg(target_os = "macos")]
    {
        if cfg.old.macos_plist.is_file() {
            if let Ok(uid) = macos_uid() {
                apply(&macos_removal(cfg, &format!("gui/{uid}")));
            }
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if cfg.old.linux_unit_file.is_file() {
            apply(&linux_removal(cfg));
            let _ = run("systemctl", &["--user", "daemon-reload"]);
        }
    }
}

/// Write the service definition for `engine` and register it with the OS,
/// replacing an older one by the same name, and the one an engine installed
/// under the old name registered ([`remove_old`]). Does not start it.
pub fn register(cfg: &EngineConfig, engine: &Path) -> Result<(), String> {
    remove_old(cfg);
    #[cfg(windows)]
    {
        let s = &cfg.supervisor;
        write(
            &s.windows_launcher,
            windows_launcher(cfg, engine)?.as_bytes(),
        )?;
        write(
            &s.windows_hidden_launcher,
            windows_hidden_launcher(&s.windows_launcher).as_bytes(),
        )?;
        write(
            &s.windows_task_xml,
            &utf16le_with_bom(&windows_task_xml(cfg, &windows_user())),
        )?;
        let xml = s.windows_task_xml.display().to_string();
        run(
            "schtasks",
            &["/create", "/f", "/tn", &s.windows_task, "/xml", &xml],
        )
    }
    #[cfg(target_os = "macos")]
    {
        let s = &cfg.supervisor;
        let wanted = macos_plist(cfg, engine);
        let target = format!("gui/{}", macos_uid()?);
        let label = format!("{target}/{}", s.macos_label);
        // A SERVICE THAT IS ALREADY LOADED WITH THIS VERY DEFINITION IS LEFT RUNNING.
        // `bootout` stops the engine; at a login launchd starts it, Watchman starts
        // moments later and registered again, so the engine was killed mid-start,
        // its stores were repaired as "not closed cleanly" and its models loaded a
        // second time (2026-11-05: starts at 12:35:02 and 12:35:12).
        let on_disk = std::fs::read_to_string(&s.macos_plist).ok();
        if service_is_current(on_disk.as_deref(), &wanted) && launchd_is_healthy(&label) {
            return Ok(());
        }
        write(&s.macos_plist, wanted.as_bytes())?;
        // `bootout` returns before launchd has finished unloading; bootstrapping
        // the label mid-teardown fails, so wait (bounded) for it to be gone.
        let _ = run("launchctl", &["bootout", &label]);
        let poll = std::time::Duration::from_millis(cfg.timeouts.poll_ms);
        let deadline =
            std::time::Instant::now() + std::time::Duration::from_secs(cfg.timeouts.stop_wait_secs);
        while run("launchctl", &["print", &label]).is_ok() && std::time::Instant::now() < deadline {
            std::thread::sleep(poll);
        }
        let plist = s.macos_plist.display().to_string();
        run("launchctl", &["bootstrap", &target, &plist])
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let s = &cfg.supervisor;
        write(&s.linux_unit_file, linux_unit(cfg, engine).as_bytes())?;
        run("systemctl", &["--user", "daemon-reload"])?;
        run("systemctl", &["--user", "enable", &s.linux_unit])
    }
}

/// Start the registered service now.
pub fn start(cfg: &EngineConfig) -> Result<(), String> {
    #[cfg(windows)]
    {
        run("schtasks", &["/run", "/tn", &cfg.supervisor.windows_task])
    }
    #[cfg(target_os = "macos")]
    {
        let label = format!("gui/{}/{}", macos_uid()?, cfg.supervisor.macos_label);
        run("launchctl", &["kickstart", &label])
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        run(
            "systemctl",
            &["--user", "restart", &cfg.supervisor.linux_unit],
        )
    }
}

/// `DOMAIN\user`, the account the task runs as.
#[cfg(windows)]
fn windows_user() -> String {
    let user = std::env::var("USERNAME").unwrap_or_default();
    match std::env::var("USERDOMAIN") {
        Ok(domain) if !domain.is_empty() => format!("{domain}\\{user}"),
        _ => user,
    }
}

#[cfg(target_os = "macos")]
fn macos_uid() -> Result<String, String> {
    // SAFETY: getuid has no preconditions and cannot fail.
    Ok(unsafe { libc::getuid() }.to_string())
}

#[cfg(test)]
#[path = "supervisor_tests.rs"]
mod tests;
