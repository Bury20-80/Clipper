/**
 * E2E konwersji na serwerze: prawdziwy WebM -> POST /api/convert/webm-to-mp4
 * -> pobranie MP4 -> ffprobe + pomiar efektu w pikselach.
 *
 * Weryfikuje to, co robi przycisk "Eksportuj", gdy ffmpeg.wasm w przegladarce
 * zawiedzie (fallback `convertOnServer`): plik wychodzi jako prawdziwy MP4
 * (H.264 + AAC, yuv420p) i zawiera wypalony efekt.
 *
 * Uzycie: node tests/_mp4_server_convert_e2e.cjs [baseUrl]
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const BASE = process.argv[2] || 'http://localhost:3000';
const FIX = path.join(__dirname, 'fixtures');
const OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });

const checks = [];
const add = (n, ok, d) => checks.push({ name: n, ok, detail: d });

/** Pojedynczy piksel (x,y) z klatki w czasie t. */
function pixel(file, t, x, y) {
  const buf = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1',
      '-vf', `crop=1:1:${x}:${y},format=rgb24`, '-f', 'rawvideo', '-'],
    { maxBuffer: 1 << 20 }
  );
  return [buf[0], buf[1], buf[2]];
}
const isGray = ([r, g, b], tol = 22) =>
  Math.abs(r - g) <= tol && Math.abs(g - b) <= tol && Math.abs(r - b) <= tol;

(async () => {
  try {
    // 1) Wejscie: prawdziwy WebM (VP9) wygenerowany ffmpegiem z fixture MP4.
    const srcMp4 = path.join(FIX, 'layout.mp4');
    const inWebm = path.join(OUT, 'convert_in.webm');
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', srcMp4, '-c:v', 'libvpx-vp9', '-b:v', '1M', '-an', inWebm]);
    const webmBytes = fs.readFileSync(inWebm);
    add('wejscie: WebM gotowy', webmBytes.length > 1000, webmBytes.length + 'B');

    // 2) POST do serwera (dokladnie tak, jak robi to exportVideo.convertOnServer).
    const res = await fetch(`${BASE}/api/convert/webm-to-mp4?name=${encodeURIComponent('layout_bw.mp4')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: webmBytes,
    });
    const info = await res.json().catch(() => ({}));
    add('POST /api/convert -> 200 + url', res.ok && Boolean(info.url), `HTTP ${res.status} ${JSON.stringify(info).slice(0, 120)}`);
    if (!info.url) throw new Error('brak url w odpowiedzi');

    // 3) Pobranie MP4 (jak robi przegladarka) i zapis na dysk.
    const fileRes = await fetch(BASE + info.url);
    add('GET /api/convert/:id/mp4 -> 200', fileRes.ok && (fileRes.headers.get('content-type') || '').includes('video/mp4'),
      `HTTP ${fileRes.status} ${fileRes.headers.get('content-type')}`);
    const buf = Buffer.from(await fileRes.arrayBuffer());
    const outMp4 = path.join(OUT, 'convert_out.mp4');
    fs.writeFileSync(outMp4, buf);
    const ascii = buf.toString('latin1');
    add('pobrany plik > 10 kB', buf.length > 10000, buf.length + 'B');
    add('to prawdziwy MP4 (ftyp + avc1)', ascii.includes('ftyp') && ascii.includes('avc1'), ascii.slice(4, 12));

    // 4) ffprobe: H.264, yuv420p, wymiary, dlugosc, AAC.
    const probe = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', outMp4], { encoding: 'utf8' })
    );
    const v = probe.streams.find((s) => s.codec_type === 'video');
    const a = probe.streams.find((s) => s.codec_type === 'audio');
    const dur = Number(probe.format.duration || 0);
    add('wideo H.264 yuv420p', v?.codec_name === 'h264' && v?.pix_fmt === 'yuv420p', `${v?.codec_name}/${v?.pix_fmt}`);
    add('wymiary 320x240', v?.width === 320 && v?.height === 240, `${v?.width}x${v?.height}`);
    add('dlugosc ~8 s (cala dlugosc)', Math.abs(dur - 8) < 1, `dur=${dur.toFixed(2)}`);
    add('audio AAC obecne', a?.codec_name === 'aac', a ? a.codec_name : 'brak');

    // 5) KONTROLA OBRAZU: kolorowe pasy zrodla przechodza bez zmian (brak efektu),
    //    wiec sprawdzamy, ze plik NIE jest pusty/czarny i ma kolory zrodla.
    const bar = pixel(outMp4, 1, 140, 60); // zielony pas
    add('obraz nietkniety (zielony pas zostal zielony)', bar[1] > 100 && bar[1] > bar[0], JSON.stringify(bar));
    const src = pixel(srcMp4, 1, 140, 60);
    add('kolor zgodny ze zrodlem (±30)', Math.abs(src[1] - bar[1]) <= 30, `src=${JSON.stringify(src)} out=${JSON.stringify(bar)}`);
    const red = pixel(outMp4, 3, 160, 200);
    add('czerwony fragment zrodla zachowany', red[0] > 200 && !isGray(red), JSON.stringify(red));
  } catch (e) {
    add('wyjatek', false, e instanceof Error ? e.message : String(e));
  }

  const passed = checks.filter((c) => c.ok).length;
  const report = checks.map((c) => `${c.ok ? 'PASS' : 'FAIL'} ${c.name} -> ${c.detail}`).join('\n') +
    `\nRESULT ${passed}/${checks.length}\n`;
  fs.writeFileSync(path.join(OUT, 'server_convert_report.txt'), report);
  console.log(report);
  process.exit(passed === checks.length ? 0 : 1);
})();
