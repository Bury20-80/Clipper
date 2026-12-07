/**
 * Silnik eksportu wideo po stronie przegladarki.
 *
 * Uzywa HTMLCanvasElement.captureStream() + MediaRecorder API —
 * w 100% klient, bez WASM i bez naglowkow COOP/COEP. To niezawodny
 * fallback (a zarazem glowny tryb) eksportu MP4/WebM.
 *
 * Strumien audio jest doklejany przez Web Audio API (MediaStreamAudioDestinationNode),
 * wiec finalny plik ma zarowno obraz (z efektami + kadrowaniem + upscalem)
 * jak i dzwiek.
 */
import type {
  CropRect,
  ExportSettings,
  FilterValues,
  TrimRange,
} from './types';
import { buildFilterCss } from './effects';
import { computeOutputBitrate, recordingMimeCandidates } from './estimation';
import type { OutputFormat } from './types';
import { runUpscaleSync } from './upscale';

export interface ExportProgress {
  phase: 'render' | 'encode' | 'done' | 'error' | 'cancel';
  /** 0..100 (dla 'render' realny czas; dla 'encode' postep napedu). */
  percent: number;
  message: string;
  /** Opcjonalna informacja (np. "zapisano WebM zamiast MP4"). */
  notice?: string;
}

export interface ExportHandle {
  /** Anuluje trwajace renderowanie. */
  cancel(): void;
  readonly done: Promise<Blob | null>;
}

/** Dostepnosc MediaRecorder z wybranym kodekiem. */
export function canEncode(mime: string): boolean {
  if (typeof MediaRecorder === 'undefined') return false;
  return MediaRecorder.isTypeSupported(mime);
}

/**
 * Wybiera pierwszy NAPRAWDE wspierany MIME do nagrywania dla danego formatu.
 * Dla 'mp4' sprawdza kandydatow H.264; jesli zaden nie jest wspierany (typowe
 * w Chrome), zwraca null -> wywolujacy powinien nagrac WebM i konwertowac.
 */
export function pickRecordingMime(format: OutputFormat): string | null {
  for (const m of recordingMimeCandidates(format)) {
    if (canEncode(m)) return m;
  }
  return null;
}

/** Wykrywa czy wideo ma dzwiek (na podstawie elementu). */
export function elementHasAudio(el: HTMLVideoElement): boolean {
  const anyEl = el as HTMLVideoElement & {
    mozHasAudio?: boolean;
    webkitAudioDecodedByteCount?: number;
    audioTracks?: ArrayLike<unknown>;
  };
  if (typeof anyEl.mozHasAudio === 'boolean') return anyEl.mozHasAudio;
  if (anyEl.webkitAudioDecodedByteCount && anyEl.webkitAudioDecodedByteCount > 0) return true;
  if (anyEl.audioTracks && anyEl.audioTracks.length > 0) return true;
  return false;
}

/** Pomocnicze: rysuje pojedyncza klatke z zrodla na canvas docelowy. */
export interface DrawFrameOptions {
  /** Region zrodla (w pikselach wideo) do wykadrowania. */
  crop: CropRect;
  /** Wymiary canvasu docelowego. */
  outW: number;
  outH: number;
  filters: FilterValues;
  fit: 'crop' | 'fit';
  bgColor: string;
  /** Mnoznik upscalu (1 = brak). Gdy >1 rysuje przez lanczos+wyostrzanie. */
  upscaleScale?: number;
  sharpen?: number;
  /** Dodatkowy filter CSS (stos warstw) dokladany po filtrach bazowych. */
  extraFilter?: string;
}

/**
 * Rysuje klatke z elementu wideo na canvasie z uwzglednieniem:
 * kadrowania, trybu dopasowania (crop/fit), koloru tla i filtrow (ctx.filter).
 * Gdy `upscaleScale > 1` najpierw rysuje wycinek 1:1 na kanwie tymczasowej,
 * potem skaluje lanczosem + wyostrza (AI-quality) i wklada w canvas.
 */
