/**
 * Wypisuje probki pikseli z tests/fixtures/layout.mp4 — kontrola, ze fixture
 * ma uklad, na ktorym opiera sie test E2E (pas = kolor, dol = zolty/czerwony).
 *
 * Uzycie: node tests/_mp4_effect_layout_check.cjs
 */
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const FIX = path.resolve(__dirname, 'fixtures', 'layout.mp4');

/** Probka 1x1 px w (x,y) z klatki w czasie t (sekundy). */
function sample(t, x, y) {
  const buf = execFileSync(
    'ffmpeg',
    [
      '-v', 'error', '-ss', String(t), '-i', FIX,
      '-frames:v', '1',
      '-vf', `crop=1:1:${x}:${y},format=rgb24`,
      '-f', 'rawvideo', '-',
    ],
    { maxBuffer: 1 << 20 }
  );
  return [buf[0], buf[1], buf[2]];
}

const probes = [
  { label: 'pas 1 (x=20)', t: 1, x: 20, y: 60 },
  { label: 'pas 4 (x=140)', t: 1, x: 140, y: 60 },
  { label: 'pas 8 (x=300)', t: 1, x: 300, y: 60 },
  { label: 'dol t=1 (zolty)', t: 1, x: 160, y: 200 },
  { label: 'dol t=3 (czerwony)', t: 3, x: 160, y: 200 },
  { label: 'dol t=6 (zolty)', t: 6, x: 160, y: 200 },
];

for (const p of probes) {
  const rgb = sample(p.t, p.x, p.y);
  console.log(`${p.label}: rgb(${rgb.join(',')})`);
}
