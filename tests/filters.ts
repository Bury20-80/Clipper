/* Test: KAZDY filtr z katalogu generuje poprawny CSS; + end-to-end MP4 (WebM -> H.264). */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { FILTER_CATALOG, FILTER_BY_ID, stackFilters } from '../src/filters/filterCatalog';

const ROOT = path.resolve(import.meta.dir, '..');
const OUT = path.join(ROOT, 'tests', 'out');
const FIX = path.join(ROOT, 'tests', 'fixtures');
fs.mkdirSync(OUT, { recursive: true });

let fail = 0;

// --- 11) KAZDY z 59 filtrow -> poprawny CSS (tylko dozwolone funkcje, skonczone liczby) ---
const allowed = /^(brightness|contrast|saturate|hue-rotate|sepia|grayscale|invert|blur|opacity)$/;
const bad: string[] = [];
for (const def of FILTER_CATALOG) {
  const css = stackFilters([{ id: def.id, intensity: 100 }]);
  if (def.id === 'none') {
    if (css !== 'none') bad.push(`${def.id} => "${css}" (oczekiwano none)`);
    continue;
  }
  for (const fn of css.matchAll(/([a-z-]+)\(([^)]+)\)/gi)) {
    const name = fn[1];
    const val = fn[2];
    if (!allowed.test(name)) bad.push(`${def.id}: zla funkcja '${name}'`);
    if (/NaN|undefined|Infinity/.test(val)) bad.push(`${def.id}: zla wartosc '${val}'`);
    if (name === 'hue-rotate' && !/deg$/.test(val.trim())) bad.push(`${def.id}: hue bez deg '${val}'`);
    if (fn[0].split('(').length !== 2 || !fn[0].endsWith(')')) bad.push(`${def.id}: niezbalansowane '${fn[0]}'`);
  }
}
// 25% intensity też musi być poprawne
for (const def of FILTER_CATALOG) {
  const css = stackFilters([{ id: def.id, intensity: 25 }]);
  if (/NaN|undefined|Infinity/.test(css)) bad.push(`${def.id}: 25% zle '${css}'`);
}
console.log(`[11] Katalog filtrow: ${FILTER_CATALOG.length} definicji, ${Object.keys(FILTER_BY_ID).length} unikalnych id`);
if (FILTER_CATALOG.length !== Object.keys(FILTER_BY_ID).length) bad.push('duplikaty id w katalogu');
for (const flat of [[{ id: 'vivid', intensity: 50 }, { id: 'vintage', intensity: 25 }]]) {
  const css = stackFilters(flat);
  if (css === 'none' || /NaN|undefined/.test(css)) bad.push('intensity 50/25 zle: ' + css);
}
if (bad.length) {
  fail++;
  console.log('[11] FAIL:\n' + bad.join('\n'));
} else {
  console.log(`[11] PASS: wszystkie ${FILTER_CATALOG.length} filtrow generuje poprawny CSS`);
}

// --- 12) End-to-end: WebM -> MP4 (H.264) na prawdziwym pliku z rhine ---
const webm = path.join(FIX, 'vertical_9x16.webm');
const mp4 = path.join(OUT, 'e2e_vertical.mp4');
if (!fs.existsSync(webm)) {
  console.log('[12] SKIP: brak fixtures/vertical_9x16.webm');
} else {
  try {
    execFileSync('ffmpeg', [
      '-y', '-loglevel', 'error', '-i', webm,
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '21',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
      '-c:a', 'aac', '-b:a', '192k', mp4,
    ]);
    const probe = JSON.parse(
      execFileSync(
        'ffprobe',
        ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', mp4],
        { encoding: 'utf8' }
      )
    );
    const v = probe.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    const size = fs.statSync(mp4).size;
    const fmt = String(probe.format.format_name || '');
    const ok =
      v?.codec_name === 'h264' &&
      v?.pix_fmt === 'yuv420p' &&
      v?.width === 1080 &&
      v?.height === 1920 &&
      fmt.includes('mp4') &&
      size > 10000;
    if (ok) {
      console.log(`[12] PASS: e2e ${v.codec_name}/${v.pix_fmt} ${v.width}x${v.height} ${size}B mp4`);
    } else {
      fail++;
      console.log(`[12] FAIL: ${v?.codec_name} ${v?.pix_fmt} ${v?.width}x${v?.height} fmt=${fmt} size=${size}`);
    }
  } catch (e) {
    fail++;
    console.log('[12] FAIL EXC: ' + (e instanceof Error ? e.message : String(e)));
  }
}

// --- 13) Trim 9:16 z pliku poziomego -> pionowy MP4 1080x1920 (crop+scale lanczos) ---
const landWebm = path.join(FIX, 'landscape.webm');
const trimMp4 = path.join(OUT, 'trim_9x16.mp4');
if (fs.existsSync(landWebm)) {
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error', '-i', landWebm,
    '-vf', 'crop=274:486:273:0,scale=1080:1920:flags=lanczos',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '21',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', trimMp4,
  ]);
  const p = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', trimMp4], { encoding: 'utf8' }));
  const v = p.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
  const ok = v?.codec_name === 'h264' && v?.width === 1080 && v?.height === 1920 && v?.pix_fmt === 'yuv420p';
  console.log(`[13] ${ok ? 'PASS' : 'FAIL'}: trim 9:16 ${v?.codec_name} ${v?.width}x${v?.height} ${v?.pix_fmt}`);
  if (!ok) fail++;
}

console.log(`\nRESULT: ${fail === 0 ? 'ALL PASSED' : fail + ' FAILED'}`);
process.exit(fail === 0 ? 0 : 1);
