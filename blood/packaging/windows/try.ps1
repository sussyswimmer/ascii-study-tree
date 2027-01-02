# Installs Tilth (Blood) from its installer, uses it, installs over it and uninstalls it twice, checking each step.
# For GitHub's throwaway Windows machine only: it stops and removes any Tilth (Blood) it finds, so it refuses to run
# anywhere else.
#   usage: packaging\windows\try.ps1 SETUP.exe SHOTS_FOLDER
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Shots)
$ErrorActionPreference = "Stop"
if ($env:GITHUB_ACTIONS -ne "true") {
  throw "This removes the Tilth (Blood) installed on this computer. It runs on GitHub Actions only."
}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type -Namespace Tilth -Name Shell -MemberDefinition '[DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern uint ExtractIconExW(string file, int index, IntPtr large, IntPtr small, uint count);
[DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr window, int id);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
[DllImport("user32.dll", EntryPoint = "SendMessageW")] public static extern IntPtr Send(IntPtr window, uint message, IntPtr w, IntPtr l);
[DllImport("user32.dll", EntryPoint = "PostMessageW")] public static extern bool Post(IntPtr window, uint message, IntPtr w, IntPtr l);'

$name = "Tilth (Blood)"
$data = Join-Path $env:APPDATA "com.tilth.app.blood"
$garden = Join-Path $data "tilth.db"
$other = Join-Path $env:APPDATA "com.tilth.app"
$windows = "HKCU:\Software\Microsoft\Windows\CurrentVersion"
$listed = "$windows\Uninstall\com.tilth.app.blood"
$link = Join-Path ([Environment]::GetFolderPath("Programs")) "$name.lnk"
$logins = "$windows\Run", "$windows\Explorer\StartupApproved\Run"
$browsers = "Google\Chrome", "Microsoft\Edge", "BraveSoftware\Brave-Browser", "Chromium" | ForEach-Object { "HKCU:\Software\$_\NativeMessagingHosts" }
$look = Join-Path $PSScriptRoot "..\look.py"
New-Item -ItemType Directory -Force $Shots | Out-Null
$Shots = (Resolve-Path $Shots).Path

trap { Shot "failed"; break }
function Ok([string]$what) { Write-Host "ok  $what" }
function Shot([string]$to) {
  try {
    $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bmp = [System.Drawing.Bitmap]::new($b.Width, $b.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
    $bmp.Save((Join-Path $Shots "$to.png"))
    $g.Dispose(); $bmp.Dispose()
  } catch { Write-Host "No screenshot ($to): $_" }
}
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
function Run([string]$file, [string]$arguments) { (Start-Process $file $arguments -PassThru -Wait).ExitCode }
function Tilths { @(Get-Process -Name $name -ErrorAction SilentlyContinue) }
function Shown { @(Tilths | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -eq "Tilth" }).Count -gt 0 }
function Value([string]$key, [string]$value) { (Get-Item $key -ErrorAction SilentlyContinue)?.GetValue($value) }
# Tilth keeps its garden's file locked for as long as it has it open, so a window over an unlocked file is its page for a garden that will not open.
function Held {
  $f = [System.IO.File]::Open($garden, "Open", "Read", "ReadWrite, Delete")
  try { $f.Lock(0x40000000, 1); $f.Unlock(0x40000000, 1); $false } catch [System.IO.IOException] { $true } finally { $f.Dispose() }
}
# Only while Tilth is not running. Read after a crash, the garden has a -shm beside it from then on, as from any program that looks at it.
function Seed { $s = python -I $look seed $garden; if ($LASTEXITCODE -ne 0) { Fail "The garden cannot be read." }; $s }

# 1. Install, silently and with no administrator.
$code = Run $Setup "/S"
if ($code -ne 0) { Fail "The installer ended with $code." }
if ((Value $listed "DisplayName") -ne $name) { Fail "Not listed among this user's installed apps." }
$folder = Value $listed "InstallLocation"
$exe = Join-Path $folder "$name.exe"
if (-not $folder.StartsWith($env:LOCALAPPDATA)) { Fail "Installed outside the user's own folder." }
foreach ($f in $exe, $link, (Join-Path $folder "fonts\JetBrainsMono-Regular.ttf")) { if (-not (Test-Path $f)) { Fail "Not installed: $f" } }
if ((New-Object -ComObject WScript.Shell).CreateShortcut($link).TargetPath -ne $exe) { Fail "The Start menu entry leads elsewhere." }
Ok "installed for this user, $(Value $listed "EstimatedSize") KB"

