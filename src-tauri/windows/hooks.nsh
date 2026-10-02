; Installer hooks (tauri.conf.json bundle.windows.nsis.installerHooks).
;
; watchman-cli sits beside watchman.exe in $INSTDIR. After installing, its
; folder goes on the user's PATH so a new terminal finds `watchman-cli`; before
; uninstalling, it comes off again. The CLI edits the PATH itself
; (src-tauri/src/runtime/user_path.rs): NSIS string handling would truncate a
; long PATH, and setx does too. Both commands are idempotent, so an update that
; uninstalls and reinstalls leaves exactly one entry.

!macro NSIS_HOOK_POSTINSTALL
  nsExec::ExecToLog '"$INSTDIR\watchman-cli.exe" path add'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::ExecToLog '"$INSTDIR\watchman-cli.exe" path remove'
!macroend
