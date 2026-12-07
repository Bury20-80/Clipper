/**
 * Sprawdza, ze CSS `filter` ze stosu efektow REALNIE zmienia obraz.
 * Renderuje probe kolorow przez mock canvasu z wlasna implementacja filtrow
 * (mnozniki CSS) i porownuje z brakiem efektu.
 *
 * Uzycie: node tests/_effects_visual.mjs
 */
const checks = [];
const add = (n, ok, d) => checks.push({ name: n, ok, detail: d });

const { stackFilters, singleFilterCss } = await import('../src/filters/filterCatalog.ts');
const { buildFilterCss } = await import('../src/video/effects.ts');

/**
 * Minimalny emulator CSS filter: parsuje funkcje z stringa i nakłada je na RGB.
 * Odwzorowuje semantyke przegladarki dla: grayscale, sepia, brightness,
 * contrast, saturate, invert (hue-rotate/blur pomijamy swiadomie).
 */
function applyCssFilter(rgb, css) {
  let [r, g, b] = rgb;
  const fns = css.match(/([a-z-]+)\(([^)]+)\)/g) || [];
  for (const fn of fns) {
    const name = fn.slice(0, fn.indexOf('('));
    const raw = fn.slice(fn.indexOf('(') + 1, -1).trim();
    const num = parseFloat(raw);
    if (name === 'grayscale') {
      const t = raw.endsWith('%') ? num / 100 : num;
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = r + (y - r) * t; g = g + (y - g) * t; b = b + (y - b) * t;
    } else if (name === 'sepia') {
      const t = raw.endsWith('%') ? num / 100 : num;
      const nr = 0.393 * r + 0.769 * g + 0.189 * b;
      const ng = 0.349 * r + 0.686 * g + 0.168 * b;
      const nb = 0.272 * r + 0.534 * g + 0.131 * b;
      r = r + (nr - r) * t; g = g + (ng - g) * t; b = b + (nb - b) * t;
    } else if (name === 'brightness') {
      const t = raw.endsWith('%') ? num / 100 : num;
      r *= t; g *= t; b *= t;
    } else if (name === 'contrast') {
      const t = raw.endsWith('%') ? num / 100 : num;
      r = (r - 128) * t + 128; g = (g - 128) * t + 128; b = (b - 128) * t + 128;
    } else if (name === 'saturate') {
      const t = raw.endsWith('%') ? num / 100 : num;
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = y + (r - y) * t; g = g === y ? g : y + (g - y) * t; b = y + (b - y) * t;
    } else if (name === 'invert') {
      const t = raw.endsWith('%') ? num / 100 : num;
      r = r + (255 - 2 * r) * t;
      g = g + (255 - 2 * g) * t;
      b = b + (255 - 2 * b) * t;
    }
  }
  const cl = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return [cl(r), cl(g), cl(b)];
}

const RED = [220, 40, 40];
const none = 'none';

// 1) Filtr "bw" (grayscale) musi zrobic z czerwieni szary.
const bwCss = stackFilters([{ id: 'bw', intensity: 100 }]);
const bw = applyCssFilter(RED, bwCss);
add('bw: kanaly R=G=B (szary)', bw[0] === bw[1] && bw[1] === bw[2], JSON.stringify(bw));
add('bw: czerwien pociemniala', bw[0] < RED[0], `${bw[0]} < ${RED[0]}`);

// 2) Filtr bez efektu nie zmienia piksela.
const noneCss = stackFilters([{ id: 'none', intensity: 100 }]);
const same = applyCssFilter(RED, noneCss);
add('none: brak zmian', noneCss === 'none' && same[0] === RED[0], `${noneCss} -> ${JSON.stringify(same)}`);

// 3) Intensywnosc 50% grayscale = polowa drogi do szarosci.
const halfCss = stackFilters([{ id: 'bw', intensity: 50 }]);
const half = applyCssFilter(RED, halfCss);
const full = applyCssFilter(RED, bwCss);
add('bw 50%: miedzy oryginalem a pelnym bw', half[0] < RED[0] && half[0] > full[0], `${RED[0]} > ${half[0]} > ${full[0]}`);

// 4) Suwak jasnosci (150%) rozjasnia obraz.
const brightCss = buildFilterCss({ brightness: 150, contrast: 100, saturate: 100, blur: 0, sepia: 0, grayscale: 0, hueRotate: 0 });
const bright = applyCssFilter(RED, brightCss);
add('jasnosc 150%: rozjasnia', bright[1] > RED[1], `${RED[1]} -> ${bright[1]}`);

// 5) Suwaki + stos razem: najpierw grayscale, potem rozjasnienie (kolejnosc jak w CSS).
const combined = (buildFilterCss({ brightness: 150, contrast: 100, saturate: 100, blur: 0, sepia: 0, grayscale: 0, hueRotate: 0 }) + ' ' + bwCss).trim();
const comb = applyCssFilter(RED, combined);
add('suwaki+stos: szary i jasniejszy', comb[0] === comb[1] && comb[1] > bw[1], JSON.stringify(comb));

// 6) Inwersja odwraca kanaly: R maleje, G rosnie.
const invCss = singleFilterCss('invert');
const inv = applyCssFilter(RED, invCss);
add('invert: odwraca kanaly (R w dol, G w gore)', inv[0] < RED[0] && inv[1] > RED[1], `${RED} -> ${JSON.stringify(inv)}`);

// 7) Kazdy filtr z katalogu daje NIEEMPTY, poprawny CSS.
const { FILTER_CATALOG } = await import('../src/filters/filterCatalog.ts');
const bad = FILTER_CATALOG.filter((f) => {
  const c = singleFilterCss(f.id);
  return c !== 'none' && !/^[a-z-]+\(/.test(c);
});
add('katalog: wszystkie CSS poprawne', bad.length === 0, bad.map((f) => f.id).join(',') || 'ok');

let fail = 0;
for (const c of checks) {
  if (!c.ok) fail++;
  console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name + ' -> ' + c.detail);
}
console.log('RESULT ' + (checks.length - fail) + '/' + checks.length);
process.exit(fail === 0 ? 0 : 1);
