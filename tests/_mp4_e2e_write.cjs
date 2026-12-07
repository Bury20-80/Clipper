/**
 * Uruchamia test e2e MP4 w Chrome i zapisuje wynik do pliku (bez zaleznosci od
 * przechwytywania stdout w terminalu).
 * Uzycie: node tests/_mp4_e2e_write.cjs [port]
 */
const { execFile } = require('node:child_process');

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const port = process.argv[2] || '3000';
const pagePath = process.argv[3] || '/_mp4-e2e-probe.html';
const unique = process.env.PROBE_VER || String(Date.now());
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DEBUG_PORT = 9461;
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-mp4-'));
const outFile = path.join(__dirname, '..', '.cline_e2e_result.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = execFile(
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
  () => {}
);

(async () => {
  let result;
  try {
    let target = null;
    for (let i = 0; i < 80; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
        target = list.find((t) => t.type === 'page');
        if (target) break;
      } catch { /* startuje */ }
      await sleep(250);
    }
    if (!target) throw new Error('brak karty Chrome');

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
        consoleLogs.push(`[${msg.params.type}] ` + (msg.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' ').slice(0, 600));
      }
      if (msg.method === 'Log.entryAdded') {
        consoleLogs.push(`[log:${msg.params.entry.level}] ${msg.params.entry.text}`.slice(0, 600));
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        consoleLogs.push('[exception] ' + JSON.stringify(msg.params.exceptionDetails?.exception?.description ?? msg.params.exceptionDetails?.text).slice(0, 600));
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
    await call('Log.enable');
    await call('Network.enable');
    await call('Page.navigate', { url: `http://127.0.0.1:${port}${pagePath}?v=${unique}` });

    for (let i = 0; i < 240; i++) {
      await sleep(500);
      const res = await call('Runtime.evaluate', {
        expression: 'JSON.stringify({ d: Boolean(window.__RESULT__), r: window.__RESULT__ || null, net: window.__NET__ || [], times: window.__TIMES__ || [] })',
        returnByValue: true,
      });
      const value = res.result?.result?.value;
      if (!value) continue;
      const parsed = JSON.parse(value);
      if (parsed.d) {
        result = { ...parsed.r, net: parsed.net, times: parsed.times.length };
        break;
      }
    }
    if (!result) result = { ok: false, error: 'timeout 120s' };
    result.console = consoleLogs.slice(-30);
    ws.close();
  } catch (e) {
    result = { ok: false, error: String(e && e.message ? e.message : e) };
  } finally {
    try { chrome.kill(); } catch { /* ignore */ }
  }
  const payload = JSON.stringify(result, null, 1);
  try { fs.writeFileSync(outFile, payload); } catch (e) { /* ignore */ }
  // `exit` moze uciac bufor zapisu — czekamy na flush i konczymy normalnie.
  await new Promise((r) => setTimeout(r, 300));
  console.log(payload.slice(0, 1500));
  process.exitCode = result.ok ? 0 : 1;
})();
