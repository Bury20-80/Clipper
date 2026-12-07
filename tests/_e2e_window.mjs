/**
 * Test E2E w PRAWDZIWYM oknie Chrome (nie headless — headless nie nagrywa
 * canvas.captureStream i daje 0 bajtow, co falszuje wynik).
 *
 * Uzycie: node tests/_e2e_window.mjs <url> <srcUrl> [timeoutSec]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const url = process.argv[2];
const srcUrl = process.argv[3];
const timeoutSec = Number(process.argv[4] || 120);
const CHROME =
  'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9700 + Math.floor(Math.random() * 150);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wnd-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// UWAGA: bez --headless. Okno moze byc zminimalizowane, ale jest renderowane.
const chrome = spawn(
  CHROME,
  [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--autoplay-policy=no-user-gesture-required',
    '--window-size=800,600',
    'about:blank',
  ],
  { stdio: 'ignore' }
);

const result = await (async () => {
  try {
    let target = null;
    for (let i = 0; i < 100; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
        target = list.find((t) => t.type === 'page');
        if (target) break;
      } catch {
        /* czekamy */
      }
      await sleep(250);
    }
    if (!target) throw new Error('brak celu CDP');

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    const logs = [];
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        pending.get(m.id)(m);
        pending.delete(m.id);
        return;
      }
      if (m.method === 'Runtime.consoleAPICalled') {
        logs.push(
          m.params.type +
            ': ' +
            (m.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' ')
        );
      }
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        logs.push('exception: ' + (d?.exception?.description ?? d?.text));
      }
    });
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    const call = (method, params = {}) =>
      new Promise((resolve) => {
        const i = ++id;
        pending.set(i, resolve);
        ws.send(JSON.stringify({ id: i, method, params }));
      });

    await call('Runtime.enable');
    await call('Page.enable');
    await call('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__SRC__ = ${JSON.stringify(srcUrl)};`,
    });
    await call('Page.navigate', { url });

    const started = Date.now();
    for (;;) {
      await sleep(600);
      const r = await call('Runtime.evaluate', {
        expression: 'JSON.stringify({done:Boolean(window.__RESULT__),r:window.__RESULT__||null})',
        returnByValue: true,
      });
      const val = r.result?.result?.value;
      if (val) {
        const parsed = JSON.parse(val);
        if (parsed.done) {
          parsed.r.console = logs.slice(-6);
          ws.close();
          return parsed.r;
        }
      }
      if (Date.now() - started > timeoutSec * 1000) {
        ws.close();
        throw new Error('timeout. Logi: ' + logs.slice(-5).join(' | '));
      }
    }
  } finally {
    try { chrome.kill(); } catch { /* ignore */ }
  }
})().catch((e) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));

console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
