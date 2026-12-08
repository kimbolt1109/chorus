# Installs or updates Chorus for the current Windows user. No administrator rights needed.
#
#   irm https://raw.githubusercontent.com/kimbolt1109/chorus/main/scripts/install.ps1 | iex
#
# Downloads the latest Chorus-win-x64.zip release, unpacks it to %LOCALAPPDATA%\Programs\Chorus,
# adds Chorus shortcuts to the Desktop and the Start menu, and starts Chorus. Chorus keeps its
# data in %APPDATA%\chorus; updating or uninstalling never touches that folder.
#
# From a saved copy:
#   powershell -ExecutionPolicy Bypass -File install.ps1 [-ZipPath <zip>] [-NoLaunch] [-Uninstall]
param(
  [string]$ZipPath = "",
  [switch]$NoLaunch,
  [switch]$Uninstall
)

function Invoke-ChorusSetup {
  param([string]$ZipPath, [bool]$NoLaunch, [bool]$Uninstall)

  $ErrorActionPreference = "Stop"
  $ProgressPreference = "SilentlyContinue"

  $assetUrl = "https://github.com/kimbolt1109/chorus/releases/latest/download/Chorus-win-x64.zip"
  # Matches APP_USER_MODEL_ID in apps/desktop/src/main.ts; Windows shows the app's
  # notifications only when a Start menu shortcut carries the same ID.
  $appUserModelId = "dev.chorus.desktop"
  $programsDir = Join-Path $env:LOCALAPPDATA "Programs"
  $installDir = Join-Path $programsDir "Chorus"
  $exePath = Join-Path $installDir "Chorus.exe"
  $shortcuts = @(
    (Join-Path ([Environment]::GetFolderPath("Desktop")) "Chorus.lnk"),
    (Join-Path ([Environment]::GetFolderPath("Programs")) "Chorus.lnk")
  )

  if (-not [Environment]::Is64BitOperatingSystem) {
    throw "Chorus needs 64-bit Windows."
  }

  $running = Get-Process -Name "Chorus" -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path.StartsWith($installDir, [StringComparison]::OrdinalIgnoreCase) }
  if ($running) {
    throw "Chorus is running. Choose Quit Chorus from its tray icon, then run this command again."
  }

  if ((Test-Path $installDir) -and -not (Test-Path $exePath) -and
      (Get-ChildItem -Force $installDir | Select-Object -First 1)) {
    throw "$installDir exists but does not hold Chorus. Move it aside, then run this command again."
  }

  if ($Uninstall) {
    foreach ($shortcut in $shortcuts) {
      if (Test-Path $shortcut) { Remove-Item -Force $shortcut }
    }
    if (Test-Path $installDir) { Remove-Item -Recurse -Force $installDir }
    Write-Host "Chorus is uninstalled. Your threads and settings remain in $env:APPDATA\chorus."
    return
  }

  $workDir = Join-Path $programsDir ("Chorus.setup-" + [Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $workDir -Force | Out-Null
  try {
    if ($ZipPath) {
      $zip = (Resolve-Path $ZipPath).Path
    } else {
      [Net.ServicePointManager]::SecurityProtocol =
        [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
      $zip = Join-Path $workDir "Chorus-win-x64.zip"
      Write-Host "Downloading Chorus (about 120 MB)..."
      Invoke-WebRequest -Uri $assetUrl -OutFile $zip -UseBasicParsing
    }

    Write-Host "Unpacking..."
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $unpackDir = Join-Path $workDir "unpacked"
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $unpackDir)
    $unpacked = Join-Path $unpackDir "Chorus"
    if (-not (Test-Path (Join-Path $unpacked "Chorus.exe"))) {
      throw "The archive does not contain Chorus\Chorus.exe."
    }

    if (Test-Path $installDir) { Remove-Item -Recurse -Force $installDir }
    Move-Item -Path $unpacked -Destination $installDir
  } finally {
    Remove-Item -Recurse -Force $workDir -ErrorAction SilentlyContinue
  }

  if (-not ("ChorusSetup.ShellLink" -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

namespace ChorusSetup {
  [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellLinkW {
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int maxPath, IntPtr findData, uint flags);
    void GetIDList(out IntPtr idList);
    void SetIDList(IntPtr idList);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder name, int maxName);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int maxPath);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int maxPath);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
    void GetHotkey(out short hotkey);
    void SetHotkey(short hotkey);
    void GetShowCmd(out int showCmd);
    void SetShowCmd(int showCmd);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder iconPath, int maxIconPath, out int iconIndex);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string iconPath, int iconIndex);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string relativePath, uint reserved);
    void Resolve(IntPtr hwnd, uint flags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string file);
  }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    void GetCount(out uint count);
    void GetAt(uint index, out PropertyKey key);
    void GetValue(ref PropertyKey key, out PropVariant value);
    void SetValue(ref PropertyKey key, ref PropVariant value);
    void Commit();
  }

  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  struct PropertyKey {
    public Guid FormatId;
    public uint PropertyId;
  }

  [StructLayout(LayoutKind.Explicit, Size = 16)]
  struct PropVariant {
    [FieldOffset(0)] public ushort VarType;
    [FieldOffset(8)] public IntPtr Pointer;
  }

  [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
  class CShellLink { }

  public static class ShellLink {
    const ushort VT_LPWSTR = 31;

    public static void Save(string path, string target, string workingDir, string description, string appUserModelId) {
      IShellLinkW link = (IShellLinkW)new CShellLink();
      link.SetPath(target);
      link.SetWorkingDirectory(workingDir);
      link.SetIconLocation(target, 0);
      link.SetDescription(description);

      PropertyKey key = new PropertyKey();
      key.FormatId = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
      key.PropertyId = 5;
      PropVariant value = new PropVariant();
      value.VarType = VT_LPWSTR;
      value.Pointer = Marshal.StringToCoTaskMemUni(appUserModelId);
      try {
        IPropertyStore store = (IPropertyStore)link;
        store.SetValue(ref key, ref value);
        store.Commit();
      } finally {
        Marshal.FreeCoTaskMem(value.Pointer);
      }
      ((IPersistFile)link).Save(path, true);
    }
  }
}
"@
  }

  foreach ($shortcut in $shortcuts) {
    New-Item -ItemType Directory -Path (Split-Path $shortcut) -Force | Out-Null
    [ChorusSetup.ShellLink]::Save($shortcut, $exePath, $installDir,
      "Chorus: a workspace for coding agents", $appUserModelId)
  }

  Write-Host "Chorus is installed in $installDir"
  Write-Host "Shortcuts: $($shortcuts -join ', ')"
  if (-not $NoLaunch) {
    Start-Process -FilePath $exePath -WorkingDirectory $installDir
    Write-Host "Starting Chorus..."
  }
}

Invoke-ChorusSetup -ZipPath $ZipPath -NoLaunch $NoLaunch.IsPresent -Uninstall $Uninstall.IsPresent
