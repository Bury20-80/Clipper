/**
 * E2E pobierania w PRAWDZIWYM oknie Chrome: efekt -> eksport -> plik MP4 na dysku.
 * Weryfikuje to, czego headless nie potrafi (MediaRecorder + pobieranie).
 *
 * Uzycie: node tests/_e2e_download.mjs [port]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const port = process.argv[2] || process.env.PORT || '3000';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DPORT = 9600 + Math.floor(Math.random() * 150);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'dlout-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${DPORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--autoplay-policy=no-user-gesture-required',
  '--window-size=900,700',
  'about:blank',
], { stdio: 'ignore' });

const out = await (async () => {
  try {
    let target = null;
    for (let i = 0; i < 120; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${DPORT}/json/list`)).json();
        target = list.find((t) => t.type === 'page');
        if (target) break;
      } catch { /* startuje */ }
      await sleep(250);
    }
    if (!target) throw new Error('brak celu CDP (Chrome nie wystartowal?)');

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    const logs = [];
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
      if (m.method === 'Runtime.exceptionThrown') {
        logs.push('exception: ' + (m.params.exceptionDetails?.exception?.description ?? ''));
      }
    });
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    const call = (method, params = {}) =>
      new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });

    await call('Runtime.enable');
    await call('Page.enable');
    // Pobrania trafiaja do naszego katalogu — mozemy sprawdzic plik.
    await call('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    await call('Page.addScriptToEvaluateOnNewDocument', {
      source: 'window.__AUTORUN__ = true;',
    });
    await call('Page.navigate', { url: `http://127.0.0.1:${port}/__e2e_app.html` });

    const started = Date.now();
    for (;;) {
      await sleep(1000);
      const files = fs.readdirSync(downloads).filter((f) => f.endsWith('.mp4'));
      if (files.length) {
        const p = path.join(downloads, files[0]);
        const buf = fs.readFileSync(p);
        const all = buf.toString('latin1');
        return {
          ok: all.includes('ftyp') && all.includes('avc1') && buf.length > 1000,
          file: files[0], bytes: buf.length,
          ftyp: all.includes('ftyp'), avc1: all.includes('avc1'), aac: all.includes('mp4a'),
          seconds: Math.round((Date.now() - started) / 1000),
        };
      }
      if (Date.now() - started > 180000) {
        return { ok: false, error: 'brak pliku MP4 w katalogu pobran', files: fs.readdirSync(downloads), logs: logs.slice(-4) };
      }
    }
  } finally {
    try { chrome.kill(); } catch { /* ignore */ }
  }
})().catch((e) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));

console.log(JSON.stringify(out, null, 2));
try { fs.rmSync(downloads, { recursive: true, force: true }); } catch { /* ignore */ }
process.exit(out.ok ? 0 : 1);
