param(
    [Parameter(Mandatory = $true)][string]$BackendRoot,
    [string]$JdkRoot,
    [string]$Python,
    [string]$MapEnvFile = (Join-Path $PSScriptRoot '.env'),
    [switch]$SkipChecks
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$BackendRoot = (Resolve-Path -LiteralPath $BackendRoot).Path
$configFile = Join-Path $BackendRoot '.env'
if (!(Test-Path -LiteralPath $configFile)) { throw 'The member backend .env is required.' }
$toolRoots = @(
    (Join-Path $env:LOCALAPPDATA 'DriveUpTools'),
    (Join-Path $env:USERPROFILE 'AppData/Local/Packages/OpenAI.Codex_2p2nqsd0c76g0/LocalCache/Local/DriveUpTools')
)
if (!$JdkRoot) {
    $JdkRoot = $toolRoots | ForEach-Object { Join-Path $_ 'jdk17/jdk-17.0.20.1+1' } |
        Where-Object { Test-Path -LiteralPath (Join-Path $_ 'bin/java.exe') } | Select-Object -First 1
}
if (!$Python) {
    $Python = $toolRoots | ForEach-Object { Join-Path $_ 'python/cpython-3.12.15-windows-x86_64-none/python.exe' } |
        Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (!$JdkRoot -or !$Python) { throw 'Specify -JdkRoot (JDK 17) and -Python.' }
if (!(Test-Path -LiteralPath 'android/local.properties')) { throw 'Create ignored android/local.properties with sdk.dir first.' }

# Only public client configuration is passed to the build. Never pass the REST
# API key, database settings, service-role keys, or user credentials into APKs.
$allowed = @('SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'KAKAO_NATIVE_APP_KEY')
$config = @{}
foreach ($line in Get-Content -LiteralPath $configFile) {
    if ($line -match '^\s*([A-Z0-9_]+)\s*=(.*)$' -and $Matches[1] -in $allowed) {
        $config[$Matches[1]] = $Matches[2].Trim().Trim('"').Trim("'")
    }
}
if (!$config.SUPABASE_URL -or !$config.SUPABASE_PUBLISHABLE_KEY) { throw 'Public member authentication settings are missing.' }
# Maps can belong to the existing registered Android app while account OAuth
# uses the handoff backend. Read only the native client key from local map config.
if (Test-Path -LiteralPath $MapEnvFile -PathType Leaf) {
    foreach ($line in Get-Content -LiteralPath $MapEnvFile) {
        if ($line -match '^\s*KAKAO_NATIVE_APP_KEY\s*=(.*)$') {
            $config.KAKAO_NATIVE_APP_KEY = $Matches[1].Trim().Trim('"').Trim("'")
        }
    }
}
$settings = @{
    JAVA_HOME = $JdkRoot
    KAKAO_NATIVE_APP_KEY = $config.KAKAO_NATIVE_APP_KEY
    'ORG_GRADLE_PROJECT_driveup.androidOAuthLocalRelay' = 'true'
    'ORG_GRADLE_PROJECT_driveup.androidOAuthSupabaseOrigin' = $config.SUPABASE_URL.TrimEnd('/')
    'ORG_GRADLE_PROJECT_driveup.androidOAuthPublishableKey' = $config.SUPABASE_PUBLISHABLE_KEY
    'ORG_GRADLE_PROJECT_driveup.androidOAuthAccountBase' = 'http://127.0.0.1:8031'
}
$previous = @{}
try {
    foreach ($name in $settings.Keys) {
        $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        [Environment]::SetEnvironmentVariable($name, $settings[$name], 'Process')
    }
    & $Python scripts/build_member_android_ui.py
    if ($LASTEXITCODE -ne 0) { throw 'Android UI build failed.' }
    [string[]]$tasks = if ($SkipChecks) { @('exportMemberDebugApk') } else { @('testDebugUnitTest', 'lintDebug', 'exportMemberDebugApk') }
    $gradleOptions = @('--max-workers=1', '-Pkotlin.compiler.execution.strategy=in-process', '-Dorg.gradle.jvmargs=-Xmx1536m -Dfile.encoding=UTF-8')
    & (Join-Path $JdkRoot 'bin/java.exe') "-Dorg.gradle.java.home=$JdkRoot" -classpath android/gradle/wrapper/gradle-wrapper.jar org.gradle.wrapper.GradleWrapperMain -p android @tasks @gradleOptions --no-daemon --console=plain
    if ($LASTEXITCODE -ne 0) { throw 'Member Android build or checks failed.' }
    $destination = Join-Path $PSScriptRoot 'share/DriveUp-member-local-20261109.apk'
    [pscustomobject]@{APK=$destination;SHA256=(Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash} | Format-List
} finally {
    foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process') }
}
