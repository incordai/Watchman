; Watchman-RUST Windows Installer (1:1 visual styling & engine hooks from Watchman)
; Uses official Watchman icon.ico + installer-sidebar.bmp, currentUser install mode,
; stops inmem cleanly before upgrade, runs `inmem setup --json --claude-default mod` after install,
; and disconnects hooks cleanly on uninstall while keeping `~/.incord` memory intact.

Unicode true
!include "MUI2.nsh"

!define APP_NAME "Watchman"
!define COMPANY_NAME "Incord Ai"
!define APP_EXE "watchman.exe"
!define APP_VERSION "1.0.9"
!define DIST_DIR "..\dist\Watchman-RUST"
!define ICONS_DIR "..\apps\watchman-desktop\icons"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}"

Name "${APP_NAME}"
OutFile "..\dist\Watchman_${APP_VERSION}_x64-setup.exe"
InstallDir "$LOCALAPPDATA\${APP_NAME}"
InstallDirRegKey HKCU "Software\${COMPANY_NAME}\${APP_NAME}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma

; Exact Watchman installer visuals (`tauri.conf.json` -> `bundle.windows.nsis`)
!define MUI_ICON "${ICONS_DIR}\icon.ico"
!define MUI_UNICON "${ICONS_DIR}\icon.ico"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ICONS_DIR}\installer-sidebar.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${ICONS_DIR}\installer-sidebar.bmp"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Launch ${APP_NAME}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH

!insertmacro MUI_LANGUAGE "English"

Section "Install"
  ; Pre-install: cleanly stop running app and memory engine before replacing binaries
  DetailPrint "Stopping Watchman and memory engine..."
  nsExec::ExecToLog 'taskkill /F /IM ${APP_EXE}'
  Pop $0
  nsExec::ExecToLog 'taskkill /F /IM inagent.exe'
  Pop $0
  nsExec::ExecToLog 'schtasks /Change /TN "Inmem" /DISABLE'
  Pop $0
  IfFileExists "$INSTDIR\inmem.exe" 0 inmem_absent
    nsExec::ExecToLog '"$INSTDIR\inmem.exe" stop --wait-secs 25'
    Pop $0
    ClearErrors
    Delete "$INSTDIR\inmem.exe.old"
    Rename "$INSTDIR\inmem.exe" "$INSTDIR\inmem.exe.old"
    Delete "$INSTDIR\inmem.exe.old"
    ClearErrors
  inmem_absent:
  SetRebootFlag false

  ; Copy full self-contained Watchman-RUST bundle + all sidecars & resources
  SetOutPath "$INSTDIR"
  File /r "${DIST_DIR}\*.*"

  ; Start Menu & Desktop shortcuts with official Watchman icon
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortCut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0

  ; Register Uninstaller & App metadata
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\${COMPANY_NAME}\${APP_NAME}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${COMPANY_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE},0"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1

  ; Post-install: re-enable task if present & connect coding agents to memory
  nsExec::ExecToLog 'schtasks /Change /TN "Inmem" /ENABLE'
  Pop $0
  ReadEnvStr $1 MEMORY_LOCAL_USER
  StrCmp $1 "" 0 user_set
    ReadEnvStr $1 USERNAME
    System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("MEMORY_LOCAL_USER", "$1").r0'
  user_set:
  DetailPrint "Connecting coding agents to memory..."
  nsExec::ExecToLog '"$INSTDIR\inmem.exe" setup --json --claude-default mod'
  Pop $0
SectionEnd

Section "Uninstall"
  DetailPrint "Stopping Watchman services..."
  nsExec::ExecToLog 'taskkill /F /IM ${APP_EXE}'
  Pop $0
  nsExec::ExecToLog 'taskkill /F /IM inagent.exe'
  Pop $0
  nsExec::ExecToLog 'schtasks /End /TN "Inmem"'
  Pop $0
  nsExec::ExecToLog 'schtasks /Change /TN "Inmem" /DISABLE'
  Pop $0
  IfFileExists "$INSTDIR\inmem.exe" 0 skip_unsetup
    nsExec::ExecToLog '"$INSTDIR\inmem.exe" stop --wait-secs 25'
    Pop $0
    nsExec::ExecToLog '"$INSTDIR\inmem.exe" unsetup --force-stop --restore-originals'
    Pop $0
  skip_unsetup:
  nsExec::ExecToLog 'schtasks /Delete /TN "Inmem" /F'
  Pop $0

  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_NAME}"
  Delete "$DESKTOP\${APP_NAME}.lnk"
  RMDir /r "$SMPROGRAMS\${APP_NAME}"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "Software\${COMPANY_NAME}\${APP_NAME}"
SectionEnd
