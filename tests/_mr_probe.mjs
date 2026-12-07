/**
 * MINIMALNY test: czy MediaRecorder + captureStream dziala w tej przegladarce.
 * (W headless Chrome canvas.captureStream bywa puste — wtedy test jest
 *  nieskuteczny i trzeba uzyc prawdziwego okna / innego zrodla.)
 * Uzycie: node tests/_mr_probe.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9800 + Math.floor(Math.random() * 100);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-'));
const page =
  'data:text/html,' +
  encodeURIComponent(`<script>
window.__RESULT__=null;
(async()=>{
 const c=document.createElement('canvas');c.width=320;c.height=180;
 const x=c.getContext('2d');
 const s=c.captureStream(24);
 const r=new MediaRecorder(s,{mimeType:'video/webm;codecs=vp8'});
 const ch=[];r.ondataavailable=e=>e.data.size&&ch.push(e.data);
 const stop=new Promise(o=>r.onstop=o);
 r.start(100);
 const t=performance.now();
 while(performance.now()-t<1000){x.fillStyle='rgb('+(Math.random()*255|0)+',0,0)';x.fillRect(0,0,320,180);await new Promise(o=>setTimeout(o,40));}
 r.stop();await stop;
 window.__RESULT__={bytes:new Blob(ch).size,chunks:ch.length,mime:r.mimeType};
})().catch(e=>{window.__RESULT__={error:String(e.message||e)}});
</script>`);

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-extensions', 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const res = await (async () => {
  try {
    let t = null;
    for (let i = 0; i < 60; i++) {
      try {
        const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
        t = l.find((x) => x.type === 'page');
        if (t) break;
      } catch { /* wait */ }
      await sleep(200);
    }
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    let id = 0;
    const p = new Map();
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } };
    await new Promise((r) => (ws.onopen = r));
    const call = (method, params = {}) => new Promise((r) => { const i = ++id; p.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    await call('Runtime.enable');
    await call('Page.navigate', { url: page });
    for (let i = 0; i < 40; i++) {
      await sleep(400);
      const r = await call('Runtime.evaluate', { expression: 'JSON.stringify(window.__RESULT__)', returnByValue: true });
      const v = r.result?.result?.value;
      if (v && v !== 'null') { ws.close(); return JSON.parse(v); }
    }
    ws.close();
    return { error: 'timeout' };
  } finally {
    try { chrome.kill(); } catch { /* ignore */ }
  }
})();
console.log(JSON.stringify(res));
process.exit(res && res.bytes > 0 ? 0 : 1);
