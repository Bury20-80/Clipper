/**
 * Generuje fixture MP4 do testu E2E "MP4 -> efekt -> MP4 z efektem".
 *
 * Wyjscie: tests/fixtures/layout.mp4 (H.264, 8 s, 320x240, 24 fps).
 *
 * Obraz (celowo "pomiarowy"):
 *  - gorna polowa kadru: 8 PIONOWYCH PASOW o roznych kolorach,
 *  - dolna polowa: JEDNOLITY ZOLTY pas,
 *  - t in [3 s, 4 s): dolna polowa staje sie JEDNOLITA CZERWIEN.
 *
 * Dzieki temu test E2E moze: zmierzyc kolor kazdego pasa (efekt na obrazie),
 * zmierzyc czas w klatkach (poprawny trim + dlugosc MP4) i sprawdzic przypadek
 * "czerwony" — czy render efektu NAPRAWDE nadpisuje piksele obrazu.
 *
 * Uzycie: node tests/_mp4_effect_layout.cjs   (wymaga ffmpeg/ffprobe na PATH)
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const FIX = path.join(ROOT, 'tests', 'fixtures');
const OUT = path.join(FIX, 'layout.mp4');
fs.mkdirSync(FIX, { recursive: true });

/** Kolory pasow — musza sie zgadzac z tests/_mp4_effect_e2e.cjs. */
const BAR_COLORS = [
  '0x202020', // 1: ciemny szary
  '0xBFBFBF', // 2: jasny szary
  '0x802020', // 3: ciemna czerwien
  '0x20A060', // 4: zielen
  '0x2040C0', // 5: niebieski
  '0xE0C020', // 6: zolty
  '0x9020B0', // 7: fiolet
  '0x20C0C0', // 8: turkus
];

const W = 320;
const H = 240;
const FPS = 24;
const DUR = 8;
const TOP_H = Math.round(H * 0.6); // pasy: gorne 60%
const BOT_H = H - TOP_H; // dolna polowa: 40%

const barW = (i) => Math.round((i * W) / BAR_COLORS.length);
const barWidth = (i) => barW(i + 1) - barW(i);

const args = [
  '-y', '-v', 'error',
  // 0) czarne tlo
  '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:d=${DUR}:r=${FPS}`,
  // 1) zolty pas dolnej polowy
  '-f', 'lavfi', '-i', `color=c=0xE0D000:s=${W}x${BOT_H}:d=${DUR}:r=${FPS}`,
  // 2) czerwony pas dolnej polowy (1 s, wlaczany tylko dla t in [3,4))
  '-f', 'lavfi', '-i', `color=c=0xFF0000:s=${W}x${BOT_H}:d=1:r=${FPS}`,
  // 3) pionowy pas kazdego koloru
  ...BAR_COLORS.flatMap((c, i) => [
    '-f', 'lavfi', '-i', `color=c=${c}:s=${barWidth(i)}x${TOP_H}:d=${DUR}:r=${FPS}`,
  ]),
  '-filter_complex',
  [
    `[${BAR_COLORS.map((_, i) => i + 3).map((n) => `${n}:v`).join('][')}]hstack=inputs=${BAR_COLORS.length},format=yuv420p[bars]`,
    `[0:v][bars]overlay=0:0:shortest=1:format=yuv420[top]`,
    `[top][1:v]overlay=0:${TOP_H}:eval=init:format=yuv420[yellow]`,
    `[yellow][2:v]overlay=0:${TOP_H}:eval=init:format=yuv420:enable='between(t,3,4)'[out]`,
  ].join(';'),
  '-map', '[out]',
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p',
  '-movflags', '+faststart', '-an', OUT,
];

try {
  execFileSync('ffmpeg', args, { stdio: 'inherit' });
  const probe = JSON.parse(
    execFileSync(
      'ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', OUT],
      { encoding: 'utf8' }
    )
  );
  const v = probe.streams.find((s) => s.codec_type === 'video');
  const size = fs.statSync(OUT).size;
  const ok =
    v && v.codec_name === 'h264' && v.width === W && v.height === H && size > 1000;
  console.log(
    `${ok ? 'PASS' : 'FAIL'} layout.mp4: ${v && v.codec_name} ${v && v.width}x${v && v.height} ` +
      `dur=${probe.format.duration}s ${size}B -> ${OUT}`
  );
  process.exitCode = ok ? 0 : 1;
} catch (e) {
  console.error('FAIL: ' + (e instanceof Error ? e.message : String(e)));
  process.exitCode = 1;
}
