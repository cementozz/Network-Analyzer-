param([Parameter(ValueFromRemainingArguments=$true)][string[]]$RecorderArgs)
$ErrorActionPreference = 'Stop'
$pythonCandidates = @("$PSScriptRoot\.venv\Scripts\python.exe", "$env:LOCALAPPDATA\Programs\Python\Python313\python.exe")
$pythonExe = $pythonCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $pythonExe) { $pythonExe = (Get-Command python -ErrorAction Stop).Source }
& $pythonExe (Join-Path $PSScriptRoot 'run.py') @RecorderArgs
exit $LASTEXITCODE
