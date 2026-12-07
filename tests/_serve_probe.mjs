/** Co faktycznie zwraca /ffmpeg-core/* (pierwsze bajty + typ odpowiedzi). */
const port = process.argv[2] || process.env.PORT || 3000;
const root = `http://127.0.0.1:${port}`;

for (const p of ['/ffmpeg-core/ffmpeg-core.js', '/ffmpeg-core/ffmpeg-core.wasm']) {
  const res = await fetch(root + p);
  const ab = await res.arrayBuffer();
  const head = new Uint8Array(ab.slice(0, 40));
  const asText = new TextDecoder('latin1').decode(head);
  console.log(`${p} -> ${res.status} ${res.headers.get('content-type')} ${ab.byteLength}B`);
  console.log(`   head: ${JSON.stringify(asText)}`);
}
