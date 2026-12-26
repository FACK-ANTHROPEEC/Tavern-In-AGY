param([switch]$Verify)

# Work in physical screen coordinates, including negative monitor origins.
function Get-PanelAdjustment($window, $panel, $screen, $lastWindow, $lastPanel) {
    $left = $panel.Left - $window.Left
    $top = $panel.Top - $window.Top
    $right = $window.Right - $panel.Right
    $bottom = $window.Bottom - $panel.Bottom
    # Keep the chat in split view. Reject tiny or unrelated documents.
    if ($panel.Width -lt 0.18 * $window.Width -or $panel.Height -lt 0.65 * $window.Height -or
        [Math]::Min([Math]::Min($left, $right), [Math]::Min($top, $bottom)) -lt -2) {
        throw '请先拉宽酒馆面板。 Widen the panel first.'
    }
    $errorPixels = @(
        [Math]::Abs($screen.Left - $panel.Left)
        [Math]::Abs($screen.Top - $panel.Top)
        [Math]::Abs($screen.Right - $panel.Right)
        [Math]::Abs($screen.Bottom - $panel.Bottom)
    ) | Measure-Object -Maximum
    # Estimate the split ratio from observed width changes. Keep the right edge anchored.
    $extra = 0
    if ($lastWindow -and [Math]::Abs($window.Width - $lastWindow.Width) -gt 12) {
        $ratio = ($panel.Width - $lastPanel.Width) / ($window.Width - $lastWindow.Width)
        if ($ratio -ge 0.18 -and $ratio -lt 1) {
            $extra = [Math]::Round(($screen.Width - $panel.Width) * (1 / $ratio - 1))
        }
    }
    [pscustomobject]@{
        X = $screen.Left - $left - $extra
        Y = $screen.Top - $top
        Width = $screen.Width + $left + $right + $extra
        Height = $screen.Height + $top + $bottom
        ErrorPixels = $errorPixels.Maximum
    }
}

function Get-PanelTarget([Drawing.Rectangle]$screen, [int]$dpi) {
    $inset = [int][Math]::Ceiling(5 * [Math]::Max(96, $dpi) / 96.0)
    return [Drawing.Rectangle]::Inflate($screen, $inset, $inset)
}

# Dot sourcing exposes the geometry functions for headless tests.
if ($MyInvocation.InvocationName -eq '.') { return }
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class TavernFit {
 [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
 [DllImport("gdi32.dll")] public static extern IntPtr CreateRectRgn(int x,int y,int r,int b);
 [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr r);
 [DllImport("user32.dll")] public static extern int GetWindowRgn(IntPtr h,IntPtr r);
 [DllImport("user32.dll")] public static extern int SetWindowRgn(IntPtr h,IntPtr r,bool repaint);
 public static void Clip(IntPtr h,int x,int y,int w,int height) {
    var region = CreateRectRgn(x,y,x+w,y+height);
    if (region == IntPtr.Zero) throw new InvalidOperationException("CreateRectRgn failed");
    if (SetWindowRgn(h,region,true)==0) {
        DeleteObject(region);
        throw new InvalidOperationException("SetWindowRgn failed");
    }
 }
 [StructLayout(LayoutKind.Sequential)] public struct Rect {public int l,t,r,b;}
 [StructLayout(LayoutKind.Sequential)] public struct Placement {public int size,flags,show,minX,minY,maxX,maxY; public Rect normal;}
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
 [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr h,ref Placement p);
 [DllImport("user32.dll")] public static extern bool SetWindowPlacement(IntPtr h,ref Placement p);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out Rect r);
 [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr z,int x,int y,int w,int height,int f);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int cmd);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int k);
 [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h,int i);
}
"@

function Find-Control($root, $kind, $names) {
    $type = [System.Windows.Automation.ControlType]::$kind
    foreach ($name in $names) {
        $filter = [System.Windows.Automation.AndCondition]::new(
            [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, $name),
            [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $type))
        $item = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $filter)
        if ($item -and !$item.Current.IsOffscreen) { return $item }
    }
}

function Invoke-PanelButton($button) {
    $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    Start-Sleep -Milliseconds 450
}

