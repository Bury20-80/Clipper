const fs = require('node:fs');
(async () => {
  const DPORT = Number(process.argv[2] || 0);
  const url = process.argv[3];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  try {
    const list = await (await fetch(`http://127.0.0.1:${DPORT}/json/list`)).json();
    out.targets = list.map((t) => ({ type: t.type, url: t.url }));
    const target = list.find((t) => t.type === 'page');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    const logs = [];
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
      if (m.method === 'Runtime.consoleAPICalled') logs.push((m.params.args || []).map((a) => a.value ?? a.description).join(' '));
      if (m.method === 'Runtime.exceptionThrown') logs.push('EXC ' + JSON.stringify(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text));
      if (m.method === 'Log.entryAdded') logs.push('LOG ' + m.params.entry.level + ' ' + m.params.entry.text);
    });
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    const call = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
    await call('Runtime.enable');
    await call('Log.enable');
    await call('Page.enable');
    await call('Page.navigate', { url });
    await sleep(8000);
    const r = await call('Runtime.evaluate', { expression: 'document.documentElement.outerHTML.slice(0, 600)', returnByValue: true });
    out.html = r.result?.result?.value;
    const r2 = await call('Runtime.evaluate', { expression: 'JSON.stringify({ready: document.readyState, scripts: [...document.scripts].map(s=>s.type), err: window.__ERR__||null, res: window.__RESULT__||null})', returnByValue: true });
    out.state = r2.result?.result?.value;
    out.logs = logs.slice(-15);
    ws.close();
  } catch (e) {
    out.error = String(e && e.message ? e.message : e);
  }
  fs.writeFileSync(__dirname + '/out/probe_dom.json', JSON.stringify(out, null, 1));
})();
