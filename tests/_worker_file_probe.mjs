/** Co Vite serwuje jako worker ffmpeg (?worker_file) — kod, typ, ewentualny HTML. */
const port = process.argv[2] || process.env.PORT || 3000;
const root = `http://127.0.0.1:${port}`;
const urls = [
  '/node_modules/@ffmpeg/ffmpeg/dist/esm/worker.js?worker_file',
  '/node_modules/@ffmpeg/ffmpeg/dist/esm/worker.js',
  '/node_modules/@ffmpeg/ffmpeg/dist/esm/const.js',
];

for (const u of urls) {
  const res = await fetch(root + u);
  const text = await res.text();
  const looksHtml = text.trimStart().startsWith('<');
  console.log(`${u}\n  status=${res.status} type=${res.headers.get('content-type')} len=${text.length} html=${looksHtml}`);
  console.log(`  head: ${JSON.stringify(text.slice(0, 120))}`);
}
