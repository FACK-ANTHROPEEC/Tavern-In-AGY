param(
  [ValidateSet('Install', 'Uninstall')][string]$Mode = 'Install',
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$Arguments
)
$ErrorActionPreference = 'Stop'

# Locate a Node.js runtime >= 20 (system node first, then Antigravity bundled agy-node).
$agyCandidates = @()
$agyCommand = Get-Command node -CommandType Application -ErrorAction SilentlyContinue
if ($agyCommand) { $agyCandidates += $agyCommand.Source }

$agyAppData = $env:APPDATA
if (-not $agyAppData) { $agyAppData = Join-Path $env:USERPROFILE 'AppData\Roaming' }
$agyCandidates += (Join-Path $agyAppData 'Antigravity/bin/agy-node.cmd')
$agyCandidates += (Join-Path $agyAppData 'Antigravity/bin/agy-node.exe')

$agyRuntime = $null
foreach ($agyCandidate in $agyCandidates) {
  if (-not (Test-Path -LiteralPath $agyCandidate)) { continue }
  try { $agyVersion = & $agyCandidate --version 2>$null } catch { continue }
  if ($LASTEXITCODE -eq 0 -and "$agyVersion".Trim() -match '^v(\d+)\.(\d+)\.\d+') {
    if ([int]$Matches[1] -ge 20) {
      $agyRuntime = $agyCandidate
      break
    }
  }
}

if (-not $agyRuntime) {
  throw 'Node.js 20+ not found. Please install Node.js 20+ or start Antigravity once first.'
}

$agyScript = if ($Mode -eq 'Uninstall') { 'scripts/uninstall.mjs' } else { 'scripts/install.mjs' }
$agyScriptPath = Join-Path $PSScriptRoot $agyScript

# Leave the plugin directory before deleting it on Windows.
if ($Mode -eq 'Uninstall') {
  $agyTempDir = if ($env:TEMP) { $env:TEMP } elseif ($env:TMP) { $env:TMP } else { $env:USERPROFILE }
  if ($agyTempDir -and (Test-Path -LiteralPath $agyTempDir)) {
    Set-Location -LiteralPath $agyTempDir
  }
}

& $agyRuntime $agyScriptPath @Arguments
exit $LASTEXITCODE
