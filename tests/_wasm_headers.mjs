/**
 * Weryfikuje, ze self-hosted rdzen ffmpeg.wasm jest serwowany poprawnie:
 * naglowki (Content-Type, Accept-Ranges) i obsluga Range (wasm 32 MB).
 *
 * Uzycie: node tests/_wasm_headers.mjs [port]
 */
const port = process.argv[2] || process.env.PORT || 3000;
const base = `http://127.0.0.1:${port}/ffmpeg-core`;

const wasm = await fetch(`${base}/ffmpeg-core.wasm`);
const core = await fetch(`${base}/ffmpeg-core.js`);
const ranged = await fetch(`${base}/ffmpeg-core.wasm`, {
  headers: { Range: 'bytes=0-1023' },
});

const h = wasm.headers;
const checks = [
  ['wasm 200', wasm.status === 200],
  ['wasm content-type', (h.get('content-type') || '').includes('application/wasm')],
  ['wasm accept-ranges', (h.get('accept-ranges') || '').toLowerCase().includes('bytes')],
  ['wasm size ~32MB', Number(h.get('content-length')) > 30 * 1024 * 1024],
  ['core.js 200', core.status === 200],
  ['range 206', ranged.status === 206],
  ['range len 1024', (ranged.headers.get('content-range') || '').includes('0-1023')],
];

let fail = 0;
for (const [name, ok] of checks) {
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
}
console.log(`RESULT ${checks.length - fail}/${checks.length}`);
process.exit(fail === 0 ? 0 : 1);
