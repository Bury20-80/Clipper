/**
 * Tryb "Obraz -> Wideo": tworzy wideo MP4/WebM z pojedynczego obrazu.
 * Domyslnie 5 sekund, z animacja Ken Burns (delikatny zoom) i opcjonalnymi
 * efektami + upscalem. Uzywa canvas.captureStream + MediaRecorder.
 */
import type { ExportProgress } from './recorder';
import type { ExportSettings, FilterValues } from './types';
import { buildFilterCss } from './effects';
import { computeOutputBitrate, recordingMimeCandidates } from './estimation';
import { runUpscaleSync } from './upscale';
import { pickRecordingMime, combineFilters } from './recorder';

export interface ImageToVideoInput {
  image: HTMLImageElement;
  /** Czas trwania w sekundach (domyslnie 5). */
  durationSec: number;
  outW: number;
  outH: number;
  filters: FilterValues;
  settings: ExportSettings;
  onProgress: (p: ExportProgress) => void;
  /** Dodatkowy filter CSS (stos warstw). */
  extraFilter?: string;
}

export interface ExportHandle {
  cancel(): void;
  readonly done: Promise<Blob | null>;
}

/**
 * Renderuje obraz na wideo z Ken Burns i efektami. Audio nie ma (czysty obraz).
 */
export function renderImageToVideo(input: ImageToVideoInput): ExportHandle {
  const { image, durationSec, outW, outH, filters, settings, onProgress, extraFilter = '' } = input;

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D niedostepny.');

  let cancelled = false;
  let doneResolve!: (blob: Blob | null) => void;
  const done = new Promise<Blob | null>((res) => {
    doneResolve = res;
  });
  const cancel = () => {
    cancelled = true;
  };

  const fps = settings.fps > 0 ? settings.fps : 30;
  const duration = Math.max(0.5, durationSec || 5);
  const endMs = duration * 1000;
  const upscaleScale = settings.upscale.enabled ? settings.upscale.scale : 1;
  const sharpen = settings.upscale.enabled ? settings.upscale.sharpen : 0;

  const drawUpscaled = (sx: number, sy: number, sw: number, sh: number) => {
    const off = document.createElement('canvas');
    off.width = Math.max(2, Math.round(sw));
    off.height = Math.max(2, Math.round(sh));
    const o2 = off.getContext('2d');
    if (!o2) return;
    o2.filter = combineFilters(buildFilterCss(filters), extraFilter);
    o2.drawImage(image, sx, sy, sw, sh, 0, 0, off.width, off.height);
    const data = runUpscaleSync(o2.getImageData(0, 0, off.width, off.height), upscaleScale, sharpen);
    const imgCanvas = document.createElement('canvas');
    imgCanvas.width = data.width;
    imgCanvas.height = data.height;
    const ic = imgCanvas.getContext('2d');
    if (ic) ic.putImageData(data, 0, 0);
    ctx.save();
    ctx.clearRect(0, 0, outW, outH);
    ctx.fillStyle = settings.bgColor;
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(imgCanvas, 0, 0, outW, outH);
    ctx.restore();
  };

  const drawFrame = (p: number) => {
    const zoom = 1 + 0.12 * p;
    const iw = image.naturalWidth || image.width;
    const ih = image.naturalHeight || image.height;
    const sw = iw / zoom;
    const sh = ih / zoom;
    const sx = (iw - sw) / 2;
    const sy = (ih - sh) / 2;
    if (upscaleScale > 1) {
      drawUpscaled(sx, sy, sw, sh);
      return;
    }
    ctx.save();
    ctx.clearRect(0, 0, outW, outH);
    ctx.fillStyle = settings.bgColor;
    ctx.fillRect(0, 0, outW, outH);
    ctx.filter = combineFilters(buildFilterCss(filters), extraFilter);
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, outW, outH);
    ctx.restore();
  };

  const run = async () => {
    try {
      const preferred = pickRecordingMime(settings.format);
      const useMime = preferred ?? recordingMimeCandidates('webm')[0];
      const stream = canvas.captureStream(fps);
      let rec: MediaRecorder;
      try {
        rec = new MediaRecorder(stream, {
          mimeType: useMime,
          videoBitsPerSecond: computeOutputBitrate(settings, null),
        });
      } catch {
        rec = new MediaRecorder(stream, { mimeType: recordingMimeCandidates('webm')[0] });
      }
      const actualMime = rec.mimeType || useMime;

      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      const stopped = new Promise<void>((res) => {
        rec.onstop = () => res();
      });

      // Narysuj pierwsza klatke PRZED start() — inaczej plik bywa pusty/uszkodzony.
      drawFrame(0);
      await new Promise<void>((r) => setTimeout(r, 60));
      rec.start(250);
      const t0 = performance.now();

      // Timer zamiast rAF — dziala takze, gdy karta jest w tle.
      const frameInterval = Math.max(8, Math.round(1000 / fps));
      let timer: ReturnType<typeof setTimeout> | null = null;
      const loop = () => {
        timer = null;
        if (cancelled) {
          if (rec.state !== 'inactive') rec.stop();
          return;
        }
        const el = performance.now() - t0;
        if (el >= endMs) {
          drawFrame(1);
          onProgress({ phase: 'render', percent: 100, message: 'Kodowanie...' });
          setTimeout(() => {
            if (rec.state === 'inactive') return;
            try {
              if (typeof rec.requestData === 'function') rec.requestData();
            } catch {
              /* ignore */
            }
            rec.stop();
          }, 120);
          return;
        }
        drawFrame(el / endMs);
        onProgress({
          phase: 'render',
          percent: Math.min(99, (el / endMs) * 100),
          message: 'Renderowanie obrazu...',
        });
        timer = setTimeout(loop, frameInterval);
      };
      loop();

      await stopped;
      if (timer !== null) clearTimeout(timer);
      stream.getTracks().forEach((t) => t.stop());
      if (cancelled) {
        onProgress({ phase: 'cancel', percent: 0, message: 'Anulowano.' });
        doneResolve(null);
      } else {
        const blob = new Blob(chunks, { type: actualMime });
        onProgress({ phase: 'done', percent: 100, message: 'Gotowe!' });
        doneResolve(blob);
      }
    } catch (err) {
      onProgress({
        phase: 'error',
        percent: 0,
        message: err instanceof Error ? err.message : 'Blad eksportu obrazu.',
      });
      doneResolve(null);
    }
  };
  void run();
  return { cancel, done };
}