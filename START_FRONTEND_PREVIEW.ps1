param([int]$Port = 5173, [switch]$NativeQa, [switch]$SavedRoutes)
$ErrorActionPreference = 'Stop'
$frontend = Join-Path $PSScriptRoot 'frontend'
$vite = Join-Path $frontend 'node_modules/vite/bin/vite.js'
if (!(Test-Path -LiteralPath $vite)) { throw 'frontend 폴더에서 pnpm install --frozen-lockfile을 먼저 실행하세요.' }
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
    throw "포트 $Port 가 사용 중입니다. 기존 미리보기를 확인하거나 -Port로 다른 포트를 지정하세요."
}
$logs = Join-Path $PSScriptRoot 'reports/frontend-preview'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$settings = @{
    VITE_DRIVEUP_API_MODE = 'mock'
    VITE_DRIVEUP_REPLAY = 'false'
    VITE_DRIVEUP_SOCIAL_AUTH = 'false'
    DRIVEUP_NATIVE_QA = $NativeQa.IsPresent.ToString().ToLowerInvariant()
    VITE_DRIVEUP_SAVED_PREVIEW = $SavedRoutes.IsPresent.ToString().ToLowerInvariant()
}
if ($SavedRoutes) {
    $savedFolder = Join-Path $PSScriptRoot 'data/private/frontend-handoff-20261029'
    foreach ($name in @('request-replay.json', 'response-replay.json')) {
        if (!(Test-Path -LiteralPath (Join-Path $savedFolder "samples/$name"))) {
            throw '저장 경로 파일이 없어 실제 경로 미리보기를 시작할 수 없습니다.'
        }
    }
    $settings.DRIVEUP_HANDOFF_DIR = $savedFolder
}
$previous = @{}
try {
    foreach ($key in $settings.Keys) {
        $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, $settings[$key], 'Process')
    }
    $server = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList @("`"$vite`"", '--host', '127.0.0.1', '--port', $Port, '--strictPort') -WorkingDirectory $frontend -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logs "vite-$Port.out.log") -RedirectStandardError (Join-Path $logs "vite-$Port.err.log")
} finally {
    foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process') }
}
$url = "http://127.0.0.1:$Port/"
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    if ($server.HasExited) { throw "미리보기 서버가 종료됐습니다. $logs 로그를 확인하세요." }
    try {
        $response = Invoke-WebRequest -Uri $url -TimeoutSec 1
        if ($response.StatusCode -eq 200) {
            $previewName = if ($SavedRoutes) { '저장 경로 재생 미리보기' } else { '예시 데이터 미리보기' }
            Write-Output "DriveUp ${previewName}: $url (PID $($server.Id))"
            return
        }
    } catch { Start-Sleep -Milliseconds 300 }
}
throw "서버 시작을 확인하지 못했습니다. $logs 로그를 확인하세요."
