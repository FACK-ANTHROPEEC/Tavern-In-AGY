$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
. "$PSScriptRoot/../plugin/sidecars/tavern-fullscreen.ps1"

function Test-Fit($x, $y, $width, $height, $edge, $header) {
    $screen = [Drawing.Rectangle]::new($x, $y, $width, $height)
    $window = [Drawing.Rectangle]::new(($x + 50), ($y + 60), 900, 700)
    $panel = [Drawing.Rectangle]::new(($window.X + $edge), ($window.Y + $header),
        (900 - 2 * $edge), (700 - $header - $edge))
    $fit = Get-PanelAdjustment $window $panel $screen
    if ($fit.X + $edge -ne $x -or $fit.Y + $header -ne $y -or
        $fit.Width - 2 * $edge -ne $width -or $fit.Height - $header - $edge -ne $height) {
        throw "Incorrect fit for $screen"
    }
    $final = [Drawing.Rectangle]::new($fit.X, $fit.Y, $fit.Width, $fit.Height)
    if ((Get-PanelAdjustment $final $screen $screen).ErrorPixels -ne 0) { throw 'Unstable fit' }
}

foreach ($case in @(@(96,5), @(144,8), @(192,10))) {
    $display = [Drawing.Rectangle]::new(-2560, 0, 2560, 1440)
    $target = Get-PanelTarget $display $case[0]
    $pad = $case[1]
    if ($target.Left -ne -2560-$pad -or $target.Top -ne -$pad -or
        $target.Right -ne $pad -or $target.Bottom -ne 1440+$pad -or $display.Width -ne 2560) {
        throw "Unexpected fullscreen overscan at DPI $($case[0])"
    }
}

Test-Fit 0 0 1920 1080 8 46
Test-Fit -2560 0 2560 1440 12 69
Test-Fit 1920 -480 3840 2160 16 92
Test-Fit 0 -1920 1080 1920 10 58

$screen = [Drawing.Rectangle]::new(0, 0, 1920, 1080)
# A 50% split grows by 100 pixels for every 200 added to the window.
$adjusted = Get-PanelAdjustment ([Drawing.Rectangle]::new(0,0,1200,1080)) `
    ([Drawing.Rectangle]::new(600,0,600,1080)) $screen `
    ([Drawing.Rectangle]::new(0,0,1000,1080)) ([Drawing.Rectangle]::new(500,0,500,1080))
if ($adjusted.Width -ne 3840 -or $adjusted.X -ne -1920) { throw 'Split ratio mismatch' }
$rejected = $false
try {
    Get-PanelAdjustment $screen ([Drawing.Rectangle]::new(1740, 70, 180, 1000)) $screen
} catch { $rejected = $true }
if (!$rejected) { throw 'Accepted a tiny panel' }
Write-Output 'Panel geometry tests passed'
