/**
 * Orkiestrator eksportu:
 *  1) Nagrywa WebM przez MediaRecorder (recorder.ts) — zawsze poprawny obraz+audio.
 *  2) Zawsze konwertuje go przez ffmpeg.wasm do MP4 (H.264 + AAC).
 *  3) Format `webm` jest ignorowany: aplikacja zapisuje WYLACZNIE pliki .mp4
 *     (zgodne z TikTok / Reels / Shorts / Windows / telefonami).
 */
import { renderVideo, type ExportProgress, type RenderVideoInput } from './recorder';
import { loadFfmpeg, resetFfmpeg } from './ffmpeg';
import { transcodeWebmToMp4 } from './ffmpegExport';
import type { OutputFormat } from './types';

/**
 * Konwersja WebM -> MP4 po stronie serwera (natywny FFmpeg).
 *
 * To AWARYJNA, ale pewna sciezka: gdy ffmpeg.wasm w przegladarce nie wystartuje
 * (modułowe workery bez importScripts) albo zabraknie mu pamieci (dlugie klipy,
 * 1080x1920), plik MP4 nie powstawal i nie bylo czego pobrac. Serwer robi ten
 * sam transkod natywnym FFmpeg i oddaje gotowy plik do pobrania.
 */
async function convertOnServer(
  webm: Blob,
  filename: string,
  onProgress: (p: ExportProgress) => void
): Promise<Blob> {
  onProgress({ phase: 'encode', percent: 96, message: 'Konwersja do MP4 na serwerze (FFmpeg)...' });
  const res = await fetch(`/api/convert/webm-to-mp4?name=${encodeURIComponent(filename)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: webm,
  });
  type ConvertOk = { url?: string; id?: string; error?: string };
  let info: ConvertOk = {};
  try {
    info = (await res.json()) as ConvertOk;
  } catch {
    /* nie-JSON (np. 413/HTML) */
  }
  if (!res.ok || !info.url) {
    throw new Error(info.error || `Serwer nie utworzyl MP4 (HTTP ${res.status}).`);
  }
  const fileRes = await fetch(info.url);
  if (!fileRes.ok) throw new Error(`Nie mozna pobrac MP4 z serwera (HTTP ${fileRes.status}).`);
  const bytes = await fileRes.arrayBuffer();
  if (bytes.byteLength < 1000) throw new Error('Serwer zwrocil pusty plik MP4.');
  onProgress({ phase: 'done', percent: 100, message: 'Gotowe (MP4).' });
  return new Blob([bytes], { type: 'video/mp4' });
}

/**
 * Detekcja sciezki audio w nagraniu WebM: szukamy identyfikatora kodeka audio
 * (Opus = "A_OPUS", Vorbis = "A_VORBIS") w naglowku pliku. Nagranie bez audio
 * tych bajtow nie zawiera — wtedy przy konwersji dokladamy cicha sciezke.
 */
async function webmHasAudio(webm: Blob): Promise<boolean> {
  try {
    const head = new Uint8Array(await webm.slice(0, Math.min(webm.size, 64 * 1024)).arrayBuffer());
    const text = new TextDecoder('latin1').decode(head);
    return text.includes('A_OPUS') || text.includes('A_VORBIS');
  } catch {
    return true; // nie blokuj eksportu, gdy nie da sie sprawdzic naglowka
  }
}

export interface ExportHandle2 {
  cancel(): void;
  readonly done: Promise<Blob | null>;
}

export interface ExportVideoInput extends Omit<RenderVideoInput, 'onProgress'> {
  /** Docelowy format (mp4 = transkod; webm = jak nagrane). */
  format: OutputFormat;
  onProgress: (p: ExportProgress) => void;
}

/**
 * Eksportuje wideo: nagrywa WebM, a nastepnie ZAWSZE konwertuje do MP4 (H.264).
 * Zwraca Blob video/mp4 albo rzuca blad, gdy MP4 nie da sie wytworzyc
 * (lepiej pokazac blad niz zapisac plik WebM pod inna nazwa).
 */
export function exportVideo(input: ExportVideoInput): ExportHandle2 {
  let cancelled = false;

  // Nagrywamy w WebM (najbardziej niezawodny pojemnik MediaRecorder), potem transkod.
  const recordedSettings = { ...input.settings, format: 'webm' as OutputFormat };

  const handle = renderVideo({
    ...input,
    settings: recordedSettings,
    onProgress: (p: ExportProgress) => input.onProgress(p),
  });

  const done = handle.done.then(async (webm) => {
    if (!webm) return null;
    if (cancelled) return null;

    const toMp4 = async (attempt: number): Promise<Blob | null> => {
      input.onProgress({
        phase: 'encode',
        percent: 96,
        message: attempt === 0 ? 'Ladowanie silnika MP4 (ffmpeg.wasm)...' : 'Ponowne ladowanie silnika...',
      });
      // Po nieudanej probie worker ffmpeg mogl zostac w stanie 'zajety'/'padniety'
      // (limity RAM WASM) — kolejne wywolanie wisialo lub zwracalo null, przez co
      // MP4 nie dalo sie pobrac. Przed ponowieniem zamykamy go i ladujemy od nowa.
      if (attempt > 0) resetFfmpeg();
      const ff = await loadFfmpeg();
      if (cancelled) return null;
      if (!ff) {
        throw new Error(
          'Nie udalo sie zaladowac silnika ffmpeg.wasm, ktory tworzy plik MP4. ' +
            'Sprawdz polaczenie z internetem i odswiez strone.'
        );
      }
      try {
        input.onProgress({
          phase: 'encode',
          percent: 97,
          message: attempt === 0 ? 'Konwersja do MP4 (H.264)...' : 'Ponowna konwersja do MP4...',
        });
        return await transcodeWebmToMp4(ff, webm, {
          quality: input.settings.quality,
          // Audio dokladane, gdy nagranie go nie ma (MP4 bez audio bywa odrzucany).
          hasAudio: await webmHasAudio(webm),
        });
      } catch (err) {
        if (attempt === 0 && !cancelled) {
          // Jedna ponowna proba na CZYSTYM workerze — ffmpeg potrafi sie
          // zadlawic pierwszym startem FS albo limitem czasu.
          return toMp4(1);
        }
        throw err;
      }
    };

    const mp4 = await toMp4(0).catch(async () => {
      // Przegladarkowy WASM zawiodl (start / pamiec / timeout) -> serwer.
      return convertOnServer(webm, 'studio_video.mp4', input.onProgress);
    });
    if (!mp4) return null;
    if (!mp4.type.includes('mp4')) {
      throw new Error('Konwersja zwrocila plik, ktory nie jest MP4.');
    }
    input.onProgress({ phase: 'done', percent: 100, message: 'Gotowe (MP4).' });
    return mp4;
  });

  const cancel = () => {
    cancelled = true;
    handle.cancel();
  };

  return { cancel, done };
}
