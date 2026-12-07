import type { CropRect, ExportSettings, OutputFormat, QualityId } from './types';
import { QUALITY_PRESETS } from './types';

/** Przybliżony bitrate źródła (b/s) na podstawie rozmiaru i czasu. */
export function estimateSourceBitrate(sizeBytes: number, durationSec: number): number {
  if (durationSec <= 0) return 5_000_000;
  // Rzeczywiste bity = rozmiar * 8; bitrate wideo ≈ ~90% tego po odjęciu audio.
  return (sizeBytes * 8 * 0.9) / durationSec;
}

/** Stałe bitrate'y (b/s) używane gdy nie znamy źródła (np. tryb obraz→wideo). */
const VIDEO_BITRATE_BY_HEIGHT: Record<number, number> = {
  360: 900_000,
  480: 2_000_000,
  720: 5_000_000,
  1080: 8_000_000,
  1440: 16_000_000,
  2160: 40_000_000,
};

function heightOf(outHeight: number): number {
  const keys = Object.keys(VIDEO_BITRATE_BY_HEIGHT)
    .map(Number)
    .sort((a, b) => a - b);
  for (const h of keys) {
    if (outHeight <= h) return h;
  }
  return 2160;
}

/** Zwraca bitrate wyjściowy (b/s) dla danych ustawień eksportu. */
export function computeOutputBitrate(
  settings: ExportSettings,
  source: { sizeBytes: number; durationSec: number } | null
): number {
  const q = QUALITY_PRESETS.find((p) => p.id === settings.quality) ?? QUALITY_PRESETS[1];
  let base: number;
  if (source && source.durationSec > 0) {
    base = estimateSourceBitrate(source.sizeBytes, source.durationSec);
  } else {
    base = VIDEO_BITRATE_BY_HEIGHT[heightOf(settings.customHeight)] ?? 8_000_000;
  }
  // Mimo upscale skalę — zwiększ bitrate dla upscalu.
  const upscaleBoost = settings.upscale.enabled ? settings.upscale.scale : 1;
  return Math.round(base * q.bitrateFactor * Math.min(upscaleBoost, 2));
}

/** Szacowany rozmiar pliku wyjściowego w bajtach. */
export function estimateOutputBytes(
  settings: ExportSettings,
  durationSec: number,
  source: { sizeBytes: number; durationSec: number } | null
): number {
  const vBitrate = computeOutputBitrate(settings, source);
  const audioBitrate = 128_000; // ~128 kbps audio
  const total = vBitrate + audioBitrate;
  return Math.round((total * durationSec) / 8);
}

/** Human-readable rozmiar (KB/MB). */
export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Bitrate human-readable. */
export function formatBitrate(bps: number): string {
  return `${(bps / 1_000_000).toFixed(1)} Mbps`;
}

/**
 * Oblicza docelowe wymiary wyjscia z cropa i wybranych presetow rozdzielczosci.
 *
 * `crop` jest w PRZESTRZENI ZNORMALIZOWANEJ 0..1 (jak w UI / CropOverlay), a
 * `srcW`,`srcH` to rzeczywiste wymiary zrodla (piksele). Dzieki temu crop
 * przelicza sie na piksele poprawnie: cropPx = crop * src.
 */
export function resolveOutputSize(
  crop: CropRect,
  settings: ExportSettings,
  srcW: number,
  srcH: number
): { width: number; height: number } {
  const up = settings.upscale.enabled ? settings.upscale.scale : 1;
  const w0 = Math.max(1, srcW || 0);
  const h0 = Math.max(1, srcH || 0);
  // Wymiary wycinka w pikselach zrodla.
  const cropWpx = Math.max(2, Math.round(crop.width * w0));
  const cropHpx = Math.max(2, Math.round(crop.height * h0));

  const presetH = RES_PRESET_H[settings.resolution];
  if (presetH == null) {
    // custom: 1:1 piksele zrodlo->wyjscie, ale uwzglednij upscale.
    return {
      width: Math.round(cropWpx * up),
      height: Math.round(cropHpx * up),
    };
  }
  // Preset wysokosci: szerokosc zachowuje proporcje wycinka.
  const outW = Math.round((cropWpx / cropHpx) * presetH);
  return { width: Math.max(2, outW), height: presetH };
}

const RES_PRESET_H: Record<ExportSettings['resolution'], number | null> = {
  custom: null,
  '2160p': 2160,
  '1440p': 1440,
  '1080p': 1080,
  '720p': 720,
  '480p': 480,
  '360p': 360,
};

/** Format eksportu → MIME i rozszerzenie. */
export function formatMime(format: OutputFormat): { mime: string; ext: string } {
  return format === 'mp4'
    ? { mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' }
    : { mime: 'video/webm;codecs=vp9,opus', ext: 'webm' };
}

/**
 * Lista MIME do NAGRYWANIA przez MediaRecorder, w kolejnosci preferencji.
 *
 * Uwaga: MediaRecorder w Chrome czesto "udaje" wsparcie `video/mp4`
 * (isTypeSupported => true), ale z `canvas.captureStream()` daje USZKODZONY plik
 * (brak poprawnego indeksu H.264). Dlatego domyslnie NAGRYWAMY WebM (zawsze
 * poprawny), a MP4 robimy konwersja. Wariant bez codecs ('video/mp4') celowo
 * pomijamy, bo to glowne zrodlo uszkodzonych plikow.
 */
export function recordingMimeCandidates(format: OutputFormat): string[] {
  if (format === 'webm') {
    return [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
  }
  return [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4;codecs=h264',
  ];
}