function Show-TavernPanel($h, $root) {
    $saved = New-Object TavernFit+Placement
    $saved.size = [Runtime.InteropServices.Marshal]::SizeOf($saved)
    if (![TavernFit]::GetWindowPlacement($h, [ref]$saved) -or $saved.show -notin 1,3) {
        throw '请先还原窗口。 Restore the window first.'
    }
    $screen = [System.Windows.Forms.Screen]::FromHandle($h).Bounds
    # Overscan the rounded webview, but clip the host to the physical monitor.
    $target = Get-PanelTarget $screen ([TavernFit]::GetDpiForWindow($h))
    # WS_EX_TOPMOST, HWND_TOPMOST and HWND_NOTOPMOST
    $oldZ = if ([TavernFit]::GetWindowLong($h, -20) -band 8) { -1 } else { -2 }
    if ($Verify) { $null = [TavernFit]::SetForegroundWindow($h); Start-Sleep -Milliseconds 250 }
    if ([TavernFit]::GetForegroundWindow() -ne $h) { throw '请先激活窗口。 Activate Antigravity first.' }
    $expanded = $moved = $clipped = $false
    $previous = [TavernFit]::CreateRectRgn(0,0,0,0)
    if (!$previous.ToInt64()) { throw 'Cannot save window region' }
    if (![TavernFit]::GetWindowRgn($h,$previous)) {
        $null = [TavernFit]::DeleteObject($previous)
        $previous = [IntPtr]::Zero
    }
    try {
        # The maximized panel has a floating host composer. Use split view instead.
        $button = Find-Control $root Button @('还原面板', 'Restore Panel')
        if ($button) {
            Invoke-PanelButton $button
            $expanded = $true
        }
        if ($saved.show -eq 3) {
            $moved = $true
            $null = [TavernFit]::ShowWindow($h, 9) # SW_RESTORE
            Start-Sleep -Milliseconds 450
        }

        # Chromium may round fractional DIP coordinates differently after resize.
        $rect = New-Object TavernFit+Rect
        $lastWindow = $lastPanel = $null
        for ($i = 0; $i -le 10; $i++) {
            if ([TavernFit]::GetForegroundWindow() -ne $h) { throw "窗口已失焦" }
            # UI Automation can briefly report the old document after a native resize.
            for ($sample = 0; ; $sample++) {
                $doc = Find-Control $root Document 'TavernInAGY'
                if (![TavernFit]::GetWindowRect($h, [ref]$rect)) { throw 'Window unavailable' }
                $window = [Drawing.Rectangle]::FromLTRB($rect.l, $rect.t, $rect.r, $rect.b)
                try {
                    if (!$doc) { throw '找不到酒馆面板。 Panel unavailable.' }
                    $panel = $doc.Current.BoundingRectangle
                    $fit = Get-PanelAdjustment $window $panel $target $lastWindow $lastPanel
                    break
                } catch {
                    if ($sample -ge 5) { throw }
                    Start-Sleep -Milliseconds 120
                }
            }
            if ([TavernFit]::GetForegroundWindow() -ne $h) { throw '窗口已失焦' }
            $lastWindow = $window
            $lastPanel = $panel
            if ($Verify) { Write-Output "Panel $panel / screen $screen" }
            if ($fit.ErrorPixels -le 1 -or ($i -eq 10 -and $fit.ErrorPixels -le 3)) { break }
            if ($i -eq 10) { throw '无法匹配屏幕。 Panel did not fit.' }
            if ($fit.Width -gt 6 * $screen.Width) { throw '请先拉宽面板。 Widen the panel first.' }
            $moved = $true
            # Keep the off-screen chat out of adjacent displays.
            [TavernFit]::Clip($h, ($screen.X-$fit.X), ($screen.Y-$fit.Y), $screen.Width, $screen.Height)
            $clipped = $true
            if (![TavernFit]::SetWindowPos($h, [IntPtr](-1), $fit.X, $fit.Y, $fit.Width, $fit.Height, 0)) {
                throw '无法调整窗口。 Resize failed.'
            }
            Start-Sleep -Milliseconds 300
        }
        if (Find-Control $root Button @('随意提问','Ask anything')) {
            throw '宿主输入框仍在显示，请先还原面板。 Restore the panel first.'
        }
        if ($Verify) { return }
        # The parent closes stdin on toggle or shutdown. EOF also handles a crashed MCP server.
        $reader = [IO.StreamReader]::new([Console]::OpenStandardInput())
        $stop = $reader.ReadLineAsync()
        [Console]::WriteLine('READY')
        while (!$stop.IsCompleted -and [TavernFit]::GetForegroundWindow() -eq $h -and
               [TavernFit]::GetAsyncKeyState(27) -ge 0) {
            Start-Sleep -Milliseconds 50
        }
    } finally {
        if ($clipped -and [TavernFit]::SetWindowRgn($h,$previous,$true)) { $previous = [IntPtr]::Zero }
        if ($previous.ToInt64()) { $null = [TavernFit]::DeleteObject($previous) }
        if ($moved) {
            # SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE
            $null = [TavernFit]::SetWindowPos($h, [IntPtr]$oldZ, 0, 0, 0, 0, 19)
            $null = [TavernFit]::SetWindowPlacement($h, [ref]$saved)
        }
        if ($expanded) {
            $restore = Find-Control $root Button @('最大化面板', 'Maximize Panel')
            if ($restore) { Invoke-PanelButton $restore }
        }
    }
}

$mutex = [Threading.Mutex]::new($false, 'Local\TavernInAGY.PanelFit')
if (!$mutex.WaitOne(0)) { exit }
try {
    if (![TavernFit]::SetThreadDpiAwarenessContext([IntPtr](-4)).ToInt64()) { throw 'Per-monitor DPI v2 unavailable.' }
    # Electron can own several windows in a single process.
    $ids = @(Get-Process Antigravity -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
    $windows = [System.Windows.Automation.AutomationElement]::RootElement.FindAll(
        [System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
    $targets = @(foreach ($root in $windows) {
        if ((!$Verify -and $root.Current.NativeWindowHandle -ne [TavernFit]::GetForegroundWindow().ToInt64()) -or $root.Current.ProcessId -notin $ids -or $root.Current.IsOffscreen -or !$root.Current.NativeWindowHandle) { continue }
        if (Find-Control $root Document 'TavernInAGY') { $root }
    })
    if ($targets.Count -ne 1) { throw '请在前台窗口选中酒馆面板。 Select TavernInAGY in the foreground window.' }
    Show-TavernPanel ([IntPtr]$targets[0].Current.NativeWindowHandle) $targets[0]
} catch {
    if ($Verify) { throw }
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    [Console]::WriteLine('ERROR ' + $_.Exception.Message)
    exit 1
} finally {
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
