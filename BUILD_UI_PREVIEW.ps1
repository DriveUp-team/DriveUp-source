param([string]$UiSource = (Join-Path $PSScriptRoot 'frontend'))
$ErrorActionPreference = 'Stop'
$UiSource = (Resolve-Path -LiteralPath $UiSource).Path
Push-Location $UiSource
try { & pnpm exec vite build --base=./; if ($LASTEXITCODE -ne 0) { throw 'UI build failed' } } finally { Pop-Location }
$destination = Join-Path $PSScriptRoot 'android/app/src/main/assets/ui-preview'
# Clean only this script's generated asset directory, after a successful UI build.
$expected = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'android/app/src/main/assets/ui-preview'))
if ([IO.Path]::GetFullPath($destination) -ne $expected) { throw 'Unexpected asset destination' }
if (Test-Path -LiteralPath $destination) { Remove-Item -LiteralPath $expected -Recurse -Force }
New-Item -ItemType Directory -Force $destination | Out-Null
Copy-Item -Path (Join-Path $UiSource 'dist/*') -Destination $destination -Recurse -Force
& (Join-Path $PSScriptRoot 'BUILD_TEAM_APK.ps1')
if ($LASTEXITCODE -ne 0) { throw 'APK build failed' }
