function Get-CommandSafety($Tree) {
    $source = $Tree.Extent.Text
    if ($source -match '[\r\n`]|--%|#requires') {
        throw 'Use one line without escapes, parser directives or stop-parsing tokens.'
    }
    if (!$Tree.EndBlock -or !$Tree.EndBlock.Statements.Count) { throw 'Provide a command or diagnostic expression.' }
    $warnings = [Collections.Generic.HashSet[string]]::new()
    $risk = 'LOW'
    if ($source -match 'HKCU:|HKEY_CURRENT_USER|CurrentUser|\$HOME\b|(?:env:|%)(?:USERPROFILE|USERNAME|APPDATA|LOCALAPPDATA|HOMEPATH|TEMP|TMP)\b|(?:^|[\s''"])~(?:[\\/]|$)|\\Users\\') {
        [void]$warnings.Add('Current-user paths and settings refer to SYSTEM, not the desktop user. Check the intended profile.')
    }

    # Walk into script blocks and interpolated strings; never resolve a command or evaluate an argument.
    foreach ($node in $Tree.FindAll({ $true }, $true)) {
        switch ($node.GetType().Name) {
            'CommandAst' {
                $name = $node.GetCommandName()
                if ($node.InvocationOperator -ne 'Unknown' -or $name -notmatch '^(?:whoami(?:\.exe)?|[a-z]+-[a-z0-9]+)$' -or
                    $node.CommandElements[0].Extent.Text -cne $name) {
                    throw 'Use full literal cmdlet names without aliases, paths, module prefixes or invocation operators.'
                }
                switch -Regex ($name) {
                    '^whoami(?:\.exe)?$' {
                        if ($node.Extent.Text -notmatch '^whoami(?:\.exe)?(?:\s+/user)?$') { throw 'Use only whoami or whoami /user.' }
                    }
                    '^(Get-(Service|NetAdapter|Process|NetIPConfiguration|NetIPAddress|DnsClientServerAddress)|Select-Object|Write-Output)$' { break }
                    '^Get-CimInstance$' {
                        if ($node.Extent.Text -notmatch '^Get-CimInstance\s+(?:-ClassName\s+)?(Win32_OperatingSystem|Win32_ComputerSystem|Win32_BIOS)$') { $risk = 'MEDIUM' }
                    }
                    '^(Clear-Disk|Format-Volume|Remove-Partition|Initialize-Disk|Resize-Partition|Reset-PhysicalDisk|Remove-VirtualDisk)$' {
                        throw 'Destructive disk operations are blocked. Use Get-Disk or Get-Volume for inspection.'
                    }
                    '^Set-Service$' {
                        if ($node.Parent.PipelineElements[0] -ne $node -or
                            $node.Extent.Text -match 'MeshAgent|Disabled|Stopped|\$|\(|-Status\b|-StartupType\b(?!\s+(?:Automatic|Manual)\b)') {
                            [void]$warnings.Add('Changing or disabling a service can interrupt MeshAgent access. Verify the target and startup settings.')
                        }
                        $risk = 'MEDIUM'
                    }
                    '^(Remove-Item(Property)?|Clear-(Item(Property)?|Content))$' {
                        # A pipeline, array or computed path can turn one removal into many.
                        $single = $node.Parent.PipelineElements[0] -eq $node
                        foreach ($part in $node.CommandElements) {
                            if ($part -is [System.Management.Automation.Language.CommandParameterAst]) {
                                if ($part.Extent.Text -notmatch '^-(Path|LiteralPath|Name|(Force|Confirm|cf|WhatIf)(:\$(true|false))?)$') { $single = $false }
                            } elseif ($part -isnot [System.Management.Automation.Language.StringConstantExpressionAst] -or
                                $part.Value -match '[*?\[]|^(?:[a-z]:)?[\\/]*$') { $single = $false }
                        }
                        if (!$single) { throw 'Use a single literal target without recursion, wildcards or piped input for removal or clearing.' }
                        [void]$warnings.Add('Removing or clearing data can cause permanent data loss. Verify the target and backup.')
                    }
                    '^((Set|Copy|Move)-Item(Property)?|Set-Content)$' {
                        [void]$warnings.Add('This operation may overwrite existing data. Verify the destination and backup.')
                    }
                    '^Stop-Process$' {
                        [void]$warnings.Add('Stopping processes may terminate MeshAgent or lose unsaved work.')
                    }
                    '^(Stop|Restart)-Service$' {
                        [void]$warnings.Add('Stopping or restarting services can interrupt access, especially MeshAgent or its dependencies.')
                    }
                    '^(Restart|Stop)-Computer$' {
                        [void]$warnings.Add('Reboot or shutdown will disconnect the device and may lose unsaved work.')
                    }
                    '^(Set|New|Remove|Enable|Disable|Restart|Reset|Clear|Rename)-(NetAdapter\w*|NetIP\w*|NetRoute|NetConnectionProfile|NetFirewall\w*|DnsClient\w*|DnsServer\w*)$' {
                        [void]$warnings.Add('Network, firewall or DNS changes may disconnect MeshAgent or prevent reconnection.')
                    }
                    '^Get-(Net\w+|Dns\w+|Item|ItemProperty|ItemPropertyValue|ChildItem|Content|FileHash|Acl|Date|TimeZone|ComputerInfo|HotFix|WmiObject|WinEvent|EventLog|Disk|Volume|Partition|PhysicalDisk|PSDrive|Printer|LocalUser|LocalGroup|LocalGroupMember|ScheduledTask|ScheduledTaskInfo|WindowsFeature|BitLockerVolume|MpComputerStatus|PnpDevice|Counter|Uptime|Host|Location|Culture|ExecutionPolicy)$' { $risk = 'MEDIUM' }
                    '^(Test-(Path|Connection|NetConnection)|Resolve-DnsName|Where-Object|Sort-Object|Measure-Object|Group-Object|Select-String|Format-(Table|List|Wide)|Out-String|ConvertTo-Json|Write-Host|Start-Service|(New|Rename)-(Item|ItemProperty)|Add-Content)$' {
                        $risk = 'MEDIUM'
                    }
                    default { throw 'Unsupported command. Use direct diagnostic or administrative cmdlets without prompts, execution or code loading.' }
                }
            }
            'CommandParameterAst' {
                $p = $node.ParameterName
                if ($p -match '^(Credential|Cred|Wait|ShowWindow|AsJob|UseTransaction)$') { throw 'Remove interactive, waiting or background parameters.' }
                if ($p -in 'ComputerName','CN','CimSession','Session','PSComputerName','Server','RemoteComputerName') {
                    [void]$warnings.Add('This parameter can target other computers beyond the approved device. Verify the destination.')
                }
                if ($p -in 'ErrorAction','ea','WarningAction','wa','InformationAction','infa','ProgressAction') {
                    if ($node.Parent.Extent.Text -match '\b(Inquire|Suspend|Break)\b') { throw 'Use a non-interactive action preference.' }
                }
                if ($p -eq 'Force' -and $node.Parent.GetCommandName() -notmatch '^Get-' -and
                    (!$node.Argument -or $node.Argument.Extent.Text -ne '$false')) {
                    [void]$warnings.Add('Force may suppress confirmation or override safeguards. Verify the target.')
                }
                if ($p -in 'Confirm','cf') {
                    if (!$node.Argument -or $node.Argument.Extent.Text -ne '$false') { throw 'Remove confirmation prompts for non-interactive use.' }
                    [void]$warnings.Add('Confirmation is suppressed. Verify the target and impact before approving.')
                }
                if ($p -notin 'Name','DisplayName','Property','ExpandProperty','First','Last','Skip','Unique','ClassName','NoEnumerate','IncludeHidden','InterfaceAlias','AddressFamily') { $risk = 'MEDIUM' }
            }
            'PipelineAst' { if ($node.Background) { throw 'Run the pipeline in the foreground.' } }
            'VariableExpressionAst' {
                if ($node.Splatted) { throw 'Spell out parameters instead of splatting.' }
                if ($node.VariablePath.UserPath -notin 'PSVersionTable','false','true','null') { $risk = 'MEDIUM' }
            }
            'MemberExpressionAst' {
                if ($node.Static -or $node.Member.GetType().Name -ne 'StringConstantExpressionAst') { throw 'Use literal instance property names only.' }
                if ($node.Extent.Text -ne '$PSVersionTable.PSVersion') { $risk = 'MEDIUM' }
            }
            'ScriptBlockExpressionAst' {
                if ($node.Parent.GetType().Name -ne 'CommandAst' -or $node.Parent.GetCommandName() -ne 'Where-Object') {
                    throw 'Use a direct pipeline instead of an executable script block.'
                }
            }
            'BinaryExpressionAst' {
                if ($node.Operator -notmatch '^(?:[ic]?(?:eq|ne|lt|gt|le|ge|like|notlike|match|notmatch)|and|or)$') { throw 'Use simple comparisons only.' }
                $risk = 'MEDIUM'
            }
            'ScriptBlockAst' {}
            'NamedBlockAst' {}
            'CommandExpressionAst' { if ($node.Extent.Text -ne '$PSVersionTable.PSVersion') { $risk = 'MEDIUM' } }
            'ConstantExpressionAst' {}
            'StringConstantExpressionAst' {}
            'ExpandableStringExpressionAst' {}
            'ArrayLiteralAst' {}
            'ParenExpressionAst' {}
            'SubExpressionAst' {}
            'StatementBlockAst' {}
            default { throw 'Use a simple pipeline without methods, redirection, assignments or control flow.' }
        }
    }
    if ($warnings.Count) { $risk = 'HIGH' }
    return @{ risk = $risk; warnings = [string[]]@($warnings) }
}