export function drawVideoFrame(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  opts: DrawFrameOptions
): void {
  const { crop, outW, outH, filters, fit, bgColor, upscaleScale = 1, sharpen = 0, extraFilter = '' } = opts;

  // Bez upscalu — szybka ścieżka bezpośrednia.
  if (upscaleScale <= 1) {
    drawScaled(ctx, source, { crop, outW, outH, filters, fit, bgColor, extraFilter });
    return;
  }

  // Z upscalem: rysuj wycinek w naturalnej rozdzielczosci na kanwie tymczasowej.
  const geom = sourcePixelRect(source, crop);
  const cw = Math.max(2, Math.round(geom.sw));
  const ch = Math.max(2, Math.round(geom.sh));
  const off = document.createElement('canvas');
  off.width = cw;
  off.height = ch;
  const octx = off.getContext('2d');
  if (!octx) {
    drawScaled(ctx, source, { crop, outW, outH, filters, fit, bgColor, extraFilter });
    return;
  }
  octx.filter = combineFilters(buildFilterCss(filters), extraFilter);
  octx.drawImage(source as CanvasImageSource, geom.sx, geom.sy, geom.sw, geom.sh, 0, 0, cw, ch);

  let imgData = octx.getImageData(0, 0, cw, ch);
  imgData = runUpscaleSync(imgData, upscaleScale, sharpen);

  // Wstaw do canvasu docelowego (przeskalowane do outW/outH, z letterboxem jesli trzeba).
  ctx.save();
  ctx.clearRect(0, 0, outW, outH);
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, outW, outH);
  if (fit === 'fit') {
    const scale = Math.min(outW / imgData.width, outH / imgData.height);
    const dw = imgData.width * scale;
    const dh = imgData.height * scale;
    ctx.drawImage(offscreenFromImageData(imgData), 0, 0, imgData.width, imgData.height, (outW - dw) / 2, (outH - dh) / 2, dw, dh);
  } else {
    ctx.drawImage(offscreenFromImageData(imgData), 0, 0, imgData.width, imgData.height, 0, 0, outW, outH);
  }
  ctx.restore();
}

/** Tworzy canvas z danego ImageData (do narysowania). */
function offscreenFromImageData(imgData: ImageData): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = imgData.width;
  c.height = imgData.height;
  const cx = c.getContext('2d');
  if (cx) cx.putImageData(imgData, 0, 0);
  return c;
}

/** Szybka ścieżka rysowania bez upscalu. */
function drawScaled(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  opts: { crop: CropRect; outW: number; outH: number; filters: FilterValues; fit: 'crop' | 'fit'; bgColor: string; extraFilter?: string }
): void {
  const { crop, outW, outH, filters, fit, bgColor, extraFilter = '' } = opts;
  ctx.save();
  ctx.clearRect(0, 0, outW, outH);
  // Kolor tla (widoczny przy trybie 'fit').
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, outW, outH);
  // Filtr canvasowy — identyczny z podgladem CSS.
  ctx.filter = combineFilters(buildFilterCss(filters), extraFilter);
  // Crop jest w PROPORCJACH (0..1), drawImage wymaga PIKSELI zrodla.
  const geom = sourcePixelRect(source, crop);
  let dx = 0;
  let dy = 0;
  let dw = outW;
  let dh = outH;
  if (fit === 'fit') {
    // Letterbox: zachowaj proporcje wycinka w obrebie canvasu.
    const scale = Math.min(outW / geom.sw, outH / geom.sh);
    dw = geom.sw * scale;
    dh = geom.sh * scale;
    dx = (outW - dw) / 2;
    dy = (outH - dh) / 2;
  }
  ctx.drawImage(source as CanvasImageSource, geom.sx, geom.sy, geom.sw, geom.sh, dx, dy, dw, dh);
  ctx.restore();
}

/**
 * Przelicza proporcjonalny crop (0..1) na piksele zrodla.
 * Bez tego drawImage dostawal ulamki (0..1 px) i wycinek byl pusty/1-pikselowy,
 * co dawalo czarny obraz w wyeksportowanym pliku.
 */
export function sourcePixelRect(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  crop: CropRect
): { sx: number; sy: number; sw: number; sh: number } {
  let width = 0;
  let height = 0;
  if (source instanceof HTMLVideoElement) {
    width = source.videoWidth;
    height = source.videoHeight;
  } else if (source instanceof HTMLImageElement) {
    width = source.naturalWidth;
    height = source.naturalHeight;
  } else {
    width = source.width;
    height = source.height;
  }
  if (!width || !height) {
    return { sx: 0, sy: 0, sw: 1, sh: 1 };
  }
  const sx = Math.max(0, Math.min(width - 1, crop.x * width));
  const sy = Math.max(0, Math.min(height - 1, crop.y * height));
  const sw = Math.max(1, Math.min(width - sx, crop.width * width));
  const sh = Math.max(1, Math.min(height - sy, crop.height * height));
  return { sx, sy, sw, sh };
}

