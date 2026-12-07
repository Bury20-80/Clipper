/**
 * Diagnostyka: naglowki /ffmpeg-core (COEP/CORP/Content-Type) + sprawdzenie,
 * czy zrodla modulu ffmpeg (blob: worker) sa serwowane prawidlowo.
 *
 * Uzycie: node tests/_wasm_debug.mjs [port]
 */
const port = process.argv[2] || process.env.PORT || 3000;
const root = `http://127.0.0.1:${port}`;

const res = await fetch(`${root}/ffmpeg-core/ffmpeg-core.js`, { method: 'HEAD' });
console.log('HEAD ffmpeg-core.js ->', res.status);
for (const [k, v] of res.headers) {
  if (/content-type|cross-origin|coop|coep|cache|accept-ranges|content-length|access-control/i.test(k)) {
    console.log(`  ${k}: ${v}`);
  }
}

const wasm = await fetch(`${root}/ffmpeg-core/ffmpeg-core.wasm`, { method: 'HEAD' });
console.log('HEAD ffmpeg-core.wasm ->', wasm.status, wasm.headers.get('content-type'));

// Sprawdz modul @ffmpeg/core JS (co worker importuje) i moduly zrodlowe Vite.
const mods = [
  '/node_modules/.vite/deps/@ffmpeg_ffmpeg.js',
  '/src/video/ffmpeg.ts',
  '/@id/__x00__@ffmpeg/ffmpeg',
];
for (const m of mods) {
  const r = await fetch(root + m);
  console.log(`GET ${m} -> ${r.status}`);
}

// Wypisz pierwsze 200 znakow ffmpeg-core.js, by sprawdzic, co robi importScripts.
const js = await (await fetch(`${root}/ffmpeg-core/ffmpeg-core.js`)).text();
console.log('core.js first 160 chars:', JSON.stringify(js.slice(0, 160)));
console.log('core.js mentions worker:', /Worker\(/.test(js), 'importScripts:', /importScripts/.test(js));
