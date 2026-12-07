/**
 * Sprawdza endpointy potrzebne do eksportu MP4 na dzialajacym serwerze.
 * Uzycie: node tests/_mp4_endpoints.mjs [port]
 */
const port = process.argv[2] || process.env.PORT || 3000;
const base = `http://127.0.0.1:${port}`;

const checks = [];
const add = (name, ok, detail) => checks.push({ name, ok, detail });

// 1) Worker ffmpeg (klasyczny, bez ESM import)
{
  const res = await fetch(`${base}/ffmpeg-worker.js`);
  const code = await res.text();
  add('worker: 200 + JS', res.status === 200 && (res.headers.get('content-type') || '').includes('javascript'), res.status);
  add('worker: importScripts', /importScripts\(coreURL\)/.test(code), 'brak');
  add('worker: brak ESM import', !/^\s*import\s[^("]/m.test(code), 'jest import');
  add('worker: prefiks Error:', /'Error: '\s*\+\s*String\(e\)/.test(code), 'brak');
}

// 2) Rdzen: naglowki + rozmiar + Range
{
  const head = await fetch(`${base}/ffmpeg-core/ffmpeg-core.wasm`, { method: 'HEAD' });
  add('core wasm: 200', head.status === 200, head.status);
  add('core wasm: application/wasm', (head.headers.get('content-type') || '').includes('application/wasm'), head.headers.get('content-type'));
  add('core wasm: Accept-Ranges', (head.headers.get('accept-ranges') || '').includes('bytes'), 'brak');
  add('core wasm: CORP cross-origin', (head.headers.get('cross-origin-resource-policy') || '') === 'cross-origin', 'brak');
  const ranged = await fetch(`${base}/ffmpeg-core/ffmpeg-core.wasm`, { headers: { Range: 'bytes=0-1023' } });
  add('core wasm: Range 206', ranged.status === 206, ranged.status);
}

// 3) Aplikacja
{
  const res = await fetch(`${base}/`);
  const html = await res.text();
  add('SPA: 200', res.status === 200 && html.includes('id="root"'), res.status);
}

let fail = 0;
for (const c of checks) {
  if (!c.ok) fail++;
  console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name} (${c.detail})`);
}
console.log(`RESULT ${checks.length - fail}/${checks.length}`);
process.exit(fail === 0 ? 0 : 1);
