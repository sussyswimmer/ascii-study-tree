; Hooks for Tauri's NSIS installer (tauri.conf.json, bundle.windows.nsis.installerHooks).
;
; Launch at login is two registry values named after the product, written by the auto-launch crate
; (desktop.rs login_entry): the command under Run, and Task Manager's on/off mark under
; StartupApproved\Run. Uninstalling removes both. An upgrade must keep them, and it comes two ways:
; - An updater runs the old uninstaller with /UPDATE.
; - A newer installer run by hand offers "Uninstall before installing" and runs the old
;   uninstaller where it stands, without /UPDATE. An uninstaller anyone else starts first copies
;   itself to the temporary folder, so one running in $INSTDIR is an upgrade. Tauri's own script
;   takes it for a real one and removes the command, so that is put back.
!define TILTH_RUN "Software\Microsoft\Windows\CurrentVersion\Run"
!define TILTH_APPROVED "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
Var TilthLogin

!macro NSIS_HOOK_PREUNINSTALL
  StrCpy $TilthLogin ""
  ${If} $EXEDIR == $INSTDIR
    ReadRegStr $TilthLogin HKCU "${TILTH_RUN}" "${PRODUCTNAME}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $TilthLogin != ""
    WriteRegStr HKCU "${TILTH_RUN}" "${PRODUCTNAME}" $TilthLogin
  ${ElseIf} $UpdateMode <> 1
    DeleteRegValue HKCU "${TILTH_RUN}" "${PRODUCTNAME}"
    DeleteRegValue HKCU "${TILTH_APPROVED}" "${PRODUCTNAME}"
  ${EndIf}
!macroend
