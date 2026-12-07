import type { FilterValues } from './types';

/**
 * Buduje string filter CSS z wartości slajderów efektów.
 * Używany BOTH na podglądzie `<video>` (CSS filter) jak i na canvasie
 * podczas renderowania (ctx.filter). W ten sposób podgląd == eksport.
 */
export function buildFilterCss(f: FilterValues): string {
  const parts: string[] = [];
  if (f.brightness !== 100) parts.push(`brightness(${f.brightness}%)`);
  if (f.contrast !== 100) parts.push(`contrast(${f.contrast}%)`);
  if (f.saturate !== 100) parts.push(`saturate(${f.saturate}%)`);
  if (f.sepia !== 0) parts.push(`sepia(${f.sepia}%)`);
  if (f.grayscale !== 0) parts.push(`grayscale(${f.grayscale}%)`);
  if (f.hueRotate !== 0) parts.push(`hue-rotate(${f.hueRotate}deg)`);
  if (f.blur !== 0) parts.push(`blur(${f.blur}px)`);
  return parts.length ? parts.join(' ') : 'none';
}

/**
 * Sprawdza, czy na filtrze NIE ma efektów wymagających przetworzenia canvasem.
 * blur jest specjalnym przypadkiem — aplikowany tylko na canvasie (nie na CSS
 * podglądu wideo), bo `ctx.filter` obsługuje blur natywnie.
 */
export function hasPixelEffects(f: FilterValues): boolean {
  return (
    f.brightness !== 100 ||
    f.contrast !== 100 ||
    f.saturate !== 100 ||
    f.sepia !== 0 ||
    f.grayscale !== 0 ||
    f.hueRotate !== 0
  );
}

/** Wszystkie suwaki efektów — do dynamicznego generowania UI. */
export const FILTER_SLIDERS: Array<{
  key: keyof FilterValues;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
}> = [
  { key: 'brightness', label: 'Jasność', min: 0, max: 200, step: 1, unit: '%' },
  { key: 'contrast', label: 'Kontrast', min: 0, max: 200, step: 1, unit: '%' },
  { key: 'saturate', label: 'Nasycenie', min: 0, max: 300, step: 1, unit: '%' },
  { key: 'blur', label: 'Rozmycie', min: 0, max: 20, step: 0.5, unit: 'px' },
  { key: 'sepia', label: 'Sepia', min: 0, max: 100, step: 1, unit: '%' },
  { key: 'grayscale', label: 'Skala szarości', min: 0, max: 100, step: 1, unit: '%' },
  { key: 'hueRotate', label: 'Odcień', min: -180, max: 180, step: 1, unit: '°' },
];

/** Formatuje czas mm:ss.d */
export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const d = Math.floor((sec % 1) * 10);
  return `${m}:${s.toString().padStart(2, '0')}.${d}`;
}