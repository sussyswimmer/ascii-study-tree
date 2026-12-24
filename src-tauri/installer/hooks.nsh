; Hooks for Tauri's NSIS installer (tauri.conf.json, bundle.windows.nsis.installerHooks).
;
; Launch at login is two registry values named after the product, written by the auto-launch crate
; (desktop.rs login_entry): the command under Run, and Task Manager's on/off mark under
; StartupApproved\Run. Uninstalling removes both. An upgrade must keep them, and it comes two ways:
; - An updater runs the old uninstaller with /UPDATE, which leaves them alone.
; - A newer installer run by hand offers "Uninstall before installing" and runs the old
;   uninstaller where it stands, without /UPDATE, so the command goes. It is set aside first, and
;   the install that follows puts it back. It is not put back by the uninstaller, because the
;   installer's own "Uninstall" choice runs it the same way and nothing follows. (Started by
;   anyone else, an uninstaller first copies itself to the temporary folder.)
; It is set aside in Tilth's own key, which goes too when the user has the app's data deleted.
!define TILTH_RUN "Software\Microsoft\Windows\CurrentVersion\Run"
!define TILTH_APPROVED "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
!define TILTH_ASIDE "LaunchAtLogin"
Var TilthLogin

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $EXEDIR == $INSTDIR
    ReadRegStr $TilthLogin HKCU "${TILTH_RUN}" "${PRODUCTNAME}"
    ${If} $TilthLogin != ""
      WriteRegStr HKCU "${MANUPRODUCTKEY}" "${TILTH_ASIDE}" $TilthLogin
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "${TILTH_RUN}" "${PRODUCTNAME}"
    ; What told the browsers about the link lock (linksetup.rs KEYS). After an upgrade Tilth writes
    ; them again at its next launch.
    DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\com.tilth.app"
    DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\com.tilth.app"
    DeleteRegKey HKCU "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.tilth.app"
    DeleteRegKey HKCU "Software\Chromium\NativeMessagingHosts\com.tilth.app"
    ; In place, the mark stays for the install that may follow. Without the command it does nothing.
    ${If} $EXEDIR != $INSTDIR
      DeleteRegValue HKCU "${TILTH_APPROVED}" "${PRODUCTNAME}"
      DeleteRegValue HKCU "${MANUPRODUCTKEY}" "${TILTH_ASIDE}"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ReadRegStr $TilthLogin HKCU "${MANUPRODUCTKEY}" "${TILTH_ASIDE}"
  ${If} $TilthLogin != ""
    WriteRegStr HKCU "${TILTH_RUN}" "${PRODUCTNAME}" $TilthLogin
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "${TILTH_ASIDE}"
  ${EndIf}
!macroend
