; The Windows installer, for the user who runs it alone: no administrator, nothing outside their own folders and their own
; half of the registry. pack.ps1 compiles it; by hand, from this folder:
;   makensis /DPROGRAM=C:\path\to\tilth.exe /DOUT=C:\path\to\setup.exe setup.nsi
; Silent: setup.exe /S, and for the uninstaller uninstall.exe /S, which always keeps the garden.
Unicode true
SetCompressor /SOLID lzma
RequestExecutionLevel user
ManifestDPIAware true
ManifestSupportedOS Win10

; The one place that says the version.
!searchparse /file "..\..\app\package.blood" '    version: "' VERSION '"'

!define NAME "Tilth (Blood)"
!define EXE "${NAME}.exe"
; These two must be what desk/folders.blood calls them: the folder with the garden, which the browsers' notes are named
; after too, and the entry in the list of programs that start at login.
!define ID "com.tilth.app.blood"
!define LOGIN "Tilth Blood"
!define WINDOWS "Software\Microsoft\Windows\CurrentVersion"
!define LISTED "${WINDOWS}\Uninstall\${ID}"

!include MUI2.nsh
!include LogicLib.nsh
!include WinVer.nsh
!include x64.nsh
!include FileFunc.nsh

Name "${NAME}"
BrandingText "${NAME} ${VERSION}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\${NAME}"
ShowInstDetails nevershow
ShowUninstDetails nevershow

VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "${NAME}"
VIAddVersionKey FileDescription "${NAME} setup"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey CompanyName "Tilth"
VIAddVersionKey LegalCopyright ""

!define MUI_ICON "..\..\app\icon.ico"
!define MUI_UNICON "..\..\app\icon.ico"
; The mark on the shell's own near-black, in place of NSIS's blue picture.
!define MUI_WELCOMEFINISHPAGE_BITMAP "side.bmp"
!define MUI_WELCOMEPAGE_TITLE "Install ${NAME}"
!define MUI_WELCOMEPAGE_TEXT "This puts ${NAME} ${VERSION} on this computer, for you alone.$\r$\n$\r$\nIf it is here already it is brought up to date, and your garden and settings stay as they are. The other Tilth is a separate app and is not touched."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "${NAME} is ready"
!define MUI_FINISHPAGE_TEXT "You find it in the Start menu."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Open ${NAME}"
!insertmacro MUI_PAGE_FINISH
UninstPage custom un.Ask un.Answer
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE English

; A running program cannot be opened for writing. $0 is 1 when this one runs, else 0.
!macro Runs
  StrCpy $0 0
  ${If} ${FileExists} "$INSTDIR\${EXE}"
    ClearErrors
    FileOpen $1 "$INSTDIR\${EXE}" a
    ${If} ${Errors}
      StrCpy $0 1
    ${Else}
      FileClose $1
    ${EndIf}
  ${EndIf}
!macroend

; The window, and the copy that a browser keeps for the link lock, which the browser may start again at any moment. Tilth has
; no way to be asked to quit from outside on Windows; its next start closes an open session where its time ended.
!macro EndTilth
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM "${EXE}"'
  Pop $1
!macroend

; Once, before anything is changed. A silent run does not ask.
!macro AskToEnd
  !insertmacro Runs
  ${If} $0 = 1
  ${AndIf} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONINFORMATION "${NAME} is running. It will be closed to go on." /SD IDOK IDCANCEL`
    SetErrorLevel 1
    Quit
  ${EndIf}
!macroend

Function .onInit
  ${IfNot} ${AtLeastWin10}
  ${OrIfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "${NAME} needs 64-bit Windows 10 or later." /SD IDOK
    SetErrorLevel 1
    Quit
  ${EndIf}
  ; An upgrade goes where the copy before it is, because the entry that starts Tilth at login names that place.
  ReadRegStr $0 HKCU "${LISTED}" InstallLocation
  ${If} $0 != ""
    StrCpy $INSTDIR $0
  ${EndIf}
FunctionEnd

Section
  !insertmacro AskToEnd
  SetOutPath "$INSTDIR"
  SetOverwrite try
  ${Do}
    ${For} $2 1 20
      !insertmacro EndTilth
      ClearErrors
      File "/oname=${EXE}" "${PROGRAM}"
      ${IfNot} ${Errors}
        ${ExitFor}
      ${EndIf}
      Sleep 250
    ${Next}
    ${If} $2 <= 20
      ${ExitDo}
    ${EndIf}
    ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${NAME} could not be written to $INSTDIR. Close it and try again." /SD IDCANCEL IDCANCEL`
      Abort
    ${EndIf}
  ${Loop}
  SetOverwrite on
  SetOutPath "$INSTDIR\fonts"
  File "..\..\app\fonts\*.*"
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\${EXE}"

  ; Launch at login is Tilth's own to turn on and off. An upgrade writes over the program in its place, so the entry holds.
  WriteRegStr HKCU "${LISTED}" DisplayName "${NAME}"
  WriteRegStr HKCU "${LISTED}" DisplayVersion "${VERSION}"
  WriteRegStr HKCU "${LISTED}" DisplayIcon "$INSTDIR\${EXE}"
  WriteRegStr HKCU "${LISTED}" Publisher "Tilth"
  WriteRegStr HKCU "${LISTED}" InstallLocation "$INSTDIR"
  WriteRegStr HKCU "${LISTED}" UninstallString '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${LISTED}" QuietUninstallString '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "${LISTED}" NoModify 1
  WriteRegDWORD HKCU "${LISTED}" NoRepair 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegDWORD HKCU "${LISTED}" EstimatedSize $0
