# PreToolUse guard: denies destructive shell commands, asks before risky git actions and guard edits.
try { $data = [Console]::In.ReadToEnd() | ConvertFrom-Json } catch { exit 0 }

function Write-Decision($decision, $reason) {
    @{ hookSpecificOutput = @{ hookEventName = 'PreToolUse'; permissionDecision = $decision; permissionDecisionReason = $reason } } |
        ConvertTo-Json -Compress -Depth 4
    exit 0
}

if ($data.tool_name -in 'Bash', 'PowerShell') {
    $cmd = [string]$data.tool_input.command
    $deny = @(
        '\brm\s+-[a-zA-Z]*(rf|fr)',
        'Remove-Item(?=[^;|]*-Recurse)(?=[^;|]*-Force)',
        '\bDROP\s+(TABLE|DATABASE)\b',
        '\bTRUNCATE\s+TABLE\b',
        'ALTER\s+TABLE.*DROP\s+COLUMN',
        '\bgit\s+clean\s+-[a-zA-Z]*f',
        '\bgit\s+(commit|push|merge)\b[^;|&]*--no-verify',
        '\b(cat|type|head|tail|less|more|sed|awk|grep|Get-Content|gc)\b[^;|&]*(?<![\w.-])\.env(?![\w.])'
    )
    foreach ($p in $deny) {
        if ($cmd -match $p) { Write-Decision 'deny' "DarkFactory guard: destructive command or secret read (pattern $p)." }
    }
    $ask = @(
        '\bgit\s+push\b[^;|&]*(--force|\s-f\b)',
        '\bgit\s+reset\s+--hard\b',
        '\bgit\s+push\b[^;|&]*[\s:]main\b',
        '\bpr\s+merge\b(?![^;|&]*--match-head-commit)'
    )
    foreach ($p in $ask) {
        if ($cmd -match $p) { Write-Decision 'ask' 'DarkFactory guard: force-push, hard reset, push to main or unpinned PR merge needs your confirmation.' }
    }
}
elseif ($data.tool_name -in 'Edit', 'Write') {
    $path = [string]$data.tool_input.file_path
    if ($path -match '\.claude[\\/](hooks|settings)|\.github[\\/](hooks|copilot-instructions\.md)') {
        Write-Decision 'ask' 'DarkFactory guard: changing guard rails or global instructions needs your confirmation.'
    }
}
exit 0
