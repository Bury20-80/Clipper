/**
 * Katalog 50 filtrow nakladanych warstwowo (stackowalnych) na wideo.
 * Kazdy filtr = zestaw prymitywow CSS `filter`. Nakladanie wielu warstw =
 * laczenie ich w jeden string CSS stosowany identycznie do podgladu i eksportu.
 */

export interface FilterCss {
  brightness?: number;
  contrast?: number;
  saturate?: number;
  hueRotate?: number;
  sepia?: number;
  grayscale?: number;
  invert?: number;
  blur?: number;
  opacity?: number;
}

export interface FilterDef {
  id: string;
  label: string;
  group: string;
  css: FilterCss;
}

/** Warstwa na stosie: id filtra + intensywnosc 0..100. */
export interface FilterLayer {
  id: string;
  intensity: number;
}

export const FILTER_GROUPS = ['Bazowe', 'Kolory', 'Retro', 'Mroz', 'Kreatywne'] as const;

export const FILTER_CATALOG: FilterDef[] = [
  // ---- Bazowe (10) ----
  { id: 'none', label: 'Brak', group: 'Bazowe', css: {} },
  { id: 'bright', label: 'Jasny', group: 'Bazowe', css: { brightness: 1.25 } },
  { id: 'dark', label: 'Ciemny', group: 'Bazowe', css: { brightness: 0.7 } },
  { id: 'contrast-hi', label: 'Kontrast +', group: 'Bazowe', css: { contrast: 1.6 } },
  { id: 'contrast-lo', label: 'Kontrast -', group: 'Bazowe', css: { contrast: 0.6 } },
  { id: 'punch', label: 'Punch', group: 'Bazowe', css: { contrast: 1.3, saturate: 1.3 } },
  { id: 'pure', label: 'Pure', group: 'Bazowe', css: { brightness: 1.1, contrast: 1.1, saturate: 1.1 } },
  { id: 'flat', label: 'Płaski', group: 'Bazowe', css: { contrast: 0.85, saturate: 0.9 } },
  { id: 'soft', label: 'Miękki', group: 'Bazowe', css: { brightness: 1.05, contrast: 0.95 } },
  { id: 'hdr', label: 'HDR', group: 'Bazowe', css: { contrast: 1.35, saturate: 1.2, brightness: 1.05 } },
  // ---- Kolory (10) ----
  { id: 'vivid', label: 'Żywe kolory', group: 'Kolory', css: { saturate: 1.6, contrast: 1.1 } },
  { id: 'muted', label: 'Stonowane', group: 'Kolory', css: { saturate: 0.65 } },
  { id: 'warm', label: 'Ciepły', group: 'Kolory', css: { sepia: 0.25, saturate: 1.15, brightness: 1.04 } },
  { id: 'cool', label: 'Zimny', group: 'Kolory', css: { hueRotate: 12, saturate: 1.05, brightness: 1.02 } },
  { id: 'teal', label: 'Teal', group: 'Kolory', css: { hueRotate: 18, saturate: 0.9, brightness: 0.98 } },
  { id: 'magenta', label: 'Magenta', group: 'Kolory', css: { hueRotate: -22, saturate: 1.3 } },
  { id: 'gold', label: 'Złoto', group: 'Kolory', css: { sepia: 0.35, saturate: 1.4, brightness: 1.06 } },
  { id: 'sepia-tone', label: 'Sepia', group: 'Kolory', css: { sepia: 0.85 } },
  { id: 'invert', label: 'Inwersja', group: 'Kolory', css: { invert: 1 } },
  { id: 'fade', label: 'Fade', group: 'Kolory', css: { brightness: 1.12, contrast: 0.8, saturate: 0.85 } },
  // ---- Retro (10) ----
  { id: 'vintage', label: 'Vintage', group: 'Retro', css: { sepia: 0.4, saturate: 0.78, brightness: 1.08, contrast: 0.9 } },
  { id: 'sepia-old', label: 'Sepia Old', group: 'Retro', css: { sepia: 1 } },
  { id: 'bw', label: 'Czarno-biały', group: 'Retro', css: { grayscale: 1 } },
  { id: 'bw-contrast', label: 'B&W Kontrast', group: 'Retro', css: { grayscale: 1, contrast: 1.3 } },
  { id: 'faded', label: 'Wyblakły', group: 'Retro', css: { sepia: 0.3, contrast: 0.85, brightness: 1.1 } },
  { id: 'brown', label: 'Brąz', group: 'Retro', css: { sepia: 0.6, brightness: 0.95, saturate: 0.9 } },
  { id: 'polaroid', label: 'Polaroid', group: 'Retro', css: { sepia: 0.15, contrast: 1.1, saturate: 1.05 } },
  { id: '70s', label: 'Lata 70.', group: 'Retro', css: { sepia: 0.5, hueRotate: -10, saturate: 1.2 } },
  { id: 'kodak', label: 'Kodak', group: 'Retro', css: { sepia: 0.2, saturate: 1.3, contrast: 1.05, brightness: 1.03 } },
  { id: 'lo-fi', label: 'Lo-Fi', group: 'Retro', css: { contrast: 1.2, saturate: 0.7, blur: 0.4 } },
  // ---- Mroz (10) ----
  { id: 'frost', label: 'Frost', group: 'Mroz', css: { brightness: 1.05, saturate: 0.85, hueRotate: 8 } },
  { id: 'ice', label: 'Lód', group: 'Mroz', css: { brightness: 1.1, contrast: 1.05, hueRotate: 15 } },
  { id: 'bluehour', label: 'Blue Hour', group: 'Mroz', css: { brightness: 0.92, saturate: 0.9, hueRotate: 20 } },
  { id: 'night', label: 'Noc', group: 'Mroz', css: { brightness: 0.6, contrast: 1.2, saturate: 0.8 } },
  { id: 'moonlight', label: 'Światło księżyca', group: 'Mroz', css: { brightness: 0.85, saturate: 0.6, hueRotate: 25 } },
  { id: 'steel', label: 'Stal', group: 'Mroz', css: { saturate: 0.5, contrast: 1.15, brightness: 1.02 } },
  { id: 'cyber', label: 'Cyber', group: 'Mroz', css: { hueRotate: 40, saturate: 1.4, contrast: 1.1 } },
  { id: 'arctic', label: 'Arktyka', group: 'Mroz', css: { brightness: 1.12, saturate: 0.75, hueRotate: 10 } },
  { id: 'abyss', label: 'Otchłań', group: 'Mroz', css: { brightness: 0.55, contrast: 1.3, saturate: 0.7 } },
  { id: 'chrome', label: 'Chrom', group: 'Mroz', css: { contrast: 1.25, saturate: 0.4, brightness: 1.06 } },
  // ---- Kreatywne (10) ----
  { id: 'neon', label: 'Neon', group: 'Kreatywne', css: { saturate: 2.2, contrast: 1.3, hueRotate: 15 } },
  { id: 'dream', label: 'Sen', group: 'Kreatywne', css: { blur: 1.5, brightness: 1.1, saturate: 1.2 } },
  { id: 'mist', label: 'Mgła', group: 'Kreatywne', css: { blur: 0.8, brightness: 1.08, contrast: 0.9 } },
  { id: 'dram', label: 'Dramat', group: 'Kreatywne', css: { contrast: 1.5, brightness: 0.95, saturate: 0.9 } },
  { id: 'noir', label: 'Noir', group: 'Kreatywne', css: { grayscale: 1, contrast: 1.4, brightness: 0.95 } },
  { id: 'techno', label: 'Techno', group: 'Kreatywne', css: { hueRotate: 60, saturate: 1.6, contrast: 1.1 } },
  { id: 'acid', label: 'Acid', group: 'Kreatywne', css: { hueRotate: -45, saturate: 1.8, brightness: 1.05 } },
  { id: 'ghost', label: 'Ghost', group: 'Kreatywne', css: { brightness: 1.18, contrast: 0.86, saturate: 0.7 } },
  { id: 'paper', label: 'Papier', group: 'Kreatywne', css: { sepia: 0.25, brightness: 1.08, contrast: 0.92 } },
  { id: 'glass', label: 'Szkło', group: 'Kreatywne', css: { brightness: 1.05, contrast: 1.08, saturate: 0.95 } },
  // ---- Kino (10) ----
  { id: 'cinema', label: 'Kino', group: 'Kino', css: { contrast: 1.22, saturate: 1.08, brightness: 1.02 } },
  { id: 'teal-orange', label: 'Teal & Orange', group: 'Kino', css: { hueRotate: -8, saturate: 1.25, contrast: 1.15 } },
  { id: 'blockbuster', label: 'Blockbuster', group: 'Kino', css: { contrast: 1.3, saturate: 1.15, brightness: 1.02 } },
  { id: 'indie', label: 'Indie', group: 'Kino', css: { contrast: 0.95, saturate: 0.85, brightness: 1.03 } },
  { id: 'horror', label: 'Horror', group: 'Kino', css: { contrast: 1.45, saturate: 0.6, brightness: 0.86 } },
  { id: 'noir-film', label: 'Film Noir', group: 'Kino', css: { grayscale: 1, contrast: 1.35 } },
  { id: 'sepia-cinema', label: 'Sepia Kino', group: 'Kino', css: { sepia: 0.3, contrast: 1.1 } },
  { id: 'golden', label: 'Golden', group: 'Kino', css: { sepia: 0.45, saturate: 1.3, brightness: 1.05 } },
  { id: 'retro-film', label: 'Retro Film', group: 'Kino', css: { sepia: 0.35, contrast: 1.2, brightness: 0.95 } },
];