# 2. What the program says of itself.
$version = Value $listed "DisplayVersion"
$info = (Get-Item $exe).VersionInfo
if ($info.ProductName -ne $name -or $info.FileDescription -ne $name) { Fail "The program's name is '$($info.ProductName)', '$($info.FileDescription)'." }
if (-not "$($info.FileVersion)".StartsWith($version)) { Fail "The program is version '$($info.FileVersion)' and the installer $version." }
if ([Tilth.Shell]::ExtractIconExW($exe, -1, 0, 0, 0) -lt 1) { Fail "The program has no icon." }
$bytes = [IO.File]::ReadAllBytes($exe)
$subsystem = [BitConverter]::ToUInt16($bytes, [BitConverter]::ToInt32($bytes, 0x3c) + 24 + 68)
if ($subsystem -ne 2) { Fail "The program opens a console window (subsystem $subsystem)." }
$text = [Text.Encoding]::Latin1.GetString($bytes)
foreach ($m in "PerMonitorV2", "<activeCodePage[^>]*>UTF-8<", 'level="asInvoker"') { if ($text -notmatch $m) { Fail "Not in the program's manifest: $m" } }
Ok "version $($info.FileVersion), with its icon and manifest"

# 3. Its own picture of the garden. It has no console, so it is waited for and not read from.
$ppm = Join-Path ([IO.Path]::GetTempPath()) "tilth-garden.ppm"
$code = Run $exe "--shot=`"$ppm`" --size=1100x720 --points=600 --seed=7 --hour=14 --still"
if ($code -ne 0) { Fail "Drawing the garden ended with $code." }
python -I $look picture $ppm (Join-Path $Shots "garden.png")
if ($LASTEXITCODE -ne 0) { Fail "The installed Tilth draws no garden." }

# 4. The first start, a second, and the one that login makes.
Start-Process $link
Until "the window shows" 60 { Shown }
Until "the garden is on disk" 30 { Test-Path $garden }
Start-Sleep 12
if (-not (Shown)) { Fail "Tilth closed within 12 s of starting." }
if (-not (Held)) { Fail "Tilth does not have its garden open." }
Shot "first-start"
Start-Process $exe
Start-Sleep 5
if ((Tilths).Count -ne 1) { Fail "Expected one Tilth after a second start, found $((Tilths).Count)." }
Ok "a second start leaves one copy"
Tilths | Stop-Process -Force
Until "it ends" 15 { (Tilths).Count -eq 0 }
$seed = Seed
Start-Process $exe "--hidden"
Start-Sleep 12
if ((Tilths).Count -ne 1) { Fail "Started with --hidden, it ended." }
if (-not (Held)) { Fail "The garden does not open after a crash and a look at it from outside." }
if (Shown) { Fail "Started with --hidden, it shows its window." }
Ok "--hidden stays hidden"
Start-Process $exe
Until "starting it again shows the window" 20 { Shown }

# 5. A newer one over it while it runs. Launch at login is as the user set it, and the other Tilth has entries of its own.
$login = "`"$exe`" --hidden"
$mark = [byte[]](2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
foreach ($key in $logins) { if (-not (Test-Path $key)) { New-Item $key -Force | Out-Null } }
foreach ($entry in "Tilth Blood", "Tilth") {
  Set-ItemProperty $logins[0] $entry $login
  Set-ItemProperty $logins[1] $entry $mark -Type Binary
}
$code = Run $Setup "/S"
if ($code -ne 0) { Fail "Installing over a running copy ended with $code." }
if ((Tilths).Count -ne 0) { Fail "The old copy still runs after an upgrade." }
if ((Value $logins[0] "Tilth Blood") -ne $login -or $null -eq (Value $logins[1] "Tilth Blood")) { Fail "An upgrade lost launch at login." }
Ok "the upgrade keeps launch at login"
Start-Process $exe
Until "the upgraded one shows its window" 60 { Shown }
Start-Sleep 5
if (-not (Held)) { Fail "The garden does not open after an upgrade." }

# 6. Uninstall it while it runs, silently: what is its own goes, the garden and the other Tilth's entries stay.
foreach ($b in $browsers) { foreach ($id in "com.tilth.app.blood", "com.tilth.app") { New-Item "$b\$id" -Force | Out-Null } }
Set-Content (Join-Path $data "com.tilth.app.blood.json") "{}"
New-Item -ItemType Directory -Force $other | Out-Null
Set-Content (Join-Path $other "stays.txt") "the other Tilth's folder"
function Uninstalled {
  # The uninstaller goes on from a copy of itself after the first one has ended.
  Until "the program is gone" 60 { -not (Test-Path $listed) }
  foreach ($f in $exe, $folder, $link, (Join-Path $data "com.tilth.app.blood.json")) { if (Test-Path $f) { Fail "Left behind: $f" } }
  if ((Tilths).Count -ne 0) { Fail "It still runs." }
  foreach ($key in $logins) {
    if ($null -ne (Value $key "Tilth Blood")) { Fail "It left its launch at login in $key." }
    if ($null -eq (Value $key "Tilth")) { Fail "It took the other Tilth's launch at login from $key." }
  }
  foreach ($b in $browsers) {
    if (Test-Path "$b\com.tilth.app.blood") { Fail "It left its note in $b." }
    if (-not (Test-Path "$b\com.tilth.app")) { Fail "It took the other Tilth's note from $b." }
  }
  if (-not (Test-Path (Join-Path $other "stays.txt"))) { Fail "It took the other Tilth's folder." }
}
Run (Join-Path $folder "uninstall.exe") "/S" | Out-Null
Uninstalled
if (-not (Test-Path $garden)) { Fail "Uninstalling deleted the garden." }
if ((Seed) -ne $seed) { Fail "This is not the garden that was there before the upgrade." }
Ok "the upgrade and the uninstaller keep the garden"

# 7. Once more by hand, with the box ticked.
if ((Run $Setup "/S") -ne 0) { Fail "It does not install again." }
Start-Process (Join-Path $folder "uninstall.exe")
function Find($in, [string]$property, $value, [string]$scope) {
  $is = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::$property, $value)
  $in.FindFirst([System.Windows.Automation.TreeScope]::$scope, $is)
}
$root = [System.Windows.Automation.AutomationElement]::RootElement
Until "the uninstaller asks" 30 {
  $script:page = Find $root "NameProperty" "$name Uninstall" "Children"
  $script:box = if ($page) { Find $page "NameProperty" "Delete my garden and its backups too" "Descendants" }
  $null -ne $box
}
# The box and the button are Windows' own, and PowerShell's side of UI Automation finds them and cannot press them. So they get the message for a click.
$click = 0xF5
$ticked = { [Tilth.Shell]::Send($script:tick, 0xF0, [IntPtr]::Zero, [IntPtr]::Zero).ToInt64() -eq 1 }
$tick = [IntPtr]$box.Current.NativeWindowHandle
$window = [IntPtr]$page.Current.NativeWindowHandle
if (& $ticked) { Fail "The box that deletes the garden is ticked before anyone ticked it." }
$null = [Tilth.Shell]::SetForegroundWindow($window)
$null = [Tilth.Shell]::Post($tick, $click, [IntPtr]::Zero, [IntPtr]::Zero)
Until "its box can be ticked" 10 $ticked
Shot "uninstall"
# 1 is the button that goes on.
$null = [Tilth.Shell]::Post([Tilth.Shell]::GetDlgItem($window, 1), $click, [IntPtr]::Zero, [IntPtr]::Zero)
Uninstalled
if (Test-Path $data) { Fail "The box was ticked and the garden is still there." }
Ok "uninstalled with the box ticked, and the garden is gone"
