# Installs or updates Uriel (formerly Chorus) for the current Windows user. No administrator rights.
#
#   irm https://raw.githubusercontent.com/kimbolt1109/chorus/main/scripts/install.ps1 | iex
#
# Downloads the latest Uriel-win-x64-setup.exe release and runs it silently: Uriel installs to
# %LOCALAPPDATA%\Uriel with Start menu and Desktop shortcuts. An older Chorus 0.1 install made by this
# script (the Electron app in %LOCALAPPDATA%\Programs\Chorus) is removed afterwards, because both use
# the same data folder. Threads and settings stay in %APPDATA%\chorus; nothing here touches it.
#
# From a saved copy:
#   powershell -ExecutionPolicy Bypass -File install.ps1 [-SetupPath <exe>] [-NoLaunch] [-KeepChorus] [-Uninstall]
param(
  [string]$SetupPath = "",
  [switch]$NoLaunch,
  [switch]$KeepChorus,
  [switch]$Uninstall
)

function Invoke-UrielSetup {
  param([string]$SetupPath, [bool]$NoLaunch, [bool]$KeepChorus, [bool]$Uninstall)

  $ErrorActionPreference = "Stop"
  $ProgressPreference = "SilentlyContinue"

  $assetUrl = "https://github.com/kimbolt1109/chorus/releases/latest/download/Uriel-win-x64-setup.exe"
  $uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Uriel"
  $programsDir = Join-Path $env:LOCALAPPDATA "Programs"
  $chorusDir = Join-Path $programsDir "Chorus"
  $chorusExe = Join-Path $chorusDir "Chorus.exe"
  $chorusShortcuts = @(
    (Join-Path ([Environment]::GetFolderPath("Desktop")) "Chorus.lnk"),
    (Join-Path ([Environment]::GetFolderPath("Programs")) "Chorus.lnk")
  )

  function Get-UrielFolder {
    $entry = Get-ItemProperty -Path $uninstallKey -ErrorAction SilentlyContinue
    if ($null -eq $entry -or -not $entry.InstallLocation) { return $null }
    return $entry.InstallLocation.Trim('"')
  }

  function Assert-NotRunning([string]$Name, [string]$Folder, [string]$QuitItem) {
    if (-not $Folder) { return }
    $running = Get-Process -Name $Name -ErrorAction SilentlyContinue |
      Where-Object { $_.Path -and $_.Path.StartsWith($Folder, [StringComparison]::OrdinalIgnoreCase) }
    if ($running) {
      throw "$Name is running. Choose $QuitItem from its tray icon, then run this command again."
    }
  }

  function Remove-OldChorus {
    if (-not (Test-Path $chorusExe)) { return }
    $shell = New-Object -ComObject WScript.Shell
    foreach ($shortcut in $chorusShortcuts) {
      if (-not (Test-Path $shortcut)) { continue }
      $target = $shell.CreateShortcut($shortcut).TargetPath
      if ($target -and $target.StartsWith($chorusDir, [StringComparison]::OrdinalIgnoreCase)) {
        Remove-Item -Force $shortcut
      }
    }
    Remove-Item -Recurse -Force $chorusDir
    Write-Host "Removed the old Chorus app from $chorusDir. Your threads and settings are kept."
  }

  if (-not [Environment]::Is64BitOperatingSystem) {
    throw "Uriel needs 64-bit Windows."
  }

  $urielDir = Get-UrielFolder
  Assert-NotRunning "Uriel" $urielDir "Quit Uriel"
  if (Test-Path $chorusExe) { Assert-NotRunning "Chorus" $chorusDir "Quit Chorus" }

  if ($Uninstall) {
    if ($urielDir -and (Test-Path (Join-Path $urielDir "uninstall.exe"))) {
      Start-Process -FilePath (Join-Path $urielDir "uninstall.exe") -ArgumentList "/S" -Wait
      # The uninstaller copies itself to %TEMP% and returns at once; the copy does the removing.
      $deadline = (Get-Date).AddSeconds(90)
      while ((Test-Path $urielDir) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
      if (Test-Path $urielDir) { throw "The Uriel uninstaller did not finish removing $urielDir." }
    }
    if (-not $KeepChorus) { Remove-OldChorus }
    Write-Host "Uriel is uninstalled. Your threads and settings remain in $env:APPDATA\chorus."
    return
  }

  $workDir = Join-Path $env:TEMP ("uriel-setup-" + [Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $workDir -Force | Out-Null
  try {
    if ($SetupPath) {
      $setup = (Resolve-Path $SetupPath).Path
    } else {
      [Net.ServicePointManager]::SecurityProtocol =
        [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
      $setup = Join-Path $workDir "Uriel-win-x64-setup.exe"
      Write-Host "Downloading Uriel (about 26 MB)..."
      Invoke-WebRequest -Uri $assetUrl -OutFile $setup -UseBasicParsing
    }

    Write-Host "Installing..."
    $install = Start-Process -FilePath $setup -ArgumentList "/S" -Wait -PassThru
    if ($install.ExitCode -ne 0) { throw "The Uriel installer stopped with exit code $($install.ExitCode)." }
  } finally {
    Remove-Item -Recurse -Force $workDir -ErrorAction SilentlyContinue
  }

  $urielDir = Get-UrielFolder
  $urielExe = if ($urielDir) { Join-Path $urielDir "Uriel.exe" } else { $null }
  if (-not $urielExe -or -not (Test-Path $urielExe)) {
    throw "The installer finished, but Uriel.exe is not where Windows says it is ($urielDir)."
  }

  if (-not $KeepChorus) { Remove-OldChorus }

  Write-Host "Uriel is installed in $urielDir"
  if (-not $NoLaunch) {
    Start-Process -FilePath $urielExe -WorkingDirectory $urielDir
    Write-Host "Starting Uriel..."
  }
}

Invoke-UrielSetup -SetupPath $SetupPath -NoLaunch $NoLaunch.IsPresent -KeepChorus $KeepChorus.IsPresent -Uninstall $Uninstall.IsPresent