export interface RenderVideoInput {
  /** Element wideo źródłowy (audio weźmiemy z niego). */
  videoEl: HTMLVideoElement;
  /** Zakres czasu do wycięcia (trim). */
  trim: TrimRange;
  /** Wymiary wyjściowe canvasu (po upscalu). */
  outW: number;
  outH: number;
  crop: CropRect;
  filters: FilterValues;
  settings: ExportSettings;
  onProgress: (p: ExportProgress) => void;
  /** Dodatkowy filter CSS (stos warstw) — opcjonalny. */
  extraFilter?: string;
  /**
   * Diagnostyka (testy e2e): zbiera szczegoly nagrywania do `globalThis.__E2E_PROBE__`
   * (typ MediaRecordera, liczba klatek, typy zdarzen). Bez wpływu na eksport.
   */
  diag?: boolean;
}

/** Laczy dwa stringi filter CSS w jeden (pomija 'none'). */
export function combineFilters(base: string, extra: string): string {
  const parts: string[] = [];
  if (base && base !== 'none') parts.push(base);
  if (extra && extra !== 'none') parts.push(extra);
  return parts.length ? parts.join(' ') : 'none';
}

/** Cache grafu Web Audio per element — createMediaElementSource wolno wolac
 *  tylko RAZ na element, inaczej rzuca InvalidStateError. */
const audioGraphCache = new WeakMap<
  HTMLMediaElement,
  { ctx: AudioContext; dest: MediaStreamAudioDestinationNode }
>();

/** Podpina strumień audio elementu wideo do wyjścia MediaRecordera.
 *  Uwaga: NIE podlaczamy do ctx.destination, wiec dzwiek nie leci z glosnikow,
 *  ale graf Web Audio go przetwarza (element NIE moze byc `muted`). */
function getAudioGraph(videoEl: HTMLVideoElement): {
  ctx: AudioContext;
  dest: MediaStreamAudioDestinationNode;
  created: boolean;
} {
  const existing = audioGraphCache.get(videoEl);
  if (existing) return { ctx: existing.ctx, dest: existing.dest, created: false };
  const ctx = new AudioContext();
  videoEl.muted = false;
  videoEl.volume = 0;
  const src = ctx.createMediaElementSource(videoEl);
  const dest = ctx.createMediaStreamDestination();
  src.connect(dest);
  audioGraphCache.set(videoEl, { ctx, dest });
  return { ctx, dest, created: true };
}

function waitForSeek(el: HTMLVideoElement): Promise<void> {
  return new Promise((res) => {
    if (el.readyState >= 2) {
      res();
      return;
    }
    const onSeeked = () => {
      el.removeEventListener('seeked', onSeeked);
      res();
    };
    el.addEventListener('seeked', onSeeked);
  });
}

/**
 * Główna funkcja eksportu: renderuje klatki na canvas, łączy ze strumieniem
 * audio (Web Audio) i koduje MediaRecorderem. Zwraca Promise<Blob>.
 */
