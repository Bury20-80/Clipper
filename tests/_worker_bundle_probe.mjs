/** Sprawdza /ffmpeg-worker.js: status, typ i czy to klasyczny (bez `import`). */
const port = process.argv[2] || process.env.PORT || 3000;
const url = `http://127.0.0.1:${port}/ffmpeg-worker.js`;
const res = await fetch(url);
const code = await res.text();
console.log(`status=${res.status} type=${res.headers.get('content-type')} len=${code.length}`);
console.log(`hasEsmImport=${/^\s*import\s/m.test(code)} hasImportScripts=${/importScripts\s*\(/.test(code)}`);
console.log(`head=${JSON.stringify(code.slice(0, 100))}`);
