/** Sprawdza, czy wasm pobiera sie w calosci (32 MB) i ma poprawny magic header. */
const port = process.argv[2] || process.env.PORT || 3000;
const url = `http://127.0.0.1:${port}/ffmpeg-core/ffmpeg-core.wasm`;

const t0 = Date.now();
const res = await fetch(url);
const buf = new Uint8Array(await res.arrayBuffer());
const magic = Array.from(buf.slice(0, 4)).map((b) => b.toString(16).padStart(2, '0')).join(' ');
const expected = Number(res.headers.get('content-length'));

console.log(`status=${res.status} bytes=${buf.length} content-length=${expected}`);
console.log(`magic=${magic} (poprawne 00 61 73 6d)`);
console.log(`ms=${Date.now() - t0}`);
console.log(`OK=${res.status === 200 && buf.length === expected && magic === '00 61 73 6d'}`);
