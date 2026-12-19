# PostToolUse: run ESLint --fix on an edited TypeScript file, from its workspace folder. Never blocks.
try { $data = [Console]::In.ReadToEnd() | ConvertFrom-Json } catch { exit 0 }

$file = [string]$data.tool_input.file_path
if ($file -notmatch '\.tsx?$' -or $file -match 'node_modules|[\\/](dist|\.next|generated)[\\/]') { exit 0 }
if ($file -notmatch '^(?<root>.*)[\\/](?<workspace>(apps|packages)[\\/][^\\/]+)[\\/]src[\\/]') { exit 0 }

$eslint = Join-Path $Matches.root 'node_modules\eslint\bin\eslint.js'
if (-not (Test-Path $eslint)) { exit 0 }

Push-Location (Join-Path $Matches.root $Matches.workspace)
& node $eslint --fix $file | Out-Null
Pop-Location
exit 0
