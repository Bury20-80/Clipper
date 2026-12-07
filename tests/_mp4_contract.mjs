/**
 * Audyt kodu sciezki eksportu MP4 (statyczne asercje na zrodlach).
 * Sprawdza, ze: nazwa pliku jest zawsze .mp4, nie ma juz fallbacku na WebM,
 * transkod wymusza H.264/AAC, a worker ffmpeg jest klasyczny (bez bundlera).
 *
 * Uzycie: node tests/_mp4_contract.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const editor = read('src/editor/VideoEditor.tsx');
const exportVideo = read('src/video/exportVideo.ts');
const ffExport = read('src/video/ffmpegExport.ts');
const ffmpeg = read('src/video/ffmpeg.ts');
const workerSrc = read('src/video/ffmpegWorkerSource.ts');
const publicWorker = read('public/ffmpeg-worker.js');
const server = read('server.ts');

const checks = [
  ['nazwa eksportu zawsze .mp4', /return `\$\{base\}\.mp4`/.test(editor)],
  ['brak rozszerzenia webm w nazwie', !/studio_video\.\$\{ext\}|'webm' : 'mp4'/.test(editor)],
  ['brak fallbacku "Gotowe (WebM)"', !/Gotowe \(WebM\)/.test(exportVideo)],
  ['eksport zawsze konwertuje do MP4', /if \(!mp4\.type\.includes\('mp4'\)\)/.test(exportVideo)],
  ['retry transkodu', /return toMp4\(1\)/.test(exportVideo)],
  ['detekcja audio w WebM', /A_OPUS/.test(exportVideo) && /A_VORBIS/.test(exportVideo)],
  ['ffmpeg: libx264 + yuv420p + faststart', /libx264/.test(ffExport) && /yuv420p/.test(ffExport) && /\+faststart/.test(ffExport)],
  ['ffmpeg: AAC 192k', /'aac'/.test(ffExport) && /192k/.test(ffExport)],
  ['ffmpeg: cicha sciezka gdy brak audio', /anullsrc/.test(ffExport)],
  // exec() NIE rzuca przy bledzie (zwraca kod) — bez tej weryfikacji zapisywal
  // sie pusty/uszkodzony plik pod nazwa .mp4.
  ['ffmpeg: kod wyjscia exec sprawdzany', /const code = await ff\.exec\(args, EXEC_TIMEOUT_MS\)/.test(ffExport) && /code !== 0/.test(ffExport)],
  ['ffmpeg: wlasny timeout (nie 30 s)', /EXEC_TIMEOUT_MS/.test(ffExport)],
  ['ffmpeg: walidacja naglowka MP4', /looksLikeMp4\(bytes\)/.test(ffExport)],
  // @ffmpeg/ffmpeg tworzy worker jako `type: 'module'` (bez importScripts) — dlatego
  // mamy WLASNY, klasyczny klient protokolu zamiast klasy FFmpeg z biblioteki.
  ['loader: wlasny klient (bez FFmpeg z biblioteki)', /class FfmpegClient/.test(ffmpeg) && !/new FFmpeg\(/.test(ffmpeg)],
  ['loader: worker klasyczny (bez type: module)', /new Worker\(this\.workerUrl, \{ name: 'ffmpeg' \}\)/.test(ffmpeg)],
  ['loader: pelny protokol (LOAD/EXEC/WRITE/READ/DELETE)', /LOAD: 'LOAD'/.test(ffmpeg) && /EXEC: 'EXEC'/.test(ffmpeg) && /WRITE_FILE: 'WRITE_FILE'/.test(ffmpeg) && /READ_FILE: 'READ_FILE'/.test(ffmpeg) && /DELETE_FILE: 'DELETE_FILE'/.test(ffmpeg)],
  ['loader: transfer ArrayBuffer do workera', /transfer: ArrayBuffer\[\]/.test(ffmpeg)],
  ['loader: url z location.origin', /const origin = appOrigin\(\)/.test(ffmpeg)],
  ['loader: reset po padnietym workerze', /export function resetFfmpeg/.test(ffmpeg)],
  ['exportVideo: reset ffmpeg przed retry', /resetFfmpeg\(\)/.test(exportVideo)],
  ['worker: importScripts (klasyczny)', /importScripts\(coreURL\)/.test(workerSrc)],
  ['worker: bez ESM import', !/^\s*import\s/m.test(workerSrc)],
  ['worker: bledy z prefiksem Error:', /'Error: ' \+ String\(e\)/.test(workerSrc)],
  ['worker statyczny istnieje (public/)', /importScripts\(coreURL\)/.test(publicWorker)],
  ['worker statyczny bez ESM import', !/^\s*import\s/m.test(publicWorker)],
  ['worker: kod zgodny ze zrodlem TS', workerSrc.indexOf('const handlers = {') > 0 && publicWorker.indexOf('const handlers = {') > 0],
  ['serwer wystawia /ffmpeg-worker.js', /app\.get\('\/ffmpeg-worker\.js'/.test(server)],
  ['serwer serwuje plik z public/', /public\/ffmpeg-worker\.js/.test(server)],
  ['serwer serwuje rdzen UMD', /@ffmpeg\/core\/dist\/umd/.test(server)],
];

let fail = 0;
for (const [name, ok] of checks) {
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
}
console.log(`RESULT ${checks.length - fail}/${checks.length}`);
process.exit(fail === 0 ? 0 : 1);
