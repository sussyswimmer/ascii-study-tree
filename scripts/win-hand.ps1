# The hands and eyes of try-app.ts on Windows: reads one JSON order a line and answers with one
# JSON line. Real mouse and keyboard input, the windows on screen, and what a screen reader sees
# of the taskbar. Runs in Windows PowerShell 5.1, which has UI Automation and the WinRT types.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class W {
  public delegate bool Each(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Ri, B; }
  [DllImport("user32.dll")] public static extern bool EnumWindows(Each e, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] public static extern IntPtr GetLong(IntPtr h, int i);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool SetWindowTextW(IntPtr h, string s);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", EntryPoint="SystemParametersInfoW")] public static extern bool Info(uint a, uint n, IntPtr v, uint f);
  [DllImport("user32.dll", EntryPoint="SystemParametersInfoW")] public static extern bool InfoOut(uint a, uint n, out int v, uint f);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int how);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
  public static List<IntPtr> All() { var l = new List<IntPtr>(); EnumWindows((h, p) => { l.Add(h); return true; }, IntPtr.Zero); return l; }
  public static string Text(IntPtr h) { var s = new StringBuilder(512); GetWindowTextW(h, s, 512); return s.ToString(); }
  public static string Class(IntPtr h) { var s = new StringBuilder(256); GetClassNameW(h, s, 256); return s.ToString(); }
}
"@
$none = [UIntPtr]::Zero
$apps = @{}

function Window($h) {
  $of = [uint32]0; [void][W]::GetWindowThreadProcessId($h, [ref]$of)
  $r = New-Object W+R; [void][W]::GetWindowRect($h, [ref]$r)
  $ex = [W]::GetLong($h, -20).ToInt64()
  @{ hwnd = $h.ToInt64(); pid = $of; title = [W]::Text($h); class = [W]::Class($h); visible = [W]::IsWindowVisible($h)
     topmost = ($ex -band 8) -ne 0; tool = ($ex -band 0x80) -ne 0; x = $r.L; y = $r.T; w = $r.Ri - $r.L; h = $r.B - $r.T }
}

function Click($x, $y, [bool]$right) {
  [void][W]::SetCursorPos($x, $y); Start-Sleep -Milliseconds 60
  $down, $up = if ($right) { 8, 16 } else { 2, 4 }
  [W]::mouse_event($down, 0, 0, 0, $none); Start-Sleep -Milliseconds 40; [W]::mouse_event($up, 0, 0, 0, $none)
}

# Buttons of the taskbar and of its overflow, by name.
function TaskbarFind([string]$start) {
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $all = [System.Windows.Automation.Condition]::TrueCondition
  foreach ($h in [W]::All()) {
    if (@("Shell_TrayWnd", "TopLevelWindowForOverflowXamlIsland", "NotifyIconOverflowWindow") -notcontains [W]::Class($h)) { continue }
    if (-not [W]::IsWindowVisible($h)) { continue }
    $bar = [System.Windows.Automation.AutomationElement]::FromHandle($h)
    foreach ($e in $bar.FindAll([System.Windows.Automation.TreeScope]::Descendants, $all)) {
      $c = $e.Current
      if ($c.Name -and $c.Name.StartsWith($start) -and $c.BoundingRectangle.Width -gt 0 -and $c.ClassName -notlike "Taskbar.TaskListButton*") {
        $b = $c.BoundingRectangle
        return @{ name = $c.Name; class = $c.ClassName; x = [int]($b.X + $b.Width / 2); y = [int]($b.Y + $b.Height / 2) }
      }
    }
  }
  return $null
}

function Do-Order($o) {
  switch ($o.do) {
    "front" { return Window ([W]::GetForegroundWindow()) }
    "room" { $a = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea; return @{ x = $a.X; y = $a.Y; w = $a.Width; h = $a.Height } }
    "windows" { return ,@([W]::All() | ForEach-Object { Window $_ } | Where-Object { $_.pid -eq $o.pid }) }
    "open" {
      $p = Start-Process $o.exe -PassThru
      for ($i = 0; $i -lt 60; $i++) { Start-Sleep -Milliseconds 250; $p.Refresh(); if ($p.MainWindowHandle -ne 0) { break } }
      $apps["$($p.Id)"] = $p
      [void][W]::SetWindowPos($p.MainWindowHandle, [IntPtr]::Zero, 40, 60, 600, 420, 0)
      return Window $p.MainWindowHandle
    }
    "title" { return [W]::SetWindowTextW([IntPtr][int64]$o.hwnd, $o.text) }
    "place" { return [W]::SetWindowPos([IntPtr][int64]$o.hwnd, [IntPtr]::Zero, $o.x, $o.y, $o.w, $o.h, 0x14) }
    # "Animation effects" in Windows' settings: whether it was on, after turning it on.
    "motion" {
      $was = 0; [void][W]::InfoOut(0x1042, 0, [ref]$was, 0); [void][W]::Info(0x1043, 0, [IntPtr]1, 3)
      return $was -ne 0
    }
    "show" { return [W]::ShowWindowAsync([IntPtr][int64]$o.hwnd, $o.how) }
    "close" { return [W]::PostMessageW([IntPtr][int64]$o.hwnd, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) }
    "click" { Click $o.x $o.y ([bool]$o.right); return $true }
    "nudge" { [W]::mouse_event(1, 1, 0, 0, $none); [W]::mouse_event(1, -1, 0, 0, $none); return $true }
    "keys" {
      foreach ($k in $o.vk) { [W]::keybd_event($k, 0, 0, $none); Start-Sleep -Milliseconds 30 }
      $back = @($o.vk); [array]::Reverse($back)
      foreach ($k in $back) { [W]::keybd_event($k, 0, 2, $none); Start-Sleep -Milliseconds 30 }
      return $true
    }
    "taskbar" { return TaskbarFind $o.name }
    "toasts" {
      [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
      $list = [Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory($o.app)
      return ,@($list | ForEach-Object { $_.Content.InnerText })
    }
    "shot" {
      $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
      $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size); $bmp.Save($o.path); $g.Dispose(); $bmp.Dispose()
      return $true
    }
    "end" { foreach ($p in $apps.Values) { if (-not $p.HasExited) { $p.Kill() } }; return $true }
  }
  throw "No such order: $($o.do)"
}

[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $o = $line | ConvertFrom-Json
  try { $answer = @{ ok = $true; value = (Do-Order $o) } } catch { $answer = @{ ok = $false; error = "$_" } }
  [Console]::Out.WriteLine(($answer | ConvertTo-Json -Compress -Depth 6)); [Console]::Out.Flush()
  if ($o.do -eq "end") { break }
}
