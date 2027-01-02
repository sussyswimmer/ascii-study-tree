# Packs a built tilth.exe as an installer for one user.
#   usage: packaging\windows\pack.ps1 PROGRAM.exe OUT_FOLDER     prints the installer's path
# The installer is made by NSIS. GitHub's machines have none, so this takes the copy that the Tauri CLI takes for the other
# Tilth, and holds it to a checksum. With makensis on the PATH that one is used.
param([Parameter(Mandatory)][string]$Program, [Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = "Stop"

$version = [regex]::Match((Get-Content "$PSScriptRoot\..\..\app\package.blood" -Raw), '(?m)^    version: "([\d.]+)"').Groups[1].Value
if (-not $version) { throw "app\package.blood says no version." }
$Program = (Resolve-Path $Program).Path
New-Item -ItemType Directory -Force $Out | Out-Null
$setup = Join-Path (Resolve-Path $Out).Path "Tilth (Blood) $version setup.exe"

$makensis = (Get-Command makensis.exe -ErrorAction SilentlyContinue).Source
if (-not $makensis) {
  $tools = Join-Path ([IO.Path]::GetTempPath()) "tilth-nsis-3.11"
  $makensis = Join-Path $tools "nsis-3.11\makensis.exe"
  if (-not (Test-Path $makensis)) {
    New-Item -ItemType Directory -Force $tools | Out-Null
    $zip = Join-Path $tools "nsis.zip"
    Invoke-WebRequest "https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.11/nsis-3.11.zip" -OutFile $zip
    if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne "c7d27f780ddb6cffb4730138cd1591e841f4b7edb155856901cdf5f214394fa1") {
      throw "nsis-3.11.zip is not the one that was checked."
    }
    Expand-Archive $zip $tools -Force
  }
}
& $makensis /V2 /WX "/DPROGRAM=$Program" "/DOUT=$setup" "$PSScriptRoot\setup.nsi" | Out-Host
if ($LASTEXITCODE -ne 0) { throw "makensis ended with $LASTEXITCODE." }
Write-Output $setup