SectionEnd

Var DeleteBox
Var DeleteGarden

Function un.Ask
  !insertmacro MUI_HEADER_TEXT "Uninstall ${NAME}" "It is taken off this computer."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 36u "Your garden stays, so you find it again if you install ${NAME} later. Files you exported to Downloads stay too."
  Pop $0
  ${NSD_CreateCheckbox} 0 44u 100% 12u "Delete my garden and its backups too"
  Pop $DeleteBox
  ${NSD_CreateLabel} 12u 58u 100% 12u "This cannot be undone."
  Pop $0
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${WM_SETTEXT} 0 "STR:Uninstall"
  nsDialogs::Show
FunctionEnd

Function un.Answer
  ${NSD_GetState} $DeleteBox $DeleteGarden
FunctionEnd

Section un.Tilth
  !insertmacro AskToEnd
  ${Do}
    ${For} $2 1 20
      !insertmacro EndTilth
      Delete "$INSTDIR\${EXE}"
      ${IfNot} ${FileExists} "$INSTDIR\${EXE}"
        ${ExitFor}
      ${EndIf}
      Sleep 250
    ${Next}
    ${If} $2 <= 20
      ${ExitDo}
    ${EndIf}
    ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${NAME} could not be removed from $INSTDIR. Close it and try again." /SD IDCANCEL IDCANCEL`
      Abort
    ${EndIf}
  ${Loop}
  ; By name, so that nothing anyone else put there goes with it.
  Delete "$INSTDIR\fonts\IBMPlexSans-Regular.ttf"
  Delete "$INSTDIR\fonts\IBMPlexSans-Medium.ttf"
  Delete "$INSTDIR\fonts\IBMPlexSans-SemiBold.ttf"
  Delete "$INSTDIR\fonts\TilthSlant-SemiBold.ttf"
  Delete "$INSTDIR\fonts\IBMPlexSans-OFL.txt"
  Delete "$INSTDIR\fonts\JetBrainsMono-Regular.ttf"
  Delete "$INSTDIR\fonts\JetBrainsMono-OFL.txt"
  RMDir "$INSTDIR\fonts"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${NAME}.lnk"

  ; Launch at login, and the mark that Task Manager keeps beside it.
  DeleteRegValue HKCU "${WINDOWS}\Run" "${LOGIN}"
  DeleteRegValue HKCU "${WINDOWS}\Explorer\StartupApproved\Run" "${LOGIN}"
  ; What told the browsers which program answers the link lock's extension (link/setup.blood).
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\${ID}"
  DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\${ID}"
  DeleteRegKey HKCU "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\${ID}"
  DeleteRegKey HKCU "Software\Chromium\NativeMessagingHosts\${ID}"
  Delete "$APPDATA\${ID}\${ID}.json"

  ${If} $DeleteGarden = ${BST_CHECKED}
    RMDir /r "$APPDATA\${ID}"
    ${If} ${FileExists} "$APPDATA\${ID}\*.*"
      MessageBox MB_OK|MB_ICONEXCLAMATION "Some of your garden's files could not be deleted. They are in $APPDATA\${ID}." /SD IDOK
    ${EndIf}
  ${EndIf}
  DeleteRegKey HKCU "${LISTED}"
SectionEnd
