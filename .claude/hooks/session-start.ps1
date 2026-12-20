# SessionStart: short SDLC context. Stdout is added to the session.
$branch = git branch --show-current 2>$null
Write-Output "DarkFactory SDLC: see .claude/SDLC.md. Current branch: $branch. Use /orchestrate for story work."
Write-Output "Gate: npm run build, typecheck, lint, test:coverage. Implement only the active story; never touch main."
exit 0
