; Hooks for Tauri's NSIS installer (tauri.conf.json, bundle.windows.nsis.installerHooks).
;
; Launch at login is two registry values named after the product, written by
; tauri-plugin-autostart: the command under Run, and Task Manager's on/off mark under
; StartupApproved\Run. Tauri's own script removes the first; both go here, so neither depends on
; it. An update runs the old uninstaller with /UPDATE and must keep them.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${PRODUCTNAME}"
  ${EndIf}
!macroend
