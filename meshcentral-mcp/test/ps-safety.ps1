using namespace System.Management.Automation.Language
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. "$PSScriptRoot/../src/ps-safety.ps1"

function Check($Code, $Expected, $Warning) {
    $errors = $null
    $tree = [Parser]::ParseInput($Code, [ref]$null, [ref]$errors)
    if ($errors.Count) { throw "Invalid fixture: $Code" }
    try { $result = Get-CommandSafety $tree }
    catch {
        if ($Expected -ne 'BLOCK' -or $_.Exception.Message -match 'Marker123' -or $_.FullyQualifiedErrorId -ne $_.Exception.Message) { throw }
        return
    }
    if ($result -isnot [hashtable] -or $result.Count -ne 2 -or $result.risk -cne $Expected -or
        $result.warnings -isnot [string[]] -or (!$Warning -and $result.warnings.Count) -or
        ($Warning -and !($result.warnings -match $Warning))) { throw "Expected $Expected ($Warning): $Code" }
}

foreach ($code in @('Get-Service', 'GET-NetAdapter -IncludeHidden | Select-Object Name,Status',
    'Get-CimInstance Win32_OperatingSystem', 'Get-CimInstance -ClassName Win32_OperatingSystem | Select-Object Caption',
    'Write-Output "diagnostic"', '$PSVersionTable.PSVersion', 'whoami', 'whoami /user', 'whoami.exe', 'whoami.exe /user',
    '$PSVersionTable.PSVersion; Get-Service -Name EventLog | Select-Object Name,Status')) { Check $code LOW }
foreach ($code in @('Add-Content sample more', 'New-Item sample -ItemType File', 'Set-Service -Name Demo -StartupType Automatic', 'Get-Service | Where-Object { $_.Status -eq "Running" }',
    'Write-Output $(Start-Service Demo)', 'Get-CimInstance -Query "SELECT * FROM Win32_Process"')) { Check $code MEDIUM }
Check 'Get-Service -ComputerName example' HIGH 'other computers'
Check 'Get-CimInstance -CimSession example Win32_OperatingSystem' HIGH 'other computers'
Check 'Set-Service -Name MeshAgent -StartupType Disabled' HIGH 'MeshAgent'
foreach ($code in @('Set-Service Demo -Status Running', 'Set-Service Demo -StartupType 4',
    'Set-Service -Name $target -StartupType Automatic', 'Get-Service Demo | Set-Service -StartupType Manual')) { Check $code HIGH 'MeshAgent' }
Check 'Get-Service | Stop-Service' HIGH 'service'
Check 'Restart-Service MeshAgent -Force' HIGH 'MeshAgent'
Check 'Stop-Process -Name MeshAgent' HIGH 'MeshAgent'
Check 'Remove-Item example -Force' HIGH 'confirmation'
foreach ($code in @('Remove-Item example', 'Clear-Content -LiteralPath C:\example', 'Remove-ItemProperty -Path example -Name value')) { Check $code HIGH 'data loss' }
foreach ($code in @('Set-Content example replacement', 'Copy-Item a b', 'Move-Item a b', 'Set-ItemProperty example key value')) { Check $code HIGH 'overwrite' }
Check 'Set-Service Demo -cf:$false' HIGH 'suppressed'
Check 'Write-Output "$(Restart-Computer)"' HIGH 'reboot'
Check 'Get-NetAdapter | Disable-NetAdapter -Confirm:$false' HIGH 'network'
Check 'Set-NetFirewallProfile -Enabled False' HIGH 'firewall'
Check 'Set-DnsClientServerAddress -ResetServerAddresses' HIGH 'DNS'
Check 'Get-Item HKCU:\Software' HIGH 'SYSTEM'
Check 'Write-Output "$env:USERPROFILE"' HIGH 'SYSTEM'
Check 'Set-Service Demo -Confirm:$false' HIGH 'suppressed'
Check 'Stop-Service Demo -Confirm:$false | Select-Object Name' HIGH 'suppressed'
foreach ($code in @('', '# comment', 'Clear-Disk -Number 1', 'Get-Volume | Format-Volume', 'Write-Output $(Clear-Disk)',
    'Remove-Item C:\*', 'Remove-Item -Path C:\demo -Recurse', 'Remove-Item "C:\demo\file?.txt"',
    'Remove-Item a,b', 'Remove-Item $paths', 'Get-ChildItem | Remove-Item', 'Clear-Content *.txt', 'Stop-Service Demo -cf',
    'Get-Service | Where-Object { Read-Host Marker123 }', 'Get-Credential', 'Get-Content example -Wait', 'Stop-Service Demo -Confirm',
    'Invoke-Expression Marker123', 'Start-Process Marker123', 'Add-Type Marker123', 'Import-Module Marker123', 'Invoke-Command { Get-Service }',
    'Get-Service | ForEach-Object Stop', 'gsv', 'whoami /all', 'whoami.exe /all', 'Get-Service -ErrorAction Inquire', 'C:\Marker123.exe', 'Module\Get-Service',
    '& $variable', '. ./Marker123.ps1', 'Get-Service @params', '(Get-Service).Stop()', '[Console]::ReadLine()',
    'Write-Output $obj.$property', 'Write-Output 1 > Marker123', 'Get-Service 2>&1', 'Get-Service &', 'Get-Service --% foo',
    'Get-`Service', "Get-Service`nGet-NetAdapter", 'Write-Output "$(Invoke-Expression Marker123)"')) { Check $code BLOCK }
'PowerShell AST safety checks passed.'
