$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$ngrok = (Get-Command ngrok -ErrorAction Stop).Source
$config = Join-Path $PSScriptRoot 'private/ngrok.yml'
if (!(Test-Path $config)) { throw 'Configure private/ngrok.yml first.' }
$running = $false
if (Test-Path private/team-ngrok.pid) {
    $taskPid = [int](Get-Content private/team-ngrok.pid)
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$taskPid" -ErrorAction SilentlyContinue
    $running = $p -and $p.Name -eq 'ngrok.exe' -and $p.CommandLine.Contains($config)
}
if (!$running) {
    $savedToken = $env:NGROK_AUTHTOKEN
    if (!$savedToken) {
        $line = Get-Content -LiteralPath (Join-Path $PSScriptRoot '.env') | Where-Object { $_ -match '^NGROK_AUTHTOKEN=' } | Select-Object -Last 1
        $env:NGROK_AUTHTOKEN = ($line -replace '^NGROK_AUTHTOKEN=', '').Trim().Trim('"').Trim("'")
    }
    if (!$env:NGROK_AUTHTOKEN) { throw 'NGROK_AUTHTOKEN is missing from environment or .env.' }
    try {
    $p = Start-Process $ngrok -ArgumentList "http http://127.0.0.1:8001 --host-header=localhost --inspect=false --name=driveup --config=`"$config`"" -WindowStyle Hidden -WorkingDirectory $PSScriptRoot -RedirectStandardOutput private/ngrok.stdout.log -RedirectStandardError private/ngrok.stderr.log -PassThru
    } finally { $env:NGROK_AUTHTOKEN = $savedToken }
    $p.Id | Set-Content private/team-ngrok.pid
}
for ($attempt=0; $attempt -lt 20; $attempt++) {
    try {
        $info = Invoke-RestMethod http://127.0.0.1:4040/api/tunnels -TimeoutSec 2
        $url = ($info.tunnels | Where-Object { $_.name -eq 'driveup' -and $_.public_url -like 'https://*' } | Select-Object -First 1).public_url
        if ($url) { Write-Output $url; return }
    } catch { }
    Start-Sleep -Seconds 1
}
throw 'Fixed tunnel unavailable. Check private ngrok logs; no fallback address will be published.'
