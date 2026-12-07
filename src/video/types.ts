/**
 * Wspólne typy dla edytora wideo "Studio Video" (klon 123apps, client-side).
 *
 * Wszystko żyje w przeglądarce — żaden plik nie opuszcza maszyny użytkownika.
 */

/** Zakres wyboru czasu (trim) w sekundach. */
export interface TrimRange {
  start: number;
  end: number;
}

/** Prostokąt kadrowania w pikselach „logicznych" obszaru roboczego. */
export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Stosunek boków (aspect ratio) — preset z UI. */
export type AspectPresetId = 'free' | '16:9' | '9:16' | '1:1' | '4:5' | '4:3';

export interface AspectPreset {
  id: AspectPresetId;
  label: string;
  /** null = dowolny. W przeciwnym razie w/h. */
  ratio: { w: number; h: number } | null;
  hint: string;
}

export const ASPECT_PRESETS: AspectPreset[] = [
  { id: 'free', label: 'Dowolny', ratio: null, hint: 'Freeform' },
  { id: '16:9', label: '16:9', ratio: { w: 16, h: 9 }, hint: 'YouTube' },
  { id: '9:16', label: '9:16', ratio: { w: 9, h: 16 }, hint: 'TikTok / Reels' },
  { id: '1:1', label: '1:1', ratio: { w: 1, h: 1 }, hint: 'Instagram' },
  { id: '4:5', label: '4:5', ratio: { w: 4, h: 5 }, hint: 'Instagram' },
  { id: '4:3', label: '4:3', ratio: { w: 4, h: 3 }, hint: 'Klasyczny' },
];

/** Tryb dopasowania obrazu do docelowej rozdzielczości. */
export type FitMode = 'crop' | 'fit';

/** Format wyjściowy. */
export type OutputFormat = 'mp4' | 'webm';

/** Poziom jakości eksportu. */
export type QualityId = 'low' | 'medium' | 'high' | 'original';

export interface QualityPreset {
  id: QualityId;
  label: string;
  /** Współczynnik zastosowany do źródłowego bitrate'u (0 = zachowaj oryginał). */
  bitrateFactor: number;
  hint: string;
}

export const QUALITY_PRESETS: QualityPreset[] = [
  { id: 'low', label: 'Niska', bitrateFactor: 0.35, hint: 'Mały plik' },
  { id: 'medium', label: 'Średnia', bitrateFactor: 0.65, hint: 'Zbalansowana' },
  { id: 'high', label: 'Wysoka', bitrateFactor: 1.0, hint: 'Wysoka jakość' },
  { id: 'original', label: 'Oryginalna', bitrateFactor: 1.4, hint: 'Bez strat / największy' },
];

/** Docelowa rozdzielczość. */
export type ResolutionId = 'custom' | '2160p' | '1440p' | '1080p' | '720p' | '480p' | '360p';

export interface ResolutionPreset {
  id: ResolutionId;
  label: string;
  /** Wysokość w pikselach (null dla 'custom' → z cropa). */
  height: number | null;
}

export const RESOLUTION_PRESETS: ResolutionPreset[] = [
  { id: 'custom', label: 'Własna (z kadrowania)', height: null },
  { id: '2160p', label: '2160p (4K UHD)', height: 2160 },
  { id: '1440p', label: '1440p (2K QHD)', height: 1440 },
  { id: '1080p', label: '1080p (Full HD)', height: 1080 },
  { id: '720p', label: '720p (HD)', height: 720 },
  { id: '480p', label: '480p (SD)', height: 480 },
  { id: '360p', label: '360p', height: 360 },
];

/** Filtry/efekty — wartości suwaków. */
export interface FilterValues {
  brightness: number; // 0..200, 100 = brak
  contrast: number; // 0..200, 100 = brak
  saturate: number; // 0..300, 100 = brak
  blur: number; // 0..20 px
  sepia: number; // 0..100
  grayscale: number; // 0..100
  hueRotate: number; // -180..180
}

export const DEFAULT_FILTERS: FilterValues = {
  brightness: 100,
  contrast: 100,
  saturate: 100,
  blur: 0,
  sepia: 0,
  grayscale: 0,
  hueRotate: 0,
};

export type FilterPresetId =
  | 'none'
  | 'cinematic'
  | 'vintage'
  | 'bw'
  | 'vivid'
  | 'cool'
  | 'warm';

export const FILTER_PRESETS: Record<FilterPresetId, { label: string; value: Partial<FilterValues> }> = {
  none: { label: 'Brak', value: {} },
  cinematic: {
    label: 'Kino',
    value: { brightness: 102, contrast: 122, saturate: 108, blur: 0 },
  },
  vintage: {
    label: 'Vintage',
    value: { brightness: 108, contrast: 90, saturate: 78, sepia: 40, blur: 0 },
  },
  bw: { label: 'Czarno-biały', value: { grayscale: 100, contrast: 110, brightness: 104 } },
  vivid: {
    label: 'Żywe kolory',
    value: { saturate: 160, contrast: 110, brightness: 102 },
  },
  cool: {
    label: 'Zimny',
    value: { saturate: 100, hueRotate: 14, brightness: 102, contrast: 102 },
  },
  warm: {
    label: 'Ciepły',
    value: { saturate: 112, hueRotate: -14, brightness: 104, contrast: 100 },
  },
};

/** Konfiguracja upscalingu AI. */
export interface UpscaleConfig {
  enabled: boolean;
  /** Mnożnik rozdzielczości (1, 2, 4). */
  scale: 1 | 2 | 4;
  /** Nazwa dostawcy/provid. 'resampler' = wbudowany lanczos + wyostrzanie. */
  provider: string;
  /** Opcjonalna ścieżka do ładowanego modelu WASM (np. Real-ESRGAN). */
  modelUrl: string;
  /** Dodatkowy wyostrzający Unsharp Mask po upscalu (0..100). */
  sharpen: number;
}

export const DEFAULT_UPSCALE: UpscaleConfig = {
  enabled: false,
  scale: 2,
  provider: 'resampler',
  modelUrl: '',
  sharpen: 30,
};

/** Pełna konfiguracja eksportu. */
export interface ExportSettings {
  format: OutputFormat;
  quality: QualityId;
  resolution: ResolutionId;
  customWidth: number;
  customHeight: number;
  keepAspect: boolean;
  fitMode: FitMode;
  /** Kolor tła letterboxu (dla fitMode = 'fit'). */
  bgColor: string;
  fps: number;
  upscale: UpscaleConfig;
}

/** Metadane źródłowego wideo. */
export interface SourceInfo {
  name: string;
  sizeBytes: number;
  width: number;
  height: number;
  durationSec: number;
  hasAudio: boolean;
  url: string;
  type: string;
}

/** Metadane obrazu źródłowego (tryb image → wideo). */
export interface ImageSourceInfo {
  name: string;
  sizeBytes: number;
  width: number;
  height: number;
  url: string;
  type: string;
}