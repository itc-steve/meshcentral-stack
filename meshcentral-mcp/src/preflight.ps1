param([ValidateSet('3.0','4.0','5.1')][string]$Version, [string]$AnalyzerManifest)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/ps-parse.ps1"
. "$PSScriptRoot/ps-safety.ps1"

# The command is data, never a script file, shell argument or executable script block.
$parsed = $null
try {
    $parsed = Read-StaticCommand ([Console]::In.ReadToEnd()) $Version $AnalyzerManifest
    $result = Get-CommandSafety $parsed.tree
} catch {
    if (!$_.Exception.WasThrownFromThrowStatement) { exit 1 }
    $result = @{ denied = $_.Exception.Message }
}
if ($null -ne $parsed) { $result.commands = $parsed.commands }
[Console]::Write((ConvertTo-Json -InputObject $result -Depth 6 -Compress))
