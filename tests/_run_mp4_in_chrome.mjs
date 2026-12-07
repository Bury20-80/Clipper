/**
 * Uruchamia Chrome headless (DevTools Protocol, bez zewnetrznych bibliotek),
 * otwiera strone testu ffmpeg.wasm i raportuje wynik window.__RESULT__.
 *
 * Uzycie: node tests/_run_mp4_in_chrome.mjs [port] [url]
 */
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const port = process.argv[2] || process.env.PORT || '3000';
const url = process.argv[3] || `http://127.0.0.1:${port}/_mp4-browser-test.html`;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DEBUG_PORT = 9333;

const profileDir = mkdtempSync(path.join(os.tmpdir(), 'chrome-mp4-'));

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    'about:blank',
  ],
  { stdio: 'ignore' }
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function send(ws, id, method, params) {
  ws.send(JSON.stringify({ id, method, params }));
}

const result = await (async () => {
  try {
    let target = null;
    for (let i = 0; i < 60; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
        target = list.find((t) => t.type === 'page');
        if (target) break;
      } catch {
        /* chrome jeszcze startuje */
      }
      await sleep(250);
    }
    if (!target) throw new Error('Nie znaleziono karty Chrome (CDP).');

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    let msgId = 0;
    const pending = new Map();
    const consoleLogs = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
        return;
      }
      if (msg.method === 'Runtime.consoleAPICalled') {
        const text = (msg.params.args || [])
          .map((a) => a.value ?? a.description ?? a.type)
          .join(' ');
        consoleLogs.push(`[${msg.params.type}] ${text}`.slice(0, 500));
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        consoleLogs.push(`[exception] ${msg.params.exceptionDetails?.text} ${msg.params.exceptionDetails?.exception?.description ?? ''}`.slice(0, 500));
      }
      if (msg.method === 'Log.entryAdded') {
        consoleLogs.push(`[log:${msg.params.entry.level}] ${msg.params.entry.text}`.slice(0, 500));
      }
    });
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    const call = (method, params = {}) =>
      new Promise((resolve) => {
        const id = ++msgId;
        pending.set(id, resolve);
        send(ws, id, method, params);
      });

    await call('Page.enable');
    await call('Runtime.enable');
    await call('Log.enable');
    await call('Page.navigate', { url });

    const startedAt = Date.now();
    for (let i = 0; i < 240; i++) {
      await sleep(500);
      const res = await call('Runtime.evaluate', {
        expression: 'JSON.stringify({ done: Boolean(window.__RESULT__), r: window.__RESULT__ || null })',
        returnByValue: true,
      });
      const value = res.result?.result?.value;
      if (!value) continue;
      const parsed = JSON.parse(value);
      if (parsed.done) {
        parsed.r.seconds = Math.round((Date.now() - startedAt) / 100) / 10;
        parsed.r.console = consoleLogs.slice(-25);
        ws.close();
        return parsed.r;
      }
    }
    ws.close();
    const err = new Error('Timeout: brak wyniku z przegladarki (120 s).');
    err.consoleLogs = consoleLogs.slice(-25);
    throw err;
  } finally {
    try { chrome.kill(); } catch { /* ignore */ }
  }
})().catch((err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));

console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
