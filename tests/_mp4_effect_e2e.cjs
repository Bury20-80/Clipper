/**
 * E2E: MP4 (wejscie) -> EFEKT (render w przegladarce) -> MP4 Z EFEKTEM (na dysku).
 *
 * Przebieg (PRAWDZIWE okno Chrome — bez --headless: headless daje 0 klatek
 * z canvas.captureStream i wynik bylby falszywie ujemny):
 *  1) strona `/tests/fixtures/__e2e_effect.html` uzywa PRAWDZIWYCH modulow
 *     aplikacji: wgrywa `tests/fixtures/layout.mp4` (prawdziwy MP4 H.264),
 *     naklada efekt BW (`stackFilters` -> CSS filter), renderuje
 *     `renderVideo()` (canvas + efekty + MediaRecorder) i konczy
 *     `transcodeWebmToMp4()` (ffmpeg.wasm + klasyczny worker) — dokladnie
 *     ta sama sciezka, ktora uruchamia przycisk "Eksportuj",
 *  2) pobranie trafia do katalogu tymczasowego (Page.setDownloadBehavior),
 *  3) weryfikacja przez ffprobe/ffmpeg: H.264/MP4 (`ftyp`+`avc1`), AAC,
 *     320x240, dlugosc ~ trim ORAZ ze efekt jest NAPRAWDE wypalony:
 *     pasy kolorow sa szare, a czerwony fragment zrodla (t=3 s) jest szary
 *     w wyniku. Kontrola negatywna: zrodlo faktycznie ma czerwien.
 *
 * Uzycie:
 *   node tests/_mp4_effect_layout.cjs   # raz: generuje fixtures/layout.mp4
 *   node tests/_mp4_effect_e2e.cjs      # pelny test (0 = OK)
 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BASE = process.argv[2] || 'http://127.0.0.1:3000';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const DPORT = 9800 + Math.floor(Math.random() * 150);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-eff-'));
const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-out-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const checks = [];
const add = (name, ok, detail) => checks.push({ name, ok, detail });

/** Log na biezaco (do pliku) — test trwa dlugo, wiec chcemy widziec etapy. */
const LOG = path.join(__dirname, 'out', 'e2e_effect.log');
function trace(msg) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, new Date().toISOString().slice(11, 19) + ' ' + msg + '\n');
  } catch { /* ignore */ }
}

/** Pojedynczy piksel z klatki w czasie t (sekundy) — wymaga ffmpeg. */
function pixel(file, t, x, y) {
  const buf = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1',
      '-vf', `crop=1:1:${x}:${y},format=rgb24`, '-f', 'rawvideo', '-'],
    { maxBuffer: 1 << 20 }
  );
  return [buf[0], buf[1], buf[2]];
}

/** Czy piksel jest (prawie) szary — efekt grayscale na kolorowym zrodle. */
function isGray([r, g, b], tol = 22) {
  return Math.abs(r - g) <= tol && Math.abs(g - b) <= tol && Math.abs(r - b) <= tol;
}

