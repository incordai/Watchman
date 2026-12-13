; Installer hooks (tauri.conf.json bundle.windows.nsis.installerHooks).
;
; watchman-cli sits beside watchman.exe in $INSTDIR. After installing, its
; folder goes on the user's PATH so a new terminal finds `watchman-cli`; before
; uninstalling, it comes off again. The CLI edits the PATH itself
; (src-tauri/src/runtime/user_path.rs): NSIS string handling would truncate a
; long PATH, and setx does too. Both commands are idempotent, so an update that
; uninstalls and reinstalls leaves exactly one entry.
;
; The memory engine. A build that bundles it (tauri.engine.conf.json) has run
; scripts/stage-engine.mjs, which writes engine.nsh beside this file with the
; engine's file name, its Task Scheduler task and its stop wait, all from
; src-tauri/memory-engine.json. Without that file these steps are left out.
; The task itself is created by the app on its first launch
; (src-tauri/src/memory_engine/supervisor.rs), not here.

!include /NONFATAL "${__FILEDIR__}\engine.nsh"

; Windows refuses to overwrite a running image, and the engine is also the
; program every agent hook runs, so a hook can hold it at any moment. Before
; the files are copied: the task is disabled so it does not start the engine
; again mid-install, the engine is asked to stop (it closes its stores; a
; killed engine walks its whole store on the next start), and the old file is
; renamed aside, which Windows allows for a running image. The renamed copy
; is removed by the next install. No reboot is ever asked for.
!macro NSIS_HOOK_PREINSTALL
!ifdef WATCHMAN_ENGINE_FILE
  nsExec::ExecToLog 'schtasks /Change /TN "${WATCHMAN_ENGINE_TASK}" /DISABLE'
  Pop $0
  IfFileExists "$INSTDIR\${WATCHMAN_ENGINE_FILE}" 0 watchman_engine_absent
    DetailPrint "Stopping the memory engine so it can be replaced…"
    nsExec::ExecToLog '"$INSTDIR\${WATCHMAN_ENGINE_FILE}" ${WATCHMAN_ENGINE_STOP}'
    Pop $0
    ClearErrors
    Delete "$INSTDIR\${WATCHMAN_ENGINE_FILE}.old"
    Rename "$INSTDIR\${WATCHMAN_ENGINE_FILE}" "$INSTDIR\${WATCHMAN_ENGINE_FILE}.old"
    Delete "$INSTDIR\${WATCHMAN_ENGINE_FILE}.old"
    ClearErrors
  watchman_engine_absent:
!ifdef WATCHMAN_OLD_ENGINE_FILE
  ; For machines installed under the old name (the engine was called incord-memory-service):
  ; its task is disabled and its file stopped and renamed aside the same way, so the new engine
  ; never meets the old one on the port. Goes in the release after this one.
  nsExec::ExecToLog 'schtasks /Change /TN "${WATCHMAN_OLD_ENGINE_TASK}" /DISABLE'
  Pop $0
  IfFileExists "$INSTDIR\${WATCHMAN_OLD_ENGINE_FILE}" 0 watchman_old_engine_absent
    DetailPrint "Stopping the memory engine so it can be replaced…"
    nsExec::ExecToLog '"$INSTDIR\${WATCHMAN_OLD_ENGINE_FILE}" ${WATCHMAN_ENGINE_STOP}'
    Pop $0
    ClearErrors
    Delete "$INSTDIR\${WATCHMAN_OLD_ENGINE_FILE}.old"
    Rename "$INSTDIR\${WATCHMAN_OLD_ENGINE_FILE}" "$INSTDIR\${WATCHMAN_OLD_ENGINE_FILE}.old"
    Delete "$INSTDIR\${WATCHMAN_OLD_ENGINE_FILE}.old"
    ClearErrors
  watchman_old_engine_absent:
!endif
  SetRebootFlag false
!endif
!macroend

; An install abandoned after PREINSTALL would leave the task disabled and the
; engine down until someone noticed. Turn it back on.
!ifdef WATCHMAN_ENGINE_FILE
Function .onInstFailed
  nsExec::ExecToLog 'schtasks /Change /TN "${WATCHMAN_ENGINE_TASK}" /ENABLE'
  Pop $0
  nsExec::ExecToLog 'schtasks /Run /TN "${WATCHMAN_ENGINE_TASK}"'
  Pop $0
!ifdef WATCHMAN_OLD_ENGINE_FILE
  ; The old name's task too, for machines installed under it. Goes in the release after this one.
  nsExec::ExecToLog 'schtasks /Change /TN "${WATCHMAN_OLD_ENGINE_TASK}" /ENABLE'
  Pop $0
!endif
FunctionEnd
!endif

