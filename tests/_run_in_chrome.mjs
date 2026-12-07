/**
 * Uruchamia Chrome headless (DevTools Protocol, bez zewnetrznych bibliotek),
 * otwiera podana strone i raportuje window.__RESULT__ (JSON).
 *
 * Uzycie: node tests/_run_in_chrome.mjs <url> [timeoutSec]
 */
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const url = process.argv[2];
const timeoutSec = Number(process.argv[3] || 150);
if (!url) {
  console.error('Podaj URL: node tests/_run_in_chrome.mjs <url>');
  process.exit(2);
}
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DEBUG_PORT = 9334 + Math.floor(Math.random() * 200);
const profileDir = mkdtempSync(path.join(os.tmpdir(), 'chrome-run-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Sprzatanie: konczymy TYLKO procesy Chrome z naszym profilem (inne okna zostaja).
function killOwnChrome() {
  const norm = profileDir.replace(/\\/g, '/');
  const psCmd =
    "Get-CimInstance Win32_Process -Filter \"name='chrome.exe'\" | " +
    'ForEach-Object { "$($_.ProcessId)|$($_.CommandLine)" }';
  try {
    const list = execSync('powershell -NoProfile -Command ' + JSON.stringify(psCmd), {
      encoding: 'latin1',
    });
    for (const line of list.split(/\r?\n/)) {
      if (!line.includes(norm)) continue;
      const pid = line.split('|')[0].trim();
      if (pid && /^\d+$/.test(pid)) {
        try { execSync(`taskkill /PID ${pid} /F`, { stdio: 'ignore' }); } catch { /* ignore */ }
      }
    }
  } catch {
    try { chrome.kill(); } catch { /* ignore */ }
  }
}

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--autoplay-policy=no-user-gesture-required',
    'about:blank',
  ],
  { stdio: 'ignore' }
);

const result = await (async () => {
  try {
    let target = null;
    for (let i = 0; i < 80; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
        target = list.find((t) => t.type === 'page');
        if (target) break;
      } catch {
        /* chrome startuje */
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
        consoleLogs.push(
          `[${msg.params.type}] ${(msg.params.args || [])
            .map((a) => a.value ?? a.description ?? a.type)
            .join(' ')}`.slice(0, 400)
        );
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        consoleLogs.push(`[exception] ${d?.text} ${d?.exception?.description ?? ''}`.slice(0, 400));
      }
    });
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    const call = (method, params = {}) =>
      new Promise((resolve) => {
        const id = ++msgId;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });

    await call('Page.enable');
    await call('Runtime.enable');
    // Strona testowa moze wymagac URL zrodla wideo (window.__SRC__).
    const srcArg = process.argv[4];
    if (srcArg) {
      await call('Page.addScriptToEvaluateOnNewDocument', {
        source: `window.__SRC__ = ${JSON.stringify(srcArg)};`,
      });
    }
    await call('Page.navigate', { url });

    const startedAt = Date.now();
    for (;;) {
      await sleep(400);
      const res = await call('Runtime.evaluate', {
        expression: 'JSON.stringify({ done: Boolean(window.__RESULT__), r: window.__RESULT__ || null })',
        returnByValue: true,
      });
      const parsed = res.result?.result?.value ? JSON.parse(res.result.result.value) : null;
      if (parsed?.done) {
        parsed.r.seconds = Math.round((Date.now() - startedAt) / 100) / 10;
        parsed.r.console = consoleLogs.slice(-20);
        ws.close();
        return parsed.r;
      }
      if (Date.now() - startedAt > timeoutSec * 1000) {
        ws.close();
        throw new Error(`Timeout ${timeoutSec}s. Logi: ${consoleLogs.slice(-10).join(' | ')}`);
      }
    }
  } finally {
    killOwnChrome();
  }
})().catch((err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));

console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
