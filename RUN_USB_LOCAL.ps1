param([string]$DeviceSerial)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$adb = Join-Path $env:LOCALAPPDATA 'Android/Sdk/platform-tools/adb.exe'
$devices = @(& $adb devices | Where-Object { $_ -match '^\S+\s+device$' })
if ($DeviceSerial) {
    if (!($devices | Where-Object { ($_ -split '\s+')[0] -eq $DeviceSerial })) { throw 'The selected phone is not connected or authorized.' }
} elseif ($devices.Count -eq 1) {
    $DeviceSerial = ($devices[0] -split '\s+')[0]
} else { throw 'Connect one authorized Android phone, or specify -DeviceSerial from adb devices.' }
$properties = Join-Path $PSScriptRoot 'android/local.properties'
$lines = @(Get-Content $properties | Where-Object { $_ -notmatch '^driveup\.apiUrl=' })
($lines + 'driveup.apiUrl=http://127.0.0.1:8000') | Set-Content $properties -Encoding utf8
& ./BUILD_LOCAL.ps1
if ($LASTEXITCODE -ne 0) { throw 'Android build failed.' }
& $adb -s $DeviceSerial reverse tcp:8000 tcp:8000
if ($LASTEXITCODE -ne 0) { throw 'USB server forwarding failed.' }
$buildDirSetting = Get-Content $properties | Where-Object { $_ -match '^driveup\.buildDir=' } | Select-Object -Last 1
$apk = if ($buildDirSetting) {
    Join-Path ($buildDirSetting -replace '^driveup\.buildDir=', '') 'outputs/apk/debug/app-debug.apk'
} else { 'android/app/build/outputs/apk/debug/app-debug.apk' }
& $adb -s $DeviceSerial install -r $apk
if ($LASTEXITCODE -ne 0) { throw 'APK installation failed.' }
& $adb -s $DeviceSerial shell am start -n com.driveup.app/.MainActivity
if ($LASTEXITCODE -ne 0) { throw 'App launch failed.' }