; Every install path comes here — a first install, an installer run over an
; older version, a silent /S install and the updater's /UPDATE run alike (the
; template inserts this macro unconditionally at the end of its Install
; section). So the engine's `setup` runs here, at once: a silent install does
; not open Watchman again, and an uninstall-first reinstall has just run
; `unsetup`, so waiting for the next launch left every coding agent without
; its memory server, hooks and rules until the owner happened to open the app
; (2026-10-27). `setup` is idempotent and reads back what it wrote; Watchman
; still runs it on every launch as well.
!macro NSIS_HOOK_POSTINSTALL
  nsExec::ExecToLog '"$INSTDIR\watchman-cli.exe" path add'
!ifdef WATCHMAN_ENGINE_FILE
  ; On an upgrade the task exists: turn it back on and start the new engine.
  ; On a first install there is none yet; Watchman makes it when it opens.
  nsExec::ExecToLog 'schtasks /Change /TN "${WATCHMAN_ENGINE_TASK}" /ENABLE'
  Pop $0
  StrCmp $0 "0" 0 watchman_engine_no_task
    nsExec::ExecToLog 'schtasks /Run /TN "${WATCHMAN_ENGINE_TASK}"'
    Pop $0
  watchman_engine_no_task:
!ifdef WATCHMAN_OLD_ENGINE_FILE
  ; For machines installed under the old name. The old file name is kept as a HARD LINK to the new
  ; engine (the System plugin, which this file already uses, makes it: no second copy of a file this
  ; size, and the same signed bytes; the engine refreshes it at every start). The old task is turned
  ; back on and run, so a machine that has no task by the new name yet is still served by its old one
  ; (it starts the engine through the old name) until Watchman opens and replaces it
  ; (src-tauri/src/memory_engine/supervisor.rs). Goes in the release after this one.
  Delete "$INSTDIR\${WATCHMAN_OLD_ENGINE_FILE}"
  System::Call 'Kernel32::CreateHardLinkW(w "$INSTDIR\${WATCHMAN_OLD_ENGINE_FILE}", w "$INSTDIR\${WATCHMAN_ENGINE_FILE}", i 0)i.r0'
  nsExec::ExecToLog 'schtasks /Change /TN "${WATCHMAN_OLD_ENGINE_TASK}" /ENABLE'
  Pop $0
  StrCmp $0 "0" 0 watchman_old_task_absent
    nsExec::ExecToLog 'schtasks /Run /TN "${WATCHMAN_OLD_ENGINE_TASK}"'
    Pop $0
  watchman_old_task_absent:
!endif
!ifdef WATCHMAN_ENGINE_SETUP
  ; The memory-engine.json `env` Watchman gives setup names the local user
  ; (MEMORY_LOCAL_USER = the OS account). Set the same here when it is not
  ; already set, so a first install links memory to the same user the app would.
  ReadEnvStr $1 MEMORY_LOCAL_USER
  StrCmp $1 "" 0 watchman_user_set
    ReadEnvStr $1 USERNAME
    System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("MEMORY_LOCAL_USER", "$1").r0'
  watchman_user_set:
  DetailPrint "Connecting your coding agents to memory…"
  nsExec::ExecToLog '"$INSTDIR\${WATCHMAN_ENGINE_FILE}" ${WATCHMAN_ENGINE_SETUP}'
  Pop $0
  StrCmp $0 "0" watchman_setup_done
    DetailPrint "Connecting the coding agents did not finish (exit $0); Watchman repeats it when it opens, and the engine repairs what is missing."
  watchman_setup_done:
!endif
!endif
!macroend

; Uninstalling: the engine is stopped, then `unsetup` takes out of every
; coding agent what the engine's `setup` put there (hooks, the memory MCP
; server, rules blocks, skills), so no agent is left calling a program that is
; about to be deleted. It touches only entries carrying the engine's mark,
; copies each file it changes first, and leaves the memory itself alone. It
; refuses (exit 2) while the engine still runs. An auto-update never comes
; here (the installer skips the uninstaller in update mode); a reinstall that
; uninstalls first does, and its install half runs `setup` again at once
; (NSIS_HOOK_POSTINSTALL).
!macro NSIS_HOOK_PREUNINSTALL
  nsExec::ExecToLog '"$INSTDIR\watchman-cli.exe" path remove'
  ; Stop the personal-assistant sidecar so it releases file handles and stops
  ; talking to the memory engine during uninstall.
  nsExec::ExecToLog 'taskkill /F /IM inagent.exe'
  Pop $0
  ; Starting with the computer (src-tauri/src/autostart.rs) ends with the app.
  ; An update reinstalls through the uninstaller too, so only a real
  ; uninstall ($UpdateMode unset) removes it: the owner's choice survives updates.
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Watchman"
  ${EndIf}
!ifdef WATCHMAN_ENGINE_FILE
  nsExec::ExecToLog 'schtasks /End /TN "${WATCHMAN_ENGINE_TASK}"'
  Pop $0
  nsExec::ExecToLog 'schtasks /Change /TN "${WATCHMAN_ENGINE_TASK}" /DISABLE'
  Pop $0
