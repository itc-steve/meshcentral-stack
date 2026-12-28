using namespace System.Management.Automation.Language

function Read-StaticCommand([string]$Text, [string]$Version, [string]$ModulePath) {
    $errors = $null
    $tree = [Parser]::ParseInput($Text, [ref]$null, [ref]$errors)
    if ($errors.Count) {
        $e = $errors[0]
        throw "Syntax error at $($e.Extent.StartLineNumber):$($e.Extent.StartColumnNumber): $($e.ErrorId)."
    }
    $settings = @{
        IncludeRules = @('PSUseCompatibleSyntax', 'PSAvoidUsingInvokeExpression', 'PSAvoidUsingPlainTextForPassword')
        Rules = @{ PSUseCompatibleSyntax = @{ Enable = $true; TargetVersions = @($Version) } }
    }
    try {
        Import-Module $ModulePath -RequiredVersion 1.25.0 -ErrorAction Stop
        $findings = @(Invoke-ScriptAnalyzer -ScriptDefinition $Text -Settings $settings -ErrorAction Stop)
    } catch { throw 'PSScriptAnalyzer 1.25.0 could not complete the static check.' }
    if ($findings.Count) {
        $issue = $findings[0]
        throw "Windows PowerShell $Version check at column $($issue.Extent.StartColumnNumber): $($issue.RuleName)."
    }

    $calls = foreach ($call in $tree.FindAll({ param($n) $n -is [CommandAst] }, $true)) {
        $name = $call.GetCommandName()
        if (!$name) { throw 'Dynamic command names cannot be verified.' }
        $parts = $call.CommandElements
        $parameters = for ($i = 1; $i -lt $parts.Count; $i++) {
            $p = $parts[$i]
            if ($p -isnot [CommandParameterAst]) { continue }
            if ($name -eq 'ForEach-Object' -and $p.ParameterName -eq 'Parallel') { throw 'ForEach-Object -Parallel requires PowerShell 7.' }
            $value = $null -ne $p.Argument -or ($i + 1 -lt $parts.Count -and $parts[$i + 1] -isnot [CommandParameterAst])
            @{ name = $p.ParameterName; hasArgument = $value; inline = $null -ne $p.Argument }
        }
        @{ name = $name; parameters = @($parameters); values = $parts.Count - 1 - @($parameters).Count
           piped = $call.Parent.PipelineElements[0] -ne $call }
    }
    return @{ tree = $tree; commands = @($calls) }
}
