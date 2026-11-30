param([string]$PythonExe)
$ErrorActionPreference='Stop'
if(-not $PythonExe) {
    $localPython="$env:LOCALAPPDATA\Programs\Python\Python313\python.exe"
    if(Test-Path -LiteralPath $localPython) { $PythonExe=$localPython }
    else { $PythonExe=(Get-Command python -ErrorAction Stop).Source }
}
& $PythonExe -m venv (Join-Path $PSScriptRoot '.venv')
if($LASTEXITCODE -ne 0) { throw 'Could not create the project virtual environment.' }
& (Join-Path $PSScriptRoot '.venv\Scripts\python.exe') -m pip install -r (Join-Path $PSScriptRoot 'requirements.txt')
if($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
Write-Output 'Ready. Double-click start-recording.cmd.'
