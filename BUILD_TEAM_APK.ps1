$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
& ./BUILD_LOCAL.ps1
if ($LASTEXITCODE -ne 0) { throw 'Android build failed.' }
$buildDirSetting = Get-Content android/local.properties | Where-Object { $_ -match '^driveup\.buildDir=' } | Select-Object -Last 1
$apk = if ($buildDirSetting) { Join-Path ($buildDirSetting -replace '^driveup\.buildDir=', '') 'outputs/apk/debug/app-debug.apk' } else { 'android/app/build/outputs/apk/debug/app-debug.apk' }
$version = [regex]::Match((Get-Content android/app/build.gradle.kts -Raw),'versionName\s*=\s*"([^"]+)"').Groups[1].Value
if (!$version) { throw 'APK version is missing.' }
New-Item -ItemType Directory -Force share | Out-Null
$destination = Join-Path 'share' "DriveUp-$version.apk"
Copy-Item -LiteralPath $apk -Destination $destination -Force
$release = @{filename="DriveUp-$version.apk"; sha256=(Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant()}
$release | ConvertTo-Json | Set-Content share/latest.json.tmp -Encoding utf8NoBOM
Move-Item -LiteralPath share/latest.json.tmp -Destination share/latest.json -Force
Write-Output "Team APK: $destination"