!ifdef WATCHMAN_OLD_ENGINE_FILE
  ; The old name's task too, so it does not start the engine again while it is stopped.
  ; Goes in the release after this one.
  nsExec::ExecToLog 'schtasks /End /TN "${WATCHMAN_OLD_ENGINE_TASK}"'
  Pop $0
  nsExec::ExecToLog 'schtasks /Change /TN "${WATCHMAN_OLD_ENGINE_TASK}" /DISABLE'
  Pop $0
!endif
  IfFileExists "$INSTDIR\${WATCHMAN_ENGINE_FILE}" 0 watchman_engine_gone
    nsExec::ExecToLog '"$INSTDIR\${WATCHMAN_ENGINE_FILE}" ${WATCHMAN_ENGINE_STOP}'
    Pop $0
    ; An engine older than `unsetup` refuses an unknown command with exit 2,
    ; the same code as "still running", so it is asked whether it knows it first.
    nsExec::Exec '"$INSTDIR\${WATCHMAN_ENGINE_FILE}" ${WATCHMAN_ENGINE_UNSETUP} --help'
    Pop $0
    StrCmp $0 "0" watchman_unsetup_known
      DetailPrint "This memory engine cannot disconnect the coding agents; their memory hooks stay in place."
      Goto watchman_engine_gone
    watchman_unsetup_known:
    DetailPrint "Disconnecting your coding agents and git hooks from memory…"
    ; Prefer `--force-stop` so a lingering engine is shut down cleanly instead
    ; of refusing with exit 2; fall back to plain `unsetup` on older engines
    ; that reject `--force-stop` with clap exit 2.
    nsExec::ExecToLog '"$INSTDIR\${WATCHMAN_ENGINE_FILE}" ${WATCHMAN_ENGINE_UNSETUP} --force-stop'
    Pop $0
    StrCmp $0 "0" watchman_engine_gone
    StrCmp $0 "2" 0 watchman_unsetup_partial
      nsExec::ExecToLog '"$INSTDIR\${WATCHMAN_ENGINE_FILE}" ${WATCHMAN_ENGINE_UNSETUP}'
      Pop $0
      StrCmp $0 "0" watchman_engine_gone
      StrCmp $0 "2" 0 watchman_unsetup_partial
        DetailPrint "The memory engine is still running, so your coding agents were left connected."
        Goto watchman_engine_gone
    watchman_unsetup_partial:
      DetailPrint "Some coding agent settings could not be removed (exit $0); each is named above."
  watchman_engine_gone:
!endif
!ifndef WATCHMAN_ENGINE_FILE
  ; Standalone builds omit engine.nsh, yet Watchman may have registered the
  ; scheduled task at runtime. Stop and disable it on a real uninstall.
  ${If} $UpdateMode <> 1
    nsExec::ExecToLog 'schtasks /End /TN "Inmem"'
    Pop $0
    nsExec::ExecToLog 'schtasks /Change /TN "Inmem" /DISABLE'
    Pop $0
    nsExec::ExecToLog 'schtasks /End /TN "Incord Memory"'
    Pop $0
    nsExec::ExecToLog 'schtasks /Change /TN "Incord Memory" /DISABLE'
    Pop $0
  ${EndIf}
!endif
!macroend

; The engine's file is gone, so its task would only fail every minute. The
; memory itself (the engine's data folder) is the owner's and stays.
!macro NSIS_HOOK_POSTUNINSTALL
!ifdef WATCHMAN_ENGINE_FILE
  nsExec::ExecToLog 'schtasks /Delete /TN "${WATCHMAN_ENGINE_TASK}" /F'
  Pop $0
!ifdef WATCHMAN_OLD_ENGINE_FILE
  ; The old name's task, and the old file name kept beside the engine (it is not one of the files the
  ; installer recorded, so the uninstaller would leave it). Goes in the release after this one.
  nsExec::ExecToLog 'schtasks /Delete /TN "${WATCHMAN_OLD_ENGINE_TASK}" /F'
  Pop $0
  Delete "$INSTDIR\${WATCHMAN_OLD_ENGINE_FILE}"
!endif
!endif
!ifndef WATCHMAN_ENGINE_FILE
  ${If} $UpdateMode <> 1
    nsExec::ExecToLog 'schtasks /Delete /TN "Inmem" /F'
    Pop $0
    nsExec::ExecToLog 'schtasks /Delete /TN "Incord Memory" /F'
    Pop $0
  ${EndIf}
!endif
  ; On a real uninstall, remove the task-scheduler launcher scripts too while
  ; keeping the owner's memory data directory intact.
  ${If} $UpdateMode <> 1
    Delete "$PROFILE\.incord\start-inmem.vbs"
    Delete "$PROFILE\.incord\start-inmem.cmd"
    Delete "$PROFILE\.incord\inmem-task.xml"
    Delete "$PROFILE\.incord\start-memory.vbs"
    Delete "$PROFILE\.incord\start-memory.cmd"
    Delete "$PROFILE\.incord\incord-memory-task.xml"
  ${EndIf}
!macroend
