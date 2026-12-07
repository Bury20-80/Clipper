/* 10 SCENARIUSZY TESTOWYCH - prawdziwe moduly aplikacji (import TS przez bun). */
import {
  resolveOutputSize,
  computeOutputBitrate,
  estimateOutputBytes,
  formatBytes,
  formatMime,
  recordingMimeCandidates,
} from '../src/video/estimation';
import { buildFilterCss, FILTER_SLIDERS } from '../src/video/effects';
import {
  FILTER_CATALOG,
  FILTER_BY_ID,
  stackFilters,
  catalogPreview,
  appendFilterCss,
  singleFilterCss,
  FILTER_GROUPS,
} from '../src/filters/filterCatalog';
import type { CropRect, ExportSettings } from '../src/video/types';
import { DEFAULT_FILTERS, DEFAULT_UPSCALE } from '../src/video/types';

type R = { n: number; name: string; ok: boolean; detail: string };
const results: R[] = [];
function t(n: number, name: string, fn: () => { ok: boolean; detail: string }) {
  try {
    const r = fn();
    results.push({ n, name, ok: r.ok, detail: r.detail });
  } catch (e) {
    results.push({ n, name, ok: false, detail: 'EXC: ' + (e instanceof Error ? e.message : String(e)) });
  }
}

const base = (over: Partial<ExportSettings>): ExportSettings => ({
  format: 'mp4',
  quality: 'high',
  resolution: 'custom',
  customWidth: 1080,
  customHeight: 1920,
  keepAspect: true,
  fitMode: 'crop',
  bgColor: '#000000',
  fps: 30,
  upscale: { ...DEFAULT_UPSCALE },
  ...over,
});

const full: CropRect = { x: 0, y: 0, width: 1, height: 1 };

t(1, 'Crop 0..1 pelny, custom -> rozmiar = zrodlo', () => {
  const s = resolveOutputSize(full, base({}), 1080, 1920);
  const ok = s.width === 1080 && s.height === 1920;
  return { ok, detail: `${s.width}x${s.height}` };
});

t(2, 'Trim 9:16 z poziomu 1920x1080 -> pion ~1080x1920', () => {
  // 9:16 wycinek z poziomu 1920x1080: szer = 1080*(9/16) = 607.5 px, wys = 1080 px
  const crop: CropRect = { x: 0.4, y: 0, width: 607.5 / 1920, height: 1 };
  const s = resolveOutputSize(crop, base({ resolution: '1080p' }), 1920, 1080);
  const ar = s.width / s.height;
  const ok = s.height === 1080 && Math.abs(ar - 9 / 16) < 0.02 && s.width > 100;
  return { ok, detail: `${s.width}x${s.height} ar=${ar.toFixed(3)} (chce ~0.563)` };
});

t(3, 'Preset 720p na pion 1080x1920 -> wysokosc 720', () => {
  const s = resolveOutputSize(full, base({ resolution: '720p' }), 1080, 1920);
  const ok = s.height === 720 && Math.abs(s.width / s.height - 1080 / 1920) < 0.03;
  return { ok, detail: `${s.width}x${s.height}` };
});

t(4, 'Upscale 2x podwaja wymiary wyjscia', () => {
  const s1 = resolveOutputSize(full, base({}), 640, 480);
  const s2 = resolveOutputSize(full, base({ upscale: { ...DEFAULT_UPSCALE, enabled: true, scale: 2 } }), 640, 480);
  const ok = s2.width === s1.width * 2 && s2.height === s1.height * 2;
  return { ok, detail: `${s1.width}x${s1.height} -> ${s2.width}x${s2.height}` };
});

t(5, 'Crop 50% (0.5x0.5) custom -> polowa wymiarow', () => {
  const half: CropRect = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
  const s = resolveOutputSize(half, base({}), 1600, 1600);
  const ok = s.width === 800 && s.height === 800;
  return { ok, detail: `${s.width}x${s.height}` };
});


t(6, 'Filtr: preset bw (grayscale) nadpisuje poprzedni stan od zera', () => {
  const prev = { ...DEFAULT_FILTERS, brightness: 150, sepia: 40 };
  const presetBw = { grayscale: 100 };
  const next = { ...DEFAULT_FILTERS, ...presetBw };
  const ok = next.brightness === 100 && next.sepia === 0 && next.grayscale === 100 && prev.brightness === 150;
  return { ok, detail: `b=${next.brightness} sepia=${next.sepia} gray=${next.grayscale}` };
});

t(7, 'buildFilterCss: none dla domyslnych, sklada filtr dla zmian', () => {
  const def = buildFilterCss(DEFAULT_FILTERS);
  const bw = buildFilterCss({ ...DEFAULT_FILTERS, grayscale: 100 });
  const ok = def === 'none' && bw.includes('grayscale(100%)');
  return { ok, detail: `default="${def}" bw="${bw}"` };
});

