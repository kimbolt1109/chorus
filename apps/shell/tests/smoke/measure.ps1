# Measures one desktop shell for docs/research/tauri-spike.md: time from launch to the window being
# shown, and memory once it has settled. Works for the Tauri shell and for the Electron one.
#
#   powershell -File measure.ps1 -Exe path\to\app.exe -Title Uriel [-Settle 20] [-ExtraArgs "--user-data-dir={WORK}\electron"]
# ({WORK} becomes the run's temporary folder; -ProfileDir reuses one WebView2 profile across runs
# to measure a warm start.)
#
# The app gets a temporary APP_DATA_DIR, so it never touches real data, and a temporary WebView2
# profile (the Tauri shell). The profile and data are removed afterwards, and every process the
# run started is ended. It does not touch processes it did not start.
param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [Parameter(Mandatory = $true)][string]$Title,
  [int]$Settle = 20,
  [string]$ExtraArgs = "",
  [string]$ProfileDir = ""
)

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Probe {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  // "title [class]" of every visible top-level window of these processes, for diagnosing a run
  // in which the expected window never showed (an error box, for one).
  public static string[] VisibleWindows(int[] pids) {
    System.Collections.Generic.List<string> found = new System.Collections.Generic.List<string>();
    EnumProc callback = delegate (IntPtr h, IntPtr l) {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (Array.IndexOf(pids, (int)pid) < 0 || !IsWindowVisible(h)) return true;
      StringBuilder text = new StringBuilder(256);
      GetWindowText(h, text, 256);
      found.Add(text.ToString() + " [pid " + pid + "]");
      return true;
    };
    EnumWindows(callback, IntPtr.Zero);
    return found.ToArray();
  }
  public static bool HasVisibleWindow(int[] pids, string title) {
    bool found = false;
    EnumProc callback = delegate (IntPtr h, IntPtr l) {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (Array.IndexOf(pids, (int)pid) < 0 || !IsWindowVisible(h)) return true;
      StringBuilder text = new StringBuilder(256);
      GetWindowText(h, text, 256);
      if (text.ToString() == title) { found = true; return false; }
      return true;
    };
    EnumWindows(callback, IntPtr.Zero);
    return found;
  }
}
"@

function Get-Tree([int]$RootId) {
  $rows = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine
  $ids = New-Object System.Collections.Generic.HashSet[int]
  [void]$ids.Add($RootId)
  do {
    $before = $ids.Count
    foreach ($row in $rows) {
      if ($ids.Contains([int]$row.ParentProcessId)) { [void]$ids.Add([int]$row.ProcessId) }
    }
  } while ($ids.Count -gt $before)
  $rows | Where-Object { $ids.Contains([int]$_.ProcessId) }
}

$work = Join-Path ([IO.Path]::GetTempPath()) ("uriel-measure-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $work | Out-Null
if ($ProfileDir -eq "") { $ProfileDir = Join-Path $work "webview" }
$ExtraArgs = $ExtraArgs.Replace("{WORK}", $work)
$env:APP_DATA_DIR = Join-Path $work "data"
$env:APP_PORT = "0"
$env:WEBVIEW2_USER_DATA_FOLDER = $ProfileDir

# How busy the PC was when the run began: other builds and agents inflate every number below.
$cpuLoadBefore = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
$watch = [Diagnostics.Stopwatch]::StartNew()
$startArgs = @{ FilePath = $Exe; PassThru = $true }
if ($ExtraArgs -ne "") { $startArgs.ArgumentList = $ExtraArgs }
$proc = Start-Process @startArgs
$shownMs = $null
try {
  while ($watch.ElapsedMilliseconds -lt 30000) {
    $pids = @(Get-Tree $proc.Id | ForEach-Object { [int]$_.ProcessId })
    if ([Probe]::HasVisibleWindow($pids, $Title)) { $shownMs = $watch.ElapsedMilliseconds; break }
    Start-Sleep -Milliseconds 10
  }
  Start-Sleep -Seconds $Settle
  $tree = @(Get-Tree $proc.Id)
  $rows = foreach ($member in $tree) {
    $p = Get-Process -Id $member.ProcessId -ErrorAction SilentlyContinue
    if ($null -ne $p) {
      # Chromium helpers say what they are (--type=renderer, gpu-process, ...); a direct child
      # without a type is the server; the root is the shell itself.
      $role = if ($member.ProcessId -eq $proc.Id) { "shell" }
        elseif ("$($member.CommandLine)" -match '--type=([\w-]+)') { $matches[1] }
        elseif ($member.ParentProcessId -eq $proc.Id -and $member.Name -notmatch 'msedgewebview2') { "server" }
        elseif ("$($member.Name)" -match 'msedgewebview2') { "browser" }
        else { "agent-or-console" }
      [pscustomobject]@{ name = $member.Name; role = $role; id = $member.ProcessId; workingSetMB = [math]::Round($p.WorkingSet64 / 1MB, 1); privateMB = [math]::Round($p.PrivateMemorySize64 / 1MB, 1) }
    }
  }
  $root = $rows | Where-Object { $_.id -eq $proc.Id }
  [pscustomobject]@{
    exe            = $Exe
    cpuLoadPercentBefore = $cpuLoadBefore
    windowShownMs  = $shownMs
    settleSeconds  = $Settle
    processCount   = @($rows).Count
    rootWorkingSetMB = $root.workingSetMB
    rootPrivateMB    = $root.privateMB
    # The window side only: the shell and its Chromium/WebView2 processes, without the server and
    # the agents it starts (those are the same in both shells).
    uiWorkingSetMB = [math]::Round((($rows | Where-Object { $_.role -notin @("server", "agent-or-console") } | Measure-Object workingSetMB -Sum).Sum), 1)
    uiPrivateMB    = [math]::Round((($rows | Where-Object { $_.role -notin @("server", "agent-or-console") } | Measure-Object privateMB -Sum).Sum), 1)
    serverWorkingSetMB = [math]::Round((($rows | Where-Object { $_.role -eq "server" } | Measure-Object workingSetMB -Sum).Sum), 1)
    treeWorkingSetMB = [math]::Round((($rows | Measure-Object workingSetMB -Sum).Sum), 1)
    treePrivateMB    = [math]::Round((($rows | Measure-Object privateMB -Sum).Sum), 1)
    visibleWindows = @([Probe]::VisibleWindows(@($tree | ForEach-Object { [int]$_.ProcessId })))
    processes      = $rows
  } | ConvertTo-Json -Depth 4
} finally {
  # End only what this run started: the root and its descendants.
  foreach ($member in @(Get-Tree $proc.Id)) {
    Stop-Process -Id $member.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 800
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
