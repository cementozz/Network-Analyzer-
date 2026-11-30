param([string]$SdkRoot = (Join-Path (Split-Path $PSScriptRoot -Parent) '.tools\android-sdk'), [string]$JavaHome = $env:JAVA_HOME, [string]$BuildRoot = (Join-Path $PSScriptRoot 'build'))
$ErrorActionPreference = 'Stop'
if (-not $JavaHome) {
    $candidate = 'C:\Program Files\JetBrains\PyCharm 2025.2.4\jbr'
    if (Test-Path -LiteralPath (Join-Path $candidate 'bin\javac.exe')) { $JavaHome = $candidate }
}
if (-not $JavaHome) { throw 'Set JAVA_HOME to a JDK 17 or newer.' }
$javac = Join-Path $JavaHome 'bin\javac.exe'
$java = Join-Path $JavaHome 'bin\java.exe'
$keytool = Join-Path $JavaHome 'bin\keytool.exe'
$tools = Join-Path $SdkRoot 'build-tools\35.0.0'
$framework = Join-Path $SdkRoot 'platforms\android-35\android.jar'
if (-not (Test-Path -LiteralPath $framework)) { throw 'Run setup_sdk.py first, or pass -SdkRoot with Android SDK 35 and build tools 35.0.0.' }
$build = $BuildRoot
$dist = Join-Path $PSScriptRoot 'dist'
$keys = Join-Path $PSScriptRoot '.keys'
foreach ($dir in @($build, $dist, $keys, "$build\classes", "$build\dex")) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
function Run-Checked([string]$Command, [string[]]$CommandArgs) {
    & $Command @CommandArgs
    if ($LASTEXITCODE -ne 0) { throw "Build command failed: $Command (exit $LASTEXITCODE)" }
}
$manifest = Join-Path $PSScriptRoot 'app\src\main\AndroidManifest.xml'
$sources = @(Get-ChildItem -LiteralPath "$PSScriptRoot\app\src\main\java" -Filter '*.java' -Recurse | ForEach-Object {$_.FullName})
Run-Checked $javac (@('-encoding','UTF-8','-source','8','-target','8','-classpath',$framework,'-d',"$build\classes") + $sources)
$classFiles = @(Get-ChildItem -LiteralPath "$build\classes" -Filter '*.class' -Recurse | ForEach-Object {$_.FullName})
$d8Args = @('-cp',"$tools\lib\d8.jar",'com.android.tools.r8.D8','--min-api','26','--lib',$framework,'--output',"$build\dex") + $classFiles
Run-Checked $java $d8Args
Run-Checked "$tools\aapt2.exe" @('link','-I',$framework,'--manifest',$manifest,'-A',"$PSScriptRoot\app\src\main\assets",'-o',"$build\unsigned.apk",'--version-code','7','--version-name','1.6.0')
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression
$zip = [IO.Compression.ZipFile]::Open("$build\unsigned.apk", [IO.Compression.ZipArchiveMode]::Update)
try { [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,"$build\dex\classes.dex",'classes.dex') | Out-Null } finally { $zip.Dispose() }
Run-Checked "$tools\zipalign.exe" @('-f','4',"$build\unsigned.apk","$build\aligned.apk")
$keystore = Join-Path $keys 'local-test.jks'
if (-not (Test-Path -LiteralPath $keystore)) {
    Run-Checked $keytool @('-genkeypair','-keystore',$keystore,'-storepass','android','-keypass','android','-alias','guc-local','-dname','CN=GUC local test, O=Student project, C=EG','-keyalg','RSA','-keysize','2048','-validity','3650')
}
$signed = Join-Path $build 'signed.apk'
Run-Checked $java @('-jar',"$tools\lib\apksigner.jar",'sign','--ks',$keystore,'--ks-pass','pass:android','--key-pass','pass:android','--out',$signed,"$build\aligned.apk")
Run-Checked $java @('-jar',"$tools\lib\apksigner.jar",'verify','--verbose',$signed)
Run-Checked "$tools\aapt2.exe" @('dump','permissions',$signed)
$apk = Join-Path $dist 'guc-coverage.apk'
Copy-Item -LiteralPath $signed -Destination $apk -Force
if (Test-Path -LiteralPath "$signed.idsig") { Copy-Item -LiteralPath "$signed.idsig" -Destination "$apk.idsig" -Force }
Get-FileHash -LiteralPath $apk -Algorithm SHA256
Write-Output "Built APK: $apk"
