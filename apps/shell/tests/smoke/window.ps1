# Win32 window helper for the shell smoke test (tests/smoke/shell.mjs). Prints one JSON value.
#   list -Pids 12,34            every top-level window owned by those processes
#   set-rect -Hwnd N -X -Y -W -H
#   show -Hwnd N -Cmd minimize|maximize|restore
#   close -Hwnd N               posts WM_CLOSE, like the window's close button
#   foreground                  the window that has the keyboard focus
param(
  [Parameter(Mandatory = $true)][string]$Action,
  [string]$Pids = "",
  [long]$Hwnd = 0,
  [int]$X = 0,
  [int]$Y = 0,
  [int]$W = 0,
  [int]$H = 0,
  [string]$Cmd = ""
)

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Win {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@

[void][Win]::SetProcessDPIAware()

function Describe([IntPtr]$handle) {
  $procId = [uint32]0
  [void][Win]::GetWindowThreadProcessId($handle, [ref]$procId)
  $title = New-Object System.Text.StringBuilder 256
  $class = New-Object System.Text.StringBuilder 256
  [void][Win]::GetWindowText($handle, $title, 256)
  [void][Win]::GetClassName($handle, $class, 256)
  $rect = New-Object Win+RECT
  [void][Win]::GetWindowRect($handle, [ref]$rect)
  [ordered]@{
    hwnd    = $handle.ToInt64()
    pid     = [int]$procId
    title   = $title.ToString()
    class   = $class.ToString()
    visible = [Win]::IsWindowVisible($handle)
    iconic  = [Win]::IsIconic($handle)
    zoomed  = [Win]::IsZoomed($handle)
    left    = $rect.Left
    top     = $rect.Top
    width   = $rect.Right - $rect.Left
    height  = $rect.Bottom - $rect.Top
  }
}

switch ($Action) {
  "list" {
    $wanted = @($Pids.Split(",", [StringSplitOptions]::RemoveEmptyEntries) | ForEach-Object { [int]$_ })
    $found = New-Object System.Collections.ArrayList
    $callback = [Win+EnumProc] {
      param($handle, $lparam)
      $procId = [uint32]0
      [void][Win]::GetWindowThreadProcessId($handle, [ref]$procId)
      if ($wanted -contains [int]$procId) { [void]$found.Add((Describe $handle)) }
      return $true
    }
    [void][Win]::EnumWindows($callback, [IntPtr]::Zero)
    ConvertTo-Json -InputObject @($found.ToArray()) -Depth 4 -Compress
  }
  "set-rect" {
    # SWP_NOZORDER | SWP_NOACTIVATE
    [void][Win]::SetWindowPos([IntPtr]$Hwnd, [IntPtr]::Zero, $X, $Y, $W, $H, 0x0014)
    ConvertTo-Json -InputObject (Describe ([IntPtr]$Hwnd)) -Compress
  }
  "show" {
    $command = @{ minimize = 6; maximize = 3; restore = 9 }[$Cmd]
    [void][Win]::ShowWindow([IntPtr]$Hwnd, $command)
    ConvertTo-Json -InputObject (Describe ([IntPtr]$Hwnd)) -Compress
  }
  "close" {
    [void][Win]::PostMessage([IntPtr]$Hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
    "true"
  }
  "foreground" {
    ConvertTo-Json -InputObject (Describe ([Win]::GetForegroundWindow())) -Compress
  }
  default { throw "unknown action $Action" }
}
