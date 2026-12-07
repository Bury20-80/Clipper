$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$Fix = Join-Path $Root 'tests\fixtures'
$Out = Join-Path $Root 'tests\out'
$SrcDir = 'E:\POBRANE\rhine'
New-Item -ItemType Directory -Force -Path $Fix, $Out | Out-Null

$script:Results = @()
function Add-Result($name, $pass, $detail) {
    $script:Results += [pscustomobject]@{ Test = $name; Pass = $pass; Detail = $detail }
    if ($pass) { Write-Host ("[PASS] " + $name) -ForegroundColor Green }
    else       { Write-Host ("[FAIL] " + $name + "  -> " + $detail) -ForegroundColor Red }
}

function Run-FF {
    param([string[]]$ArgList)
    $p = Start-Process -FilePath 'ffmpeg' -ArgumentList $ArgList -NoNewWindow -Wait -PassThru `
        -RedirectStandardOutput 'tests\.ffout' -RedirectStandardError 'tests\.fferr'
    return $p.ExitCode
}


function Probe($file) {
    try {
        $j = & ffprobe -v error -print_format json -show_streams -show_format $file 2>$null
        return ($j | Out-String | ConvertFrom-Json)
    } catch {
        return $null
    }
}

# --- 1) Przygotuj fixture (WebM z VP9/Opus) z plikow rhine ---
$vertMp4 = Join-Path $SrcDir 'Make_mp4_9_16_leaves_moving_cf98fb2e_1080p.mp4'
$landMp4 = Join-Path $SrcDir '7.1-1-ezgif.com-gif-to-mp4-converter(1).mp4'

$vertWebm = Join-Path $Fix 'vertical_9x16.webm'
$landWebm = Join-Path $Fix 'landscape.webm'
$framePng = Join-Path $Fix 'frame.png'

Write-Host "Generowanie fixtures..." -ForegroundColor Cyan
if (-not (Test-Path $vertWebm) -or (Get-Item $vertWebm).Length -lt 10000) {
  Run-FF @('-y','-loglevel','error','-i',$vertMp4,'-c:v','libvpx-vp9','-b:v','2M','-c:a','libopus',$vertWebm) | Out-Null
}
if (-not (Test-Path $landWebm) -or (Get-Item $landWebm).Length -lt 10000) {
  Run-FF @('-y','-loglevel','error','-i',$landMp4,'-c:v','libvpx-vp9','-b:v','2M','-an',$landWebm) | Out-Null
}
if (-not (Test-Path $framePng) -or (Get-Item $framePng).Length -lt 1000) {
  Run-FF @('-y','-loglevel','error','-i',$landMp4,'-frames:v','1',$framePng) | Out-Null
}
Write-Host "Fixtures gotowe." -ForegroundColor Cyan


# --- 2) Sprawdz, ze kod zrodlowy zawiera naprawe (statyczne testy) ---
Write-Host "Statyczna weryfikacja kodu..." -ForegroundColor Cyan
$ffSrc = Get-Content (Join-Path $Root 'src\video\ffmpeg.ts') -Raw
Add-Result 'ffmpeg.ts: self-hosted core (/ffmpeg-core)' `
    ($ffSrc -match '/ffmpeg-core/ffmpeg-core\.js' -and $ffSrc -match '/ffmpeg-core/ffmpeg-core\.wasm') `
    'brak lokalnych sciezek core'

$expSrc = Get-Content (Join-Path $Root 'src\video\ffmpegExport.ts') -Raw
Add-Result 'ffmpegExport.ts: libx264' ($expSrc -match 'libx264') 'brak libx264'
Add-Result 'ffmpegExport.ts: yuv420p' ($expSrc -match 'yuv420p') 'brak yuv420p'
Add-Result 'ffmpegExport.ts: +faststart' ($expSrc -match '\+faststart') 'brak +faststart'
Add-Result 'ffmpegExport.ts: CRF z jakosci' ($expSrc -match 'crfOf') 'brak crfOf'

$expvSrc = Get-Content (Join-Path $Root 'src\video\exportVideo.ts') -Raw
Add-Result 'exportVideo.ts: MP4 transkod (nie bare webm)' `
    ($expvSrc -match "format: 'webm'" -and $expvSrc -match 'transcodeWebmToMp4') `
    'brak transkodowania moze dawac webm'

$recSrc = Get-Content (Join-Path $Root 'src\video\recorder.ts') -Raw
Add-Result 'recorder.ts: videoEl.play() przed start()' ($recSrc -match '\.play\(\)') 'wideo moze byc zamrozone'
Add-Result 'recorder.ts: getAudioGraph cache (WeakMap)' ($recSrc -match 'WeakMap') 'brak cache audio graph'
Add-Result 'recorder.ts: requestData przed stop()' ($recSrc -match 'requestData') 'brak requestData'

$vidSrc = Get-Content (Join-Path $Root 'src\editor\VideoEditor.tsx') -Raw
Add-Result 'VideoEditor: preset nadpisuje (nie sumuje)' `
    ($vidSrc -match 'setFilters\(\(\) => \(\{\s*\.\.\.DEFAULT_FILTERS') 'preset moze sie kumulowac'
Add-Result 'VideoEditor: preset czysci stos warstw' `
    ($vidSrc -match 'setFilterLayers\(\[\]\)') 'stos sie nie czysci'

## --- 3) Test MP4: dokladnie argumenty z transcodeWebmToMp4 ---
Write-Host "Test transkodowania WebM -> MP4 (argi jak w ffmpegExport.ts)..." -ForegroundColor Cyan

function Test-TranscodeToMp4($label, $inWebm, $crf, $expectAudio) {
    $outMp4 = Join-Path $Out ($label + '.mp4')
    $needRun = (-not (Test-Path $outMp4)) -or ((Get-Item $outMp4).Length -lt 1000)
    if ($needRun -and (Test-Path $outMp4)) { Remove-Item $outMp4 -Force }
    $code = 0
    if ($needRun) {
        # Args 1:1 z transcodeWebmToMp4 (kolejnosc zachowana)
        $code = Run-FF @(
            '-i',$inWebm,'-c:v','libx264','-preset','medium','-crf',$crf,
            '-pix_fmt','yuv420p','-movflags','+faststart',
            '-c:a','aac','-b:a','192k','-y',$outMp4
        )
    }
    Add-Result ($label + ': ffmpeg exit 0') ($code -eq 0) ('exit=' + $code)

    if ($code -ne 0 -or -not (Test-Path $outMp4)) {
        Add-Result ($label + ': plik MP4 istnieje') $false 'brak pliku'
        return
    }
    $size = (Get-Item $outMp4).Length
    Add-Result ($label + ': plik MP4 niepusty') ($size -gt 1000) ('size=' + $size)

    $info = Probe $outMp4
    if (-not $info) { Add-Result ($label + ': ffprobe czytelny') $false 'ffprobe fail'; return }
    Add-Result ($label + ': ffprobe czytelny') $true 'ok'

    $v = $info.streams | Where-Object { $_.codec_type -eq 'video' } | Select-Object -First 1
    Add-Result ($label + ': wideo H.264') ($v.codec_name -eq 'h264') ('codec=' + $v.codec_name)
    Add-Result ($label + ': pix_fmt yuv420p') ($v.pix_fmt -eq 'yuv420p') ('pix_fmt=' + $v.pix_fmt)

    $hasAudio = [bool]($info.streams | Where-Object { $_.codec_type -eq 'audio' })
    if ($expectAudio) {
        Add-Result ($label + ': audio AAC obecne') ($hasAudio) 'brak audio'
    }
}

# --- witch 3a) Transkod pionowego 9:16 (z audio) -> MP4 (CRF dla 'high' = 21) ---
Test-TranscodeToMp4 'vertical_mp4_high' $vertWebm '21' $true

# --- 3b) Transkod poziomego (bez audio) -> MP4 (CRF dla 'medium' = 26) ---
Test-TranscodeToMp4 'landscape_mp4_medium' $landWebm '26' $false

# --- witch 3c) Wymiary / fps / czas pionowego MP4 (sparsowane z ffprobe) ---
$iv = Probe (Join-Path $Out 'vertical_mp4_high.mp4')
if ($iv) {
    $vv = $iv.streams | Where-Object { $_.codec_type -eq 'video' } | Select-Object -First 1
    Add-Result 'vertical MP4: szerokosc = 1080' ($vv.width -eq 1080) ('w=' + $vv.width)
    Add-Result 'vertical MP4: wysokosc = 1920' ($vv.height -eq 1920) ('h=' + $vv.height)
    $dur = [double]$iv.format.duration
    Add-Result 'vertical MP4: czas ~3.92 s (+-0.2)' ([math]::Abs($dur - 3.92) -lt 0.2) ('dur=' + $dur)
} else {
    Add-Result 'vertical MP4: metadane' $false 'brak ffprobe'
}

# --- witch 3d) Obraz -> 5 s MP4 (argi jak w imageToVideo.ts) ---
Write-Host "Test obraz -> 5 s MP4 (argi jak w imageToVideo.ts)..." -ForegroundColor Cyan
$imgMp4 = Join-Path $Out 'image_5s.mp4'
$imgNeed = (-not (Test-Path $imgMp4)) -or ((Get-Item $imgMp4).Length -lt 1000)
if ($imgNeed -and (Test-Path $imgMp4)) { Remove-Item $imgMp4 -Force }
$imgCode = 0
if ($imgNeed) {
  $imgCode = Run-FF @(
      '-loop','1','-i',$framePng,
      '-t','5','-r','30',
      '-vf','scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2:black',
      '-c:v','libx264','-preset','medium','-crf','23','-pix_fmt','yuv420p',
      '-movflags','+faststart','-y',$imgMp4
  )
}
Add-Result 'obraz->MP4: ffmpeg exit 0' ($imgCode -eq 0) ('exit=' + $imgCode)
if ($imgCode -eq 0 -and (Test-Path $imgMp4)) {
    $ii = Probe $imgMp4
    if ($ii) {
        $ivv = $ii.streams | Where-Object { $_.codec_type -eq 'video' } | Select-Object -First 1
        Add-Result 'obraz->MP4: H.264' ($ivv.codec_name -eq 'h264') ('codec=' + $ivv.codec_name)
        $idur = [double]$ii.format.duration
        Add-Result 'obraz->MP4: 5 s (+- frame)' ([math]::Abs($idur - 5) -lt 0.2) ('dur=' + $idur)
        Add-Result 'obraz->MP4: 30 fps' ($ivv.avg_frame_rate -eq '30/1' -or $ivv.r_frame_rate -eq '30/1') ('fps=' + $ivv.avg_frame_rate + '/' + $ivv.r_frame_rate)
        Add-Result 'obraz->MP4: yuv420p' ($ivv.pix_fmt -eq 'yuv420p') ('pix_fmt=' + $ivv.pix_fmt)
    }
}

# --- 4) Raport ---
Write-Host "============================================"
Write-Host "RAPORT TESTOW MP4" -ForegroundColor Cyan
$script:Results | Format-Table -AutoSize | Out-String -Width 300 | Out-File -Encoding utf8 'tests/report.txt'
$script:Results | Out-File -Encoding utf8 'tests/report.ps1out.ansi' -Width 300
$pass = ($script:Results | Where-Object { $_.Pass }).Count
$total = $script:Results.Count
$color = if ($pass -eq $total) { 'Green' } else { 'Yellow' }
Write-Host ("PASS " + $pass + " / " + $total) -ForegroundColor $color
if ($pass -eq $total) { exit 0 } else { exit 1 }