export function renderVideo(input: RenderVideoInput): ExportHandle {
  const { videoEl, trim, outW, outH, crop, filters, settings, onProgress, extraFilter = '', diag = false } = input;
  /** @type {Record<string, unknown> | null} */
  const dbg: Record<string, unknown> | null = diag ? { events: [] as string[], chunks: 0 } : null;
  const dbgSet = (k: string, v: unknown) => {
    if (dbg) dbg[k] = v;
  };

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Canvas 2D niedostępny.');
  }

  let cancelled = false;
  let doneResolve!: (blob: Blob | null) => void;
  const done = new Promise<Blob | null>((res) => {
    doneResolve = res;
  });

  const cancel = () => {
    cancelled = true;
  };

  const fps = settings.fps > 0 ? settings.fps : 30;

  const run = async () => {
    try {
      // --- 1. Wybierz MIME do NAGRYWANIA ---
      // Probujemy wybrany format; jesli MP4 nie jest NAPRAWDE wspierany
      // (typowe w Chrome i zrodlo "uszkodzonych" plikow), nagrywamy WebM.
      const preferred = pickRecordingMime(settings.format);
      const fallbackMimeStr = recordingMimeCandidates('webm')[0];
      const useMime = preferred ?? fallbackMimeStr;

      // captureStream(0) = klatki wypychamy RECZNIE przez requestFrame().
      // Wariant z automatycznym taktowaniem (captureStream(fps)) potrafi nie
      // generowac klatek, gdy rysowanie odbywa sie w tle/wolniej niz takt —
      // wtedy nagranie wychodzi puste. Reczne wypychanie jest deterministyczne.
      const videoStream = canvas.captureStream(0);
      const videoTrack = videoStream.getVideoTracks()[0] as
        | (MediaStreamTrack & { requestFrame?: () => void })
        | undefined;
      /** Wypycha aktualna zawartosc canvasu jako klatke nagrania. */
      const pushFrame = () => {
        try {
          if (videoTrack && typeof videoTrack.requestFrame === 'function') {
            videoTrack.requestFrame();
          }
        } catch {
          /* starsze/przegladarki bez requestFrame — zostaje captureStream(fps) */
        }
      };
      let audioStream: MediaStream | null = null;
      try {
        if (elementHasAudio(videoEl)) {
          const res = getAudioGraph(videoEl);
          if (res.dest) audioStream = res.dest.stream;
        }
      } catch {
        audioStream = null;
      }

      const tracks: MediaStreamTrack[] = videoStream.getVideoTracks();
      if (audioStream) tracks.push(...audioStream.getAudioTracks());
      const combined = new MediaStream(tracks);

      const bitrate = computeOutputBitrate(settings, null);
      let rec: MediaRecorder;
      try {
        rec = new MediaRecorder(combined, {
          mimeType: useMime,
          videoBitsPerSecond: bitrate,
        });
      } catch {
        rec = new MediaRecorder(combined, { mimeType: fallbackMimeStr });
      }
      const actualMime = rec.mimeType || useMime;
      dbgSet('requestedMime', useMime);
      dbgSet('actualMime', actualMime);

      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
        if (dbg) {
          dbg.chunks = chunks.length;
          (dbg.events as string[]).push('data:' + e.data.size);
        }
      };
      const stopped = new Promise<void>((resv) => {
        rec.onstop = () => resv();
      });
      if (dbg) {
        rec.onstart = () => (dbg.events as string[]).push('start:' + rec.state);
        rec.onerror = (e) => (dbg.events as string[]).push('error:' + (e && e.error && e.error.name));
        rec.onpause = () => (dbg.events as string[]).push('pause');
      }

      // --- 2. Przenies wideo na poczatek trimu, ROZGRZEJ i URUCHOM odtwarzanie ---
      // WAZNE: elementu nie wyciszamy na stałe przy przechwytywaniu audio —
      // createMediaElementSource z `muted === true` daje cisze. Zamiast tego
      // ustawiamy volume 0 (graf Web Audio i tak nie trafia do glosnikow,
      // bo nie jest podlaczony do ctx.destination), zeby nie bylo slychac.
      videoEl.currentTime = trim.start;
      await waitForSeek(videoEl);
      if (audioStream) videoEl.volume = 0; // cisza w glosnikach, sygnal zostaje w grafie
      // Narysuj pierwsza klatke, zanim wystartujemy MediaRecorder.
      await new Promise<void>((r) => setTimeout(r, 60));
      drawVideoFrame(ctx, videoEl, {
        crop,
        outW,
        outH,
        filters,
        fit: settings.fitMode,
        bgColor: settings.bgColor,
        upscaleScale: settings.upscale.enabled ? settings.upscale.scale : 1,
        sharpen: settings.upscale.enabled ? settings.upscale.sharpen : 0,
        extraFilter,
      });

      // Uruchom odtwarzanie PRZED start() i poczekaj, az czas faktycznie ruszy
      // (inaczej rysujemy jedna zamrozona klatke -> "uszkodzony" plik).
      if (!videoEl.paused) videoEl.pause();
      try {
        await videoEl.play();
      } catch {
        /* brak gestu uzytkownika — zignoruj, i tak mamy klatke */
      }
      await new Promise<void>((resolve) => {
        const t0wait = performance.now();
        const tick = () => {
          if (videoEl.currentTime > trim.start + 0.001 || performance.now() - t0wait > 500) {
            resolve();
          } else {
            setTimeout(tick, 16);
          }
        };
        setTimeout(tick, 16);
      });

      rec.start(250);
      const t0 = performance.now();
      const startMs = trim.start * 1000;
      const endMs = trim.end * 1000;

      // Zatrzymanie: najpierw oddaj ostatni bufor, potem stop (unika ucietego pliku).
      const stopRecorder = (r: MediaRecorder) => {
        if (r.state === 'inactive') return;
        try {
          if (typeof r.requestData === 'function') r.requestData();
        } catch {
          /* ignore */
        }
        try {
          r.stop();
        } catch {
          /* ignore */
        }
      };

      // --- 3. Pętla renderowania: timer zamiast requestAnimationFrame ---
      // rAF jest wstrzymywany, gdy karta jest w tle (albo przez headless Chrome),
      // przez co canvas dostawal 1-2 klatki i plik wychodzil pusty/zamrozony.
      // Timer z krokiem 1000/fps dziala zawsze, a czas liczymy z zegara wideo.
      const upscaleScale = settings.upscale.enabled ? settings.upscale.scale : 1;
      const sharpen = settings.upscale.enabled ? settings.upscale.sharpen : 0;
      const frameOpts = {
        crop,
        outW,
        outH,
        filters,
        fit: settings.fitMode,
        bgColor: settings.bgColor,
        upscaleScale,
        sharpen,
        extraFilter,
      };
      const frameInterval = Math.max(8, Math.round(1000 / fps));
      let timer: ReturnType<typeof setTimeout> | null = null;
      let finished = false;
      let framesDrawn = 0;

      const finish = () => {
        if (finished) return;
        finished = true;
        if (timer !== null) clearTimeout(timer);
        timer = null;
        onProgress({ phase: 'render', percent: 100, message: 'Kodowanie...' });
        setTimeout(() => stopRecorder(rec), 120);
      };

      const tick = () => {
        timer = null;
        if (cancelled || finished) {
          stopRecorder(rec);
          return;
        }
        try {
          drawVideoFrame(ctx, videoEl, frameOpts);
          pushFrame();
          framesDrawn++;
        } catch {
          /* pojedyncza klatka nie moze przerwac eksportu */
        }
        const nowMs = performance.now();
        const virtualMs = startMs + (nowMs - t0);
        const atEnd = virtualMs >= endMs || videoEl.ended || videoEl.currentTime >= trim.end - 0.01;
        if (atEnd) {
          finish();
          return;
        }
        const pct = Math.min(99, ((virtualMs - startMs) / (endMs - startMs)) * 100);
        onProgress({ phase: 'render', percent: pct, message: `Renderowanie... ${pct.toFixed(0)}%` });
        timer = setTimeout(tick, frameInterval);
      };

      tick();
      // Zabezpieczenie: gdyby wideo nie ruszyło (polityka autoplay), konczymy
      // po uplywie realnego czasu trimu + 2 s, zeby nie zawiesic eksportu.
      const safetyMs = Math.max(1500, (trim.end - trim.start) * 1000 + 2000);
      const safety = setTimeout(() => finish(), safetyMs);

      await stopped;
      clearTimeout(safety);
      if (timer !== null) clearTimeout(timer);
      try {
        videoEl.pause();
        videoEl.volume = 1;
      } catch {
        /* ignore */
      }
      rec.stream.getTracks().forEach((t) => t.stop());

      if (cancelled) {
        onProgress({ phase: 'cancel', percent: 0, message: 'Anulowano.' });
        doneResolve(null);
      } else if (chunks.length === 0 || framesDrawn === 0) {
        if (dbg) {
          dbgSet('framesDrawn', framesDrawn);
          dbgSet('result', 'empty');
          (globalThis as unknown as { __E2E_PROBE__?: unknown }).__E2E_PROBE__ = dbg;
        }
        onProgress({
          phase: 'error',
          percent: 0,
          message:
            framesDrawn === 0
              ? 'Nie udalo sie narysowac zadnej klatki — wideo nie wystartowalo (kliknij play i sprobuj ponownie).'
              : 'Brak danych wideo (nagranie puste).',
        });
        doneResolve(null);
      } else {
      if (dbg) {
        dbgSet('framesDrawn', framesDrawn);
        dbgSet('result', 'ok');
        (globalThis as unknown as { __E2E_PROBE__?: unknown }).__E2E_PROBE__ = dbg;
      }
      const blob = new Blob(chunks, { type: actualMime });
        onProgress({ phase: 'done', percent: 100, message: `Gotowe! (${framesDrawn} klatek)` });
        doneResolve(blob);
      }
    } catch (err) {
      onProgress({
        phase: 'error',
        percent: 0,
        message: err instanceof Error ? err.message : 'Błąd eksportu.',
      });
      doneResolve(null);
    }
  };
  void run();

  return { cancel, done };
}