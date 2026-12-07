/**
 * Smoke test HTTP dla dzialajacego serwera (dev lub prod).
 *
 * Uzycie (serwer musi juz dzialac):
 *   node tests/_http_smoke.mjs [baseUrl]
 *
 * Sprawdza: strone glowna (SPA), API (404 dla nieznanego joba), modul TSX
 * transformowany przez Vite, self-hosted rdzen ffmpeg.wasm (/ffmpeg-core)
 * oraz blokade SSRF w proxy audio.
 */
// Czytamy PORT z env (tak jak server.ts) lub z argumentu (domyslnie 3000).
const port = process.env.PORT || '3000';
const rawBase = process.argv[2] || `http://127.0.0.1:${port}`;
const base = rawBase.trim().replace(/\/+$/, '');
const timeoutMs = 10_000;

const checks = [
  ['/', (res) => res.status === 200 && /<div id="root">/.test(res.text)],
  ['/api/jobs/nope', (res) => res.status === 404 && /error/.test(res.text)],
  // Dev: Vite serwuje modul TSX. Prod: SPA fallback -> ten sam index.html.
  [
    '/src/main.tsx',
    (res) =>
      res.status === 200 && (/createRoot|react-dom/.test(res.text) || /<div id="root">/.test(res.text)),
  ],
  ['/ffmpeg-core/ffmpeg-core.js', (res) => res.status === 200],
  ['/api/audio-proxy?url=http%3A%2F%2F127.0.0.1%3A1%2Fa', (res) => res.status === 403],
];

let failures = 0;
for (const [path, predicate] of checks) {
  const label = `GET ${path}`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(base + path, { signal: ac.signal });
    const text = await res.text();
    const ok = predicate({ status: res.status, text });
    if (!ok) failures += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label} -> ${res.status}`);
  } catch (err) {
    failures += 1;
    const cause = err instanceof Error ? err.cause : null;
    const inner = Array.isArray(cause?.errors) ? cause.errors[0] : cause;
    const detail = inner ? ` (${String(inner)})` : '';
    console.log(`FAIL ${label} -> ${err instanceof Error ? err.message : String(err)}${detail}`);
  } finally {
    clearTimeout(timer);
  }
}

console.log(`RESULT ${checks.length - failures}/${checks.length}`);
process.exit(failures === 0 ? 0 : 1);
