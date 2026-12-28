$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/../src/ps-parse.ps1"
$module = "$HOME/.local/share/meshcentral-preflight/PSScriptAnalyzer/1.25.0/PSScriptAnalyzer.psd1"
foreach ($version in '3.0','4.0','5.1') {
    $result = Read-StaticCommand 'Write-Output $(Get-Service -Name EventLog) | Select-Object Name,Status' $version $module
    if (($result.commands.name -join ',') -ne 'Write-Output,Get-Service,Select-Object' -or
        $result.commands[0].parameters.Count -or !$result.commands[1].parameters[0].hasArgument) { throw 'Nested command metadata mismatch.' }
}
$result = Read-StaticCommand 'Restart-Service -Force -Name' '5.1' $module
if ($result.commands[0].parameters.Count -ne 2 -or $result.commands[0].parameters.hasArgument -contains $true) { throw 'Missing values misdetected.' }
foreach ($case in @{
    'Get-Service "bad' = 'Syntax error at 1:'
    'Get-Date && Get-Service' = 'PSUseCompatibleSyntax'
    '$x ?? 1' = 'PSUseCompatibleSyntax'
    '$x ? 1 : 2' = 'PSUseCompatibleSyntax'
    'Get-Service | ForEach-Object -Parallel { $_ }' = 'requires PowerShell 7'
    'Invoke-Expression marker' = 'PSAvoidUsingInvokeExpression'
}.GetEnumerator()) {
    try { Read-StaticCommand $case.Key '5.1' $module; throw 'Accepted invalid input.' }
    catch { if ($_.Exception.Message -notmatch $case.Value) { throw } }
}
'PowerShell parser and compatibility checks passed.'
