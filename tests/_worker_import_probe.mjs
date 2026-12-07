/**
 * Sprawdza, czy worker (modul) moze zaladowac UMD core przez importScripts
 * z tego samego originu — dokladnie tak robi @ffmpeg/ffmpeg.
 * Uzycie: node tests/_worker_import_test.mjs [port]
 */
const port = process.argv[2] || process.env.PORT || '3000';
const url = process.argv[2] || `http://127.0.0.1:${process.env.PORT || 3000}/_worker_probe.html`;

const workerCode = `
  self.onmessage = () => {
    try {
      importScripts('${base}/ffmpeg-core/ffmpeg-core.js');
      self.postMessage({ ok: typeof createFFmpegCore !== 'undefined', type: typeof createFFmpegCore });
    } catch (e) {
      self.postMessage({ ok: false, error: String(e && e.message || e) });
    }
  };
`;

async function run(kind) {
  const mode = kind === 'module' ? { type: 'module' } : undefined;
  const w = new Worker(workerCode, mode);
  const res = await new Promise((resolve) => {
    w.onmessage = (ev) => resolve({ kind, ...ev.data });
    w.onerror = (ev) => resolve({ kind, ok: false, error: 'onerror: ' + ev.message });
    w.postMessage('go');
  });
  w.terminate();
  return res;
}

for (const kind of ['classic', 'module']) {
  console.log(JSON.stringify(await run(kind)));
}
