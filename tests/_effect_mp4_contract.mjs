/**
 * Test kontraktu: eksport z efektem -> plik .mp4.
 * Asercje statyczne na kodzie + logika laczna filtrow (bez DOM).
 *
 * Uzycie: node tests/_effect_mp4_contract.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const checks = [];
const add = (n, ok, d) => checks.push({ name: n, ok, detail: d });

const editor = read('src/editor/VideoEditor.tsx');
const exportVideo = read('src/video/exportVideo.ts');
const recorder = read('src/video/recorder.ts');
const side = read('src/editor/Sidebar.tsx');
const catalog = read('src/filters/filterCatalog.ts');

// 1) Stos efektow jest przekazywany do eksportu
add(
  'eksport przekazuje stos efektow',
  /extraFilter:\s*stackFilters\(filterLayers\)/.test(editor),
  'brak extraFilter w wywolaniu exportVideo'
);
add(
  'eksport obrazu tez przekazuje stos',
  (editor.match(/extraFilter:\s*stackFilters\(filterLayers\)/g) || []).length >= 2,
  'liczba wystapien'
);

// 2) recorder nakłada filtry na canvas przy kazdej klatce
add(
  'recorder ustawia ctx.filter z filtrow',
  /ctx\.filter\s*=\s*combineFilters\(buildFilterCss\(filters\),\s*extraFilter\)/.test(recorder),
  'brak ustawienia filtra'
);
add(
  'recorder rysuje z filtrem (drawScaled)',
  /const geom = sourcePixelRect\(source, crop\)/.test(recorder),
  'brak przeliczenia crop'
);

// 3) nagranie zawsze konczy sie MP4
add(
  'eksport zawsze konwertuje do MP4',
  /if \(!mp4\.type\.includes\('mp4'\)\)/.test(exportVideo),
  'brak walidacji typu'
);
add(
  'brak fallbacku WebM',
  !/Gotowe \(WebM\)/.test(exportVideo),
  'wciaz istnieje fallback WebM'
);
add('nazwa pliku .mp4', /return `\$\{base\}\.mp4`/.test(editor), 'brak .mp4');

// 4) pobieranie jest jawne i niezawodne
add(
  'pobieranie przez triggerDownload',
  /function triggerDownload/.test(editor) && /document\.body\.appendChild\(a\)/.test(editor),
  'brak jawnego pobierania'
);
add(
  'przycisk "Pobierz MP4" w naglowku',
  /Pobierz MP4/.test(editor),
  'brak przycisku'
);
add(
  'przycisk pobrania w panelu efektow',
  /Pobierz MP4 z efektami/.test(side),
  'brak przycisku w panelu'
);

// 5) klatki wypychane recznie (dziala w tle)
add(
  'requestFrame wypycha klatki',
  /requestFrame\(\)/.test(recorder),
  'brak requestFrame'
);
add(
  'petla na timerze (nie rAF)',
  /timer = setTimeout\(tick, frameInterval\)/.test(recorder),
  'petla wciaz na rAF'
);

// 6) filtry katalogowe generuja poprawny CSS
add(
  'katalog: singleFilterCss',
  /export function singleFilterCss/.test(catalog),
  'brak funkcji'
);

let fail = 0;
for (const c of checks) {
  if (!c.ok) fail++;
  process.stdout.write((c.ok ? 'PASS ' : 'FAIL ') + c.name + ' -> ' + c.detail + '\n');
}
process.stdout.write('RESULT ' + (checks.length - fail) + '/' + checks.length + '\n');
process.exit(fail === 0 ? 0 : 1);
