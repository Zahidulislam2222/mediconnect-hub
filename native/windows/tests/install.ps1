# Installs, updates and removes the built app for the current user and checks what is left.
# Usage: install.ps1 -Step install|update|remove -Version X.Y.Z (the version of the installer to use)
param([Parameter(Mandatory)][ValidateSet('install', 'update', 'remove')][string]$Step, [Parameter(Mandatory)][string]$Version)
$ErrorActionPreference = 'Stop'
$place = Join-Path $env:LOCALAPPDATA 'MediConnect'
$program = Join-Path $place 'mediconnect-windows.exe'
$entry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\MediConnect'
$folders = @('..\src-tauri\target\release\bundle\nsis', '..\local\older') | ForEach-Object { Join-Path $PSScriptRoot $_ } | Where-Object { Test-Path $_ }
$setup = @(Get-ChildItem $folders -Filter "MediConnect_$($Version)_*-setup.exe")
if ($setup.Count -ne 1) { throw "Expected one installer for $Version, found: $((Get-ChildItem $folders).Name)" }
function Run($file) {
  $process = Start-Process -FilePath $file -ArgumentList '/S' -PassThru -Wait
  if ($process.ExitCode -ne 0) { throw "Exit code $($process.ExitCode)" }
}
if ($Step -eq 'remove') {
  Run (Join-Path $place 'uninstall.exe')
  # The remover copies itself to the temporary folder and goes on there.
  for ($i = 0; $i -lt 20 -and ((Test-Path $program) -or (Test-Path $entry)); $i++) { Start-Sleep -Seconds 1 }
  if ((Test-Path $program) -or (Test-Path $entry)) { throw 'The app or its entry is still there' }
  if (Get-Process -Name 'mediconnect-windows' -ErrorAction SilentlyContinue) { throw 'The app is still running' }
  Write-Output "Removed. Data folder kept: $(Test-Path (Join-Path $env:LOCALAPPDATA 'com.mediconnect.desktop'))"
  return
}
$before = if (Test-Path $entry) { (Get-ItemProperty $entry).DisplayVersion } else { 'none' }
if (($Step -eq 'update') -ne ($before -ne 'none')) { throw "Installed before this step: $before" }
if ($Step -eq 'update' -and $before -eq $Version) { throw 'An update needs an older installed version' }
Run $setup[0].FullName
if (-not (Test-Path $program)) { throw 'The program is missing' }
if (-not (Test-Path $entry)) { throw 'The entry for this user is missing' }
$after = (Get-ItemProperty $entry).DisplayVersion
if ($after -ne $Version -or (Get-Item $program).VersionInfo.ProductVersion -ne $Version) { throw "Expected version $Version, found $after" }
if (Test-Path 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\MediConnect') { throw 'Installed for the whole computer' }
$signature = (Get-AuthenticodeSignature $program).Status
Write-Output "$Step done, $before -> $($after): $([math]::Round($setup[0].Length / 1MB, 1)) MB installer, signature: $signature"
