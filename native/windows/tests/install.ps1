# Installs, updates and removes the built app for the current user and checks what is left. Usage: install.ps1 -Step install|update|remove
param([Parameter(Mandatory)][ValidateSet('install', 'update', 'remove')][string]$Step)
$ErrorActionPreference = 'Stop'
$place = Join-Path $env:LOCALAPPDATA 'MediConnect'
$program = Join-Path $place 'mediconnect-windows.exe'
$entry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\MediConnect'
$setup = @(Get-ChildItem (Join-Path $PSScriptRoot '..\src-tauri\target\release\bundle\nsis\*-setup.exe'))
if ($setup.Count -ne 1) { throw "Expected one installer, found $($setup.Count)" }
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
Run $setup[0].FullName
if (-not (Test-Path $program)) { throw 'The program is missing' }
if (-not (Test-Path $entry)) { throw 'The entry for this user is missing' }
if (Test-Path 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\MediConnect') { throw 'Installed for the whole computer' }
$signature = (Get-AuthenticodeSignature $program).Status
Write-Output "$Step done: $([math]::Round($setup[0].Length / 1MB, 1)) MB installer, signature: $signature"
