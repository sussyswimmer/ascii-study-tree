# Installs the built installer, starts Tilth, and uninstalls it again, checking each step.
# For GitHub's throwaway Windows machine only: it stops and removes any Tilth it finds, so it
# refuses to run anywhere else.
param([string]$Shots = "shots")

$ErrorActionPreference = "Stop"
if ($env:GITHUB_ACTIONS -ne "true") {
  throw "This removes the Tilth installed on this computer. It runs on GitHub Actions only."
}

$data = Join-Path $env:APPDATA "com.tilth.app"
$garden = Join-Path $data "tilth.db"
$uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Tilth"
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$approvedKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
New-Item -ItemType Directory -Force $Shots | Out-Null

function Ok([string]$what) { Write-Host "ok  $what" }

function Fail([string]$what) {
  Shot "failed"
  Write-Host "::error::$what"
  exit 1
}

function Until([string]$what, [int]$seconds, [scriptblock]$test) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) {
    if (& $test) { Ok $what; return }
    Start-Sleep -Milliseconds 500
  }
  Fail "Not within $seconds s: $what"
}

function Shot([string]$name) {
  try {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bmp = [System.Drawing.Bitmap]::new($b.Width, $b.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
    $bmp.Save((Join-Path (Resolve-Path $Shots) "$name.png"))
    $g.Dispose(); $bmp.Dispose()
  } catch { Write-Host "No screenshot ($name): $_" }
}

function Tilths { @(Get-Process -Name "tilth" -ErrorAction SilentlyContinue) }
function Shown { @(Tilths | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -eq "Tilth" }).Count -gt 0 }
function StopTilth { Tilths | Stop-Process -Force; Until "Tilth stopped" 15 { (Tilths).Count -eq 0 } }

# 1. Install, silently and with no administrator prompt.
$setup = @(Get-ChildItem "src-tauri/target/release/bundle/nsis/*.exe")
if ($setup.Count -ne 1) { Fail "Expected one installer, found $($setup.Count)." }
Ok "$($setup[0].Name), $([math]::Round($setup[0].Length / 1MB, 1)) MB"
$p = Start-Process $setup[0].FullName "/S" -PassThru -Wait
if ($p.ExitCode -ne 0) { Fail "The installer ended with $($p.ExitCode)." }
if (-not (Test-Path $uninstallKey)) { Fail "Not listed among this user's installed apps." }
$folder = (Get-ItemProperty $uninstallKey).InstallLocation.Trim('"')
$exe = Join-Path $folder "tilth.exe"
if (-not (Test-Path $exe)) { Fail "No tilth.exe in $folder." }
if (-not $folder.StartsWith($env:LOCALAPPDATA)) { Fail "Installed outside the user's own folder: $folder" }
Ok "installed for this user"

# 2. The first start: a window, and a garden on disk.
Start-Process $exe
Until "the window shows" 60 { Shown }
Until "the garden is on disk" 30 { Test-Path $garden }
Start-Sleep 12
if (-not (Shown)) { Fail "Tilth closed within 12 s of starting." }
Shot "first-start"

# 3. A second start hands over to the first and ends.
Start-Process $exe
Start-Sleep 5
if ((Tilths).Count -ne 1) { Fail "Expected one Tilth after a second start, found $((Tilths).Count)." }
Ok "a second start leaves one copy running"
StopTilth

# 4. The start that login makes: running, with no window.
Start-Process $exe "--hidden"
Start-Sleep 12
if ((Tilths).Count -ne 1) { Fail "Tilth did not stay running after a hidden start." }
if (Shown) { Fail "A hidden start showed the window." }
Ok "a hidden start stays hidden"
Shot "hidden-start"
Start-Process $exe
Until "starting Tilth again shows the hidden one" 20 { Shown }
Shot "shown-again"
StopTilth

# 5. Use it: onboarding, the tracker, hotkeys, lock-in, the widget, the tray (try-app.ts).
node scripts/try-app.ts $exe $Shots
if ($LASTEXITCODE -ne 0) { Fail "Using the installed Tilth went wrong; see above." }
Until "Tilth ended" 15 { (Tilths).Count -eq 0 }

# 6. Upgrade, then uninstall: the program and its launch-at-login entry go, and the garden stays.
foreach ($key in $runKey, $approvedKey) { if (-not (Test-Path $key)) { New-Item $key -Force | Out-Null } }
Set-ItemProperty $runKey "Tilth" "`"$exe`" --hidden"
Set-ItemProperty $approvedKey "Tilth" ([byte[]](2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)) -Type Binary
# First as a newer installer does it, in place: launch at login must outlive an upgrade, and must
# not be left behind when no install follows.
Start-Process (Join-Path $folder "uninstall.exe") "/S _?=$folder" -Wait
Until "an upgrade takes the old program out" 60 { -not (Test-Path $exe) }
if ($null -ne (Get-ItemProperty $runKey).Tilth) { Fail "The old uninstaller left launch at login on for a program that is gone." }
$p = Start-Process $setup[0].FullName "/S" -PassThru -Wait
if ($p.ExitCode -ne 0 -or -not (Test-Path $exe)) { Fail "Installing again failed with $($p.ExitCode)." }
if ((Get-ItemProperty $runKey).Tilth -ne "`"$exe`" --hidden" -or $null -eq (Get-ItemProperty $approvedKey).Tilth) {
  Fail "An upgrade turned launch at login off."
}
Ok "an upgrade keeps launch at login"
# Then for good.
Start-Process (Join-Path $folder "uninstall.exe") "/S" -Wait
Until "the program is gone" 60 { -not (Test-Path $exe) -and -not (Test-Path $uninstallKey) }
Until "its launch-at-login entry is gone" 10 {
  $null -eq (Get-ItemProperty $runKey).Tilth -and $null -eq (Get-ItemProperty $approvedKey).Tilth
}
if (-not (Test-Path $garden)) { Fail "Uninstalling deleted the garden." }
Ok "the garden is still there"
