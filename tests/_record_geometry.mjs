/**
 * Testy logiki rysowania klatki: crop w proporcjach -> piksele zrodla.
 * Bez przegladarki (mock canvasu/HTMLVideoElement) — chroni przed regresja
 * "czarnego obrazu" w eksporcie.
 *
 * Uzycie: node tests/_record_geometry.mjs
 */

// Minimalne atrapy przegladarki wymagane przez modul.
class FakeVideoElement {
  videoWidth = 1920;
  videoHeight = 1080;
}
class FakeImageElement {
  naturalWidth = 1080;
  naturalHeight = 1920;
}
globalThis.HTMLVideoElement = FakeVideoElement;
globalThis.HTMLImageElement = FakeImageElement;
globalThis.HTMLCanvasElement = class {};
globalThis.document = {
  createElement: () => ({ width: 0, height: 0, getContext: () => null }),
};
globalThis.MediaRecorder = undefined;
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 16);

const { sourcePixelRect } = await import('../src/video/recorder.ts');

const checks = [];
const add = (name, ok, detail) => checks.push({ name, ok, detail });
const eq = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  add(name, ok, `got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
};

// 1) Pelny kadr 1920x1080
eq('full frame 1920x1080', sourcePixelRect(new FakeVideoElement(), { x: 0, y: 0, width: 1, height: 1 }), {
  sx: 0, sy: 0, sw: 1920, sh: 1080,
});

// 2) Kadr 9:16 wyciety ze srodka obrazu 1920x1080
// Docelowa szerokosc wycinka = 1080 * 9/16 = 607.5 px -> proporcja 607.5/1920
{
  const cropW = (1080 * 9) / 16 / 1920;
  const r = sourcePixelRect(new FakeVideoElement(), {
    x: (1 - cropW) / 2,
    y: 0,
    width: cropW,
    height: 1,
  });
  const ar = r.sw / r.sh;
  add('9:16 crop ma proporcje ~0.5625', Math.abs(ar - 9 / 16) < 0.01, `ar=${ar.toFixed(4)} sw=${r.sw}`);
  add('9:16 crop w pikselach (nie ulamkach)', r.sw > 100 && r.sh === 1080, `sw=${r.sw} sh=${r.sh}`);
}

// 3) Crop nie moze wyjsc poza obraz
{
  const r = sourcePixelRect(new FakeVideoElement(), { x: 0.9, y: 0.9, width: 0.5, height: 0.5 });
  add('crop przyciety do granic', r.sx + r.sw <= 1920.001 && r.sy + r.sh <= 1080.001, JSON.stringify(r));
}

// 4) Obraz pionowy
eq('image 1080x1920 full', sourcePixelRect(new FakeImageElement(), { x: 0, y: 0, width: 1, height: 1 }), {
  sx: 0, sy: 0, sw: 1080, sh: 1920,
});

// 5) Zero wymiarow -> bezpieczny fallback (bez NaN)
{
  const empty = new FakeVideoElement();
  empty.videoWidth = 0;
  empty.videoHeight = 0;
  const r = sourcePixelRect(empty, { x: 0, y: 0, width: 1, height: 1 });
  add('brak wymiarow -> bez NaN', Number.isFinite(r.sw) && Number.isFinite(r.sh), JSON.stringify(r));
}

// 6) Regresja: wartosci nie moga byc ulamkami piksela (stary blad)
{
  const r = sourcePixelRect(new FakeVideoElement(), { x: 0, y: 0, width: 1, height: 1 });
  add('sw/sh > 1 px (stary blad: 0..1)', r.sw >= 1 && r.sh >= 1, `sw=${r.sw} sh=${r.sh}`);
}

let fail = 0;
for (const c of checks) {
  if (!c.ok) fail++;
  console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name} -> ${c.detail}`);
}
console.log(`RESULT ${checks.length - fail}/${checks.length}`);
process.exit(fail === 0 ? 0 : 1);