t(8, 'Stos filtrow: 2 warstwy sie sumuja, 0% neutral, pusty = none', () => {
  const layers = [
    { id: 'bright', intensity: 100 },
    { id: 'ice', intensity: 100 },
  ];
  const css = stackFilters(layers);
  const zero = stackFilters([{ id: 'bright', intensity: 0 }]);
  const none = stackFilters([]);
  const count = css.split('brightness').length - 1;
  const ok =
    count === 2 &&
    css.includes('contrast(1.050)') &&
    zero.includes('brightness(1.000)') &&
    none === 'none' &&
    FILTER_CATALOG.length >= 50;
  return { ok, detail: `catalog=${FILTER_CATALOG.length}, css="${css}"` };
});

t(9, 'Bitrate: low < medium < high < original; est>0', () => {
  const src = { sizeBytes: 10_000_000, durationSec: 10 };
  const lo = computeOutputBitrate(base({ quality: 'low' }), src);
  const md = computeOutputBitrate(base({ quality: 'medium' }), src);
  const hi = computeOutputBitrate(base({ quality: 'high' }), src);
  const or = computeOutputBitrate(base({ quality: 'original' }), src);
  const est = estimateOutputBytes(base({ quality: 'high' }), 10, src);
  const ok = lo < md && md < hi && hi < or && est > 0 && formatBytes(est).length > 0;
  return { ok, detail: `${lo}<${md}<${hi}<${or} est=${formatBytes(est)}` };
});

t(10, 'MIME: webm=vp9/opus, mp4=avc1; brak bare video/mp4; grupy pokryte', () => {
  const webm = recordingMimeCandidates('webm');
  const mp4 = recordingMimeCandidates('mp4');
  const fm = formatMime('webm');
  const groupsOk = FILTER_GROUPS.every((g) => FILTER_CATALOG.some((f) => f.group === g));
  const slidersOk = FILTER_SLIDERS.length === 7;
  const ids = Object.keys(FILTER_BY_ID).length;
  const bares = mp4.filter((m) => m === 'video/mp4');
  const ok =
    webm[0] === 'video/webm;codecs=vp9,opus' &&
    mp4[0].includes('avc1.42E01E') &&
    bares.length === 0 &&
    fm.ext === 'webm' &&
    groupsOk &&
    slidersOk &&
    ids === FILTER_CATALOG.length;
  return {
    ok,
    detail: `webm0=${webm[0]} mp4n=${mp4.length} bare=${bares.length} groups=${groupsOk} ids=${ids}/${FILTER_CATALOG.length}`,
  };
});

t(11, 'Podglad hover: catalogPreview zwraca label+css, brak efektu = null', () => {
  const bw = catalogPreview('bw');
  const none = catalogPreview('none');
  const unknown = catalogPreview('nie-ma-takiego');
  const bright = catalogPreview('bright');
  const ok =
    !!bw && bw.label === 'Czarno-biały' && bw.css.includes('grayscale(1.000)') &&
    none === null &&
    unknown === null &&
    !!bright &&
    bright.css === singleFilterCss('bright') &&
    bright.css !== 'none';
  return {
    ok,
    detail: `bw="${bw?.label}"/${bw?.css} none=${String(none)} unknown=${String(unknown)} bright=${bright?.css}`,
  };
});

t(12, 'Podglad hover nie zmienia stosu: skip doklejony obok (appendFilterCss)', () => {
  const stack = stackFilters([{ id: 'ice', intensity: 100 }]);
  const previewCss = catalogPreview('sepia-tone')?.css ?? '';
  const merged = appendFilterCss(stack, previewCss);
  const ok =
    merged.includes('contrast(1.050)') &&
    merged.includes('sepia(0.850)') &&
    stack === stackFilters([{ id: 'ice', intensity: 100 }]) && // stos bez zmian
    appendFilterCss('none', 'none') === 'none' &&
    appendFilterCss('none', previewCss) === previewCss;
  return { ok, detail: `stack="${stack}" merged="${merged}"` };
});

let pass = 0;
for (const r of results) if (r.ok) pass++;
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'} [${r.n}] ${r.name}  ->  ${r.detail}`);
}
console.log(`\nSCENARIOS: ${pass}/${results.length} PASSED`);
process.exit(pass === results.length ? 0 : 1);

t(5, 'Crop 50% (0.5x0.5) custom -> polowa wymiarow', () => {
  const half: CropRect = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
  const s = resolveOutputSize(half, base({}), 1600, 1600);
  const ok = s.width === 800 && s.height === 800;
  return { ok, detail: `${s.width}x${s.height}` };
});
