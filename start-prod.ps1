# Kill any process already listening on port 3000 (dev or old prod instance)
$conns = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
foreach ($c in $conns) {
    try { Stop-Process -Id $c.OwningProcess -Force -ErrorAction Stop } catch { }
}

Set-Location 'd:\semantic-clipper'

# 1) Production build (Vite) -> dist/
Write-Host "Building (vite build)..."
bun run build
if ($LASTEXITCODE -ne 0) {
    Write-Host "Build FAILED (exit $LASTEXITCODE) - serwer nie zostanie uruchomiony." -ForegroundColor Red
    exit 1
}

# 2) Start the Express server in production mode in the background.
#    In production it serves dist/ (Express.static) and /api/audio-proxy.
Write-Host "Starting production server on :3000 ..."
$env:NODE_ENV = 'production'
$proc = Start-Process -FilePath 'bun' -ArgumentList 'server.ts' `
    -WorkingDirectory 'd:\semantic-clipper' `
    -RedirectStandardOutput 'd:\semantic-clipper\prod_out.log' `
    -RedirectStandardError  'd:\semantic-clipper\prod_err.log' `
    -WindowStyle Hidden -PassThru

Write-Host ("Production server PID: " + $proc.Id)
$proc.Id | Out-File -Encoding utf8 'd:\semantic-clipper\prod_pid.txt'
Start-Sleep -Seconds 3
Write-Host "Done."