/** Mapa id -> definicja filtra. */
export const FILTER_BY_ID: Record<string, FilterDef> = Object.fromEntries(
  FILTER_CATALOG.map((f) => [f.id, f])
);

/**
 * Łączy stos warstw w jeden string CSS `filter`.
 * Kolejność warstw ma znaczenie (jak nakładanie efektów).
 * intensywność 0..100 skaluje każdy prymityw ku neutralna (1 = neutralnie).
 */
export function stackFilters(layers: FilterLayer[]): string {
  const parts: string[] = [];
  for (const layer of layers) {
    const css = filterCssById(layer.id, layer.intensity);
    if (css !== 'none') parts.push(css);
  }
  return parts.length > 0 ? parts.join(' ') : 'none';
}

/**
 * CSS `filter` dla jednego filtra o danej intensywnosci (0..100).
 * Uzywane przez stos warstw ORAZ przez podglad efektu przy hoverze.
 */
export function filterCssById(id: string, intensity = 100): string {
  const def = FILTER_BY_ID[id];
  if (!def) return 'none';
  const t = Math.max(0, Math.min(1, intensity / 100));
  const c = def.css;
  const lerp = (v: number | undefined, neutral: number) => (v == null ? neutral : neutral + (v - neutral) * t);
  const parts: string[] = [];
  if (c.brightness != null) parts.push(`brightness(${lerp(c.brightness, 1).toFixed(3)})`);
  if (c.contrast != null) parts.push(`contrast(${lerp(c.contrast, 1).toFixed(3)})`);
  if (c.saturate != null) parts.push(`saturate(${lerp(c.saturate, 1).toFixed(3)})`);
  if (c.sepia != null) parts.push(`sepia(${(c.sepia * t).toFixed(3)})`);
  if (c.grayscale != null) parts.push(`grayscale(${(c.grayscale * t).toFixed(3)})`);
  if (c.invert != null) parts.push(`invert(${(c.invert * t).toFixed(3)})`);
  if (c.opacity != null) parts.push(`opacity(${lerp(c.opacity, 1).toFixed(3)})`);
  if (c.hueRotate != null) parts.push(`hue-rotate(${(c.hueRotate * t).toFixed(2)}deg)`);
  if (c.blur != null) parts.push(`blur(${(c.blur * t).toFixed(2)}px)`);
  return parts.length > 0 ? parts.join(' ') : 'none';
}

/** CSS `filter` pojedynczego filtra z pelna intensywnoscia (do podgladu hover). */
export function singleFilterCss(id: string): string {
  return filterCssById(id, 100);
}

/**
 * Podglad efektu pokazywany na odtwarzaczu PRZED dodaniem go do stosu.
 * `label` trafia na plakietke, `css` jest doklejany do aktualnych filtrow.
 */
export interface FilterPreview {
  label: string;
  css: string;
}

/** Buduje podglad filtra z katalogu (pelna intensywnosc). */
export function catalogPreview(id: string): FilterPreview | null {
  const def = FILTER_BY_ID[id];
  if (!def) return null;
  const css = singleFilterCss(id);
  if (css === 'none') return null;
  return { label: def.label, css };
}

/** Dokleja dodatkowy CSS `filter` do bazowego (pomija `none`). */
export function appendFilterCss(base: string, extra: string): string {
  const parts: string[] = [];
  if (base && base !== 'none') parts.push(base);
  if (extra && extra !== 'none') parts.push(extra);
  return parts.length > 0 ? parts.join(' ') : 'none';
}