const chrome = spawn(
  CHROME,
  [
    `--remote-debugging-port=${DPORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--autoplay-policy=no-user-gesture-required',
    '--window-size=900,700',
    '--window-position=40,40',
    'about:blank',
  ],
  { stdio: 'ignore' }
);

(async () => {
  let result = { ok: false, error: 'nie wystartowal' };
  trace('START ' + BASE);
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
    trace('CDP target found, pid=' + (chrome.pid || '?'));

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    const logs = [];
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
      if (m.method === 'Runtime.consoleAPICalled') {
        logs.push((m.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' '));
      }
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        logs.push('exception: ' + (d?.exception?.description ?? d?.text));
      }
    });
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    const call = (method, params = {}) =>
      new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });

    await call('Runtime.enable');
    await call('Page.enable');
    await call('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    // Karta musi byc widoczna/aktywna — inaczej przegladarka wstrzymuje klatki.
    await call('Page.bringToFront');
    await call('Page.navigate', { url: `${BASE}/tests/fixtures/__e2e_effect.html?v=${Date.now()}` });
    trace('navigated');

    // Czekamy na wynik z przegladarki (render + transkod MP4 moze potrwac).
    let page = null;
    const started = Date.now();
    while (Date.now() - started < 240000) {
      await sleep(1000);
      const r = await call('Runtime.evaluate', {
        expression: 'JSON.stringify(window.__RESULT__ || null)',
        returnByValue: true,
      });
      const v = r.result?.result?.value;
      if (!v || v === 'null') continue;
      page = JSON.parse(v);
      trace('stage=' + page.stage + (page.error ? ' err=' + page.error : ''));
      if (page.stage === 'done' || page.stage === 'error') break;
    }
    result = page || { ok: false, error: 'timeout strony (brak __RESULT__)' };
    result.logs = logs.slice(-12);
    trace('page logs: ' + JSON.stringify(result.logs));
    trace('ff alog: ' + JSON.stringify((page && page.fflogs) || []).slice(0, 3000));

    // ---- Weryfikacja pliku na dysku --------------------------------
    const files = fs.readdirSync(downloads).filter((f) => f.endsWith('.mp4'));
    result.downloaded = files;
    if (!files.length) {
      add('pobrany plik .mp4', false, 'brak pliku w ' + downloads);
    } else {
      const file = path.join(downloads, files[0]);
      const buf = fs.readFileSync(file);
      const ascii = buf.toString('latin1');
      add('pobrany plik .mp4', true, files[0] + ' ' + buf.length + 'B');
      add('to prawdziwy MP4 (ftyp + avc1)', ascii.includes('ftyp') && ascii.includes('avc1'), ascii.slice(4, 12));
      add('plik niepusty (>10 kB)', buf.length > 10000, String(buf.length));

      const probe = JSON.parse(
        execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], {
          encoding: 'utf8',
        })
      );
      const vS = probe.streams.find((s) => s.codec_type === 'video');
      const aS = probe.streams.find((s) => s.codec_type === 'audio');
      const dur = Number(probe.format.duration || 0);
      add('wideo H.264 yuv420p', vS?.codec_name === 'h264' && vS?.pix_fmt === 'yuv420p', `${vS?.codec_name}/${vS?.pix_fmt}`);
      add('wymiary 320x240', vS?.width === 320 && vS?.height === 240, `${vS?.width}x${vS?.height}`);
      add('dlugosc ~3 s (trim 2..5)', Math.abs(dur - 3) < 0.8, `dur=${dur.toFixed(2)}`);
      add('sciezka audio (AAC) obecna', Boolean(aS), aS ? aS.codec_name : 'brak');

      // ---- Czy EFEKT jest naprawde wypalony? ----------------------
      // Zrodlo: pasy kolorow; wynik ma byc SZARY w kazdym pasie.
      const barXs = [20, 60, 100, 140, 180, 220, 260, 300];
      const grays = [];
      for (const x of barXs) {
        const px = pixel(file, 1.0, x, 60);
        grays.push({ x, px });
      }
      const allGray = grays.every((g) => isGray(g.px));
      add('efekt BW: wszystkie pasy szare', allGray, JSON.stringify(grays.map((g) => g.px)));

      // Czerwień: w zrodle dolna polowa t=3 s jest CZERWONA; w wyniku ma byc szara.
      const red = pixel(file, 1.0, 160, 200);
      add('efekt BW: czerwien zrodla -> szara w wyniku', isGray(red) && red[0] < 200, JSON.stringify(red));

      // Kontrola negatywna: zrodlo NIE jest szare (test faktycznie mierzy efekt).
      const srcRed = pixel(path.join(__dirname, 'fixtures', 'layout.mp4'), 3, 160, 200);
      add('kontrola: zrodlo mialo czerwien', !isGray(srcRed) || srcRed[0] > 200, JSON.stringify(srcRed));
    }
  } catch (e) {
    result = { ok: false, error: e instanceof Error ? e.message : String(e) };
    trace('EXCEPTION ' + result.error);
  } finally {
    try { chrome.kill(); } catch { /* ignore */ }
  }

  // Raport.
  const passed = checks.filter((c) => c.ok).length;
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name} -> ${c.detail}`);
  console.log('RESULT ' + passed + '/' + checks.length);
  if (result.error && !checks.length) console.log('ERROR: ' + result.error);
  if (result.error && checks.some((c) => !c.ok)) console.log('ERROR: ' + result.error);
  console.log(JSON.stringify({ stage: result.stage, error: result.error, steps: result.steps, logs: result.logs }, null, 1));
  try { fs.rmSync(downloads, { recursive: true, force: true }); } catch { /* ignore */ }
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exitCode = passed === checks.length && checks.length > 0 ? 0 : 1;
  setTimeout(() => process.exit(process.exitCode), 500);
})();
