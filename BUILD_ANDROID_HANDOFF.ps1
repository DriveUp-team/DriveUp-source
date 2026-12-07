param(
    [string]$NativeEnvFile = (Join-Path $PSScriptRoot '.env'),
    [string]$HandoffFolder = (Join-Path $PSScriptRoot 'data/private/frontend-handoff-20261029'),
    [string]$JdkHome = (Join-Path $env:LOCALAPPDATA 'DriveUpTools/jdk17/jdk-17.0.20.1+1')
)
$ErrorActionPreference = 'Stop'
$taskSavedEnv = @{}
foreach ($taskName in @('JAVA_HOME','KAKAO_NATIVE_APP_KEY','DRIVEUP_ANDROID_HANDOFF','VITE_DRIVEUP_REPLAY','VITE_KAKAO_JAVASCRIPT_KEY','VITE_DRIVEUP_SOCIAL_AUTH')) {
    $taskSavedEnv[$taskName] = [Environment]::GetEnvironmentVariable($taskName,'Process')
}
Push-Location $PSScriptRoot
try {
    if (!(Test-Path -LiteralPath (Join-Path $JdkHome 'bin/java.exe')) -or (Get-Content -LiteralPath (Join-Path $JdkHome 'release') -Raw) -notmatch 'JAVA_VERSION="17\.') { throw 'Pass a JDK 17 directory with -JdkHome.' }
    $env:JAVA_HOME = $JdkHome
    $taskProperties = Get-Content -LiteralPath 'android/local.properties' -Raw
    if ($taskProperties -notmatch '(?m)^driveup\.savedRoutePreview=true\s*$') { throw 'Set driveup.savedRoutePreview=true in ignored android/local.properties.' }
    $taskNativeLine = Get-Content -LiteralPath $NativeEnvFile | Where-Object { $_ -match '^\s*KAKAO_NATIVE_APP_KEY\s*=' } | Select-Object -First 1
    if (!$taskNativeLine) { throw 'Native App Key setting is missing.' }
    $env:KAKAO_NATIVE_APP_KEY = $taskNativeLine.Substring($taskNativeLine.IndexOf('=') + 1).Trim().Trim('"',"'")
    if ($env:KAKAO_NATIVE_APP_KEY -notmatch '^[a-fA-F0-9]{32}$') { throw 'Native App Key format is invalid.' }
    $taskRequest = Get-Content -LiteralPath (Join-Path $HandoffFolder 'samples/request-replay.json') -Raw
    $taskResponse = Get-Content -LiteralPath (Join-Path $HandoffFolder 'samples/response-replay.json') -Raw
    $taskCheck = $taskResponse | ConvertFrom-Json
    if ($taskCheck.mode -ne 'REPLAY' -or $null -ne $taskCheck.search_id -or $taskCheck.routes.Count -lt 1) { throw 'A standalone REPLAY export is required.' }
    $taskPrivateAssets = Join-Path $PSScriptRoot 'data/private/android-route-preview'
    New-Item -ItemType Directory -Path $taskPrivateAssets -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $taskPrivateAssets 'route-handoff.json'), ('{"request":' + $taskRequest + ',"response":' + $taskResponse + '}'), [Text.UTF8Encoding]::new($false))
    $env:DRIVEUP_ANDROID_HANDOFF = 'true'
    $env:VITE_DRIVEUP_REPLAY = 'false'
    $env:VITE_KAKAO_JAVASCRIPT_KEY = ''
    $env:VITE_DRIVEUP_SOCIAL_AUTH = 'false'
    & pnpm --dir frontend run typecheck
    if ($LASTEXITCODE -ne 0) { throw 'Frontend typecheck failed.' }
    # Empty only the dedicated generated Android UI bundle, never frontend source.
    $taskUiOutput = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'android/app/src/main/assets/ui-preview'))
    if (Test-Path -LiteralPath $taskUiOutput) {
        if ((Resolve-Path -LiteralPath $taskUiOutput).Path -ne $taskUiOutput -or (Get-Item -LiteralPath $taskUiOutput).LinkType) { throw 'Unexpected Android UI asset destination.' }
    }
    & pnpm --dir frontend exec vite build --base=./ --outDir $taskUiOutput --emptyOutDir
    if ($LASTEXITCODE -ne 0) { throw 'Android UI build failed.' }
    & (Join-Path $env:JAVA_HOME 'bin/java.exe') "-Dorg.gradle.java.home=$env:JAVA_HOME" -classpath android/gradle/wrapper/gradle-wrapper.jar org.gradle.wrapper.GradleWrapperMain -p android :app:assembleDebug :app:testDebugUnitTest --no-daemon --console=plain
    if ($LASTEXITCODE -ne 0) { throw 'Android build/tests failed.' }
} finally {
    foreach ($taskName in $taskSavedEnv.Keys) { [Environment]::SetEnvironmentVariable($taskName,$taskSavedEnv[$taskName],'Process') }
    Pop-Location
}
