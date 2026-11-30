param([string]$Serial, [switch]$Launch)
$ErrorActionPreference='Stop'
$adb=Join-Path (Split-Path $PSScriptRoot -Parent) '.tools\android-sdk\platform-tools\adb.exe'
if(-not(Test-Path -LiteralPath $adb)) { $adb=(Get-Command adb -ErrorAction Stop).Source }
$deviceArgs=@()
if($Serial) { $deviceArgs=@('-s',$Serial) }
& $adb @deviceArgs devices
& $adb @deviceArgs install -r (Join-Path $PSScriptRoot 'dist\guc-coverage.apk')
if($LASTEXITCODE -ne 0) { throw 'Install failed. Unlock the tablet and accept its USB debugging authorization, or copy the APK over USB and open it on the tablet.' }
if($Launch) { & $adb @deviceArgs shell am start -n 'edu.guc.coverage/.MainActivity' }
