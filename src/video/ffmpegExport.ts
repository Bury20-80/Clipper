/**
 * Transkodowanie WebM -> MP4 (H.264) przez ffmpeg.wasm.
 *
 * Dlaczego tak: MediaRecorder nagrywa poprawnie WebM (VP9/VP8 + Opus), a to
 * jedyny kontener, ktory przegladarki tworza niezawodnie. ffmpeg.wasm zamienia
 * go potem w PRAWDZIWY H.264 MP4 (libx264, yuv420p, faststart) — plik otwiera
 * kazdy odtwarzacz. Gdy WASM jest niedostepny, caller dostaje WebM bez zmian.
 */
import type { FfmpegClient } from './ffmpeg';

export interface TranscodeOptions {
  /** Jakosc: 'low' | 'medium' | 'high' | 'original' (mapowane na CRF). */
  quality: string;
  /** Czy zrodlo ma sciezke audio (wtedy kopiujemy AAC, inaczej dokladamy cisze). */
  hasAudio?: boolean;
  /** Postep 0..100. */
  onProgress?: (percent: number, message: string) => void;
}

/** CRF: mniejsze = lepsza jakosc. */
function crfOf(quality: string): string {
  switch (quality) {
    case 'low':
      return '32';
    case 'medium':
      return '26';
    case 'high':
      return '21';
    case 'original':
      return '18';
    default:
      return '23';
  }
}

/** Nazwy plikow w wirtualnym FS ffmpeg. */
const IN_NAME = 'input.webm';
const OUT_NAME = 'output.mp4';

/**
 * ffmpeg.wasm ma domyslny limit czasu 30 s — dluzsze klipy (1080x1920, kilka
 * sekund, ALBO dluzsze trimy) konczyly sie kodem != 0 i brakiem pliku MP4.
 * 10 minut w zupelnosci wystarcza, a nie zostawia procesu na wieki.
 */
const EXEC_TIMEOUT_MS = 10 * 60 * 1000;

/** Bezpieczne usuniecie pliku z FS ffmpeg (brak pliku nie moze przerwac eksportu). */
async function rmQuiet(ff: FfmpegClient, name: string): Promise<void> {
  try {
    await ff.deleteFile(name);
  } catch {
    /* ignore */
  }
}

/**
 * Sprawdza, czy bajty sa NAPRAWDE plikiem MP4: box `ftyp` na poczatku (moze byc
 * poprzedzony `free`/`skip`) oraz slad MP4 — marka kontenera (`isom`, `mp42`,
 * ...) lub identyfikator kodeka H.264 (`avc1`/`avc3`). WebM zaczyna sie od
 * naglowka EBML i zadnego z tych bajtow nie ma — dzieki temu nie zapiszemy
 * WebM-a pod nazwa `.mp4`.
 */
export function looksLikeMp4(bytes: Uint8Array): boolean {
  if (bytes.length < 1024) return false;
  let head = '';
  const limit = Math.min(bytes.length, 8192);
  for (let i = 0; i < limit; i++) head += String.fromCharCode(bytes[i]);
  if (head.indexOf('ftyp') < 0) return false;
  return ['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'avc3', 'moov'].some((tag) => head.indexOf(tag) >= 0);
}

/**
 * Zamienia blob WebM na MP4 (H.264 + AAC) uzywajac klienta ffmpeg.wasm
 * (src/video/ffmpeg.ts). Zwraca Blob video/mp4. Rzuca blad, gdy konwersja sie
 * nie powiedzie lub wynik nie jest prawdziwym MP4.
 */
export async function transcodeWebmToMp4(
  ff: FfmpegClient,
  webm: Blob,
  options: TranscodeOptions
): Promise<Blob> {
  const { quality, hasAudio = true, onProgress } = options;
  const crf = crfOf(quality);

  if (!webm || webm.size === 0) {
    throw new Error('Nagranie jest puste — nie ma czego konwertowac do MP4.');
  }

  const inBytes = new Uint8Array(await webm.arrayBuffer());
  // FS ffmpeg jest wspoldzielony miedzy eksportami — stary plik mogl zostac po
  // nieudanej probie i podmiana zawartosci potrafi sie nie udac.
  await rmQuiet(ff, IN_NAME);
  await rmQuiet(ff, OUT_NAME);
  await ff.writeFile(IN_NAME, inBytes);

  if (onProgress) onProgress(0, 'Konwersja do MP4 (H.264)...');

  // Staly GOP + yuv420p dla zgodnosci z odtwarzaczami/telefonami.
  // Audio MUSI istniec w wyniku (telefony/TikTok odrzucaja MP4 bez sciezki
  // dzwiekowej) — gdy nagranie nie ma dzwieku, dokladamy krotka cisze i przycinamy.
  const args: string[] = [
    '-i', IN_NAME,
    // Cicha sciezka jako DRUGIE wejscie — musi byc przed jakimikolwiek opcjami
    // wyjscia (kodery, -vf), inaczej ffmpeg przypisze je do wejscia i zwroci blad.
  ];
  if (!hasAudio) {
    args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000', '-map', '0:v:0', '-map', '1:a:0');
  }
  args.push(
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', crf,
    '-pix_fmt', 'yuv420p',
    // Parzyste wymiary — libx264 + yuv420p wymaga parzystej szerokosci i wysokosci.
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    '-movflags', '+faststart'
  );
  if (hasAudio) {
    args.push('-c:a', 'aac', '-b:a', '192k');
  } else {
    args.push('-c:a', 'aac', '-b:a', '128k', '-shortest');
  }
  args.push('-y', OUT_NAME);

  // UWAGA: exec() NIE rzuca przy bledzie — zwraca kod wyjscia (0 = OK, 1 = blad/timeout).
  const code = await ff.exec(args, EXEC_TIMEOUT_MS);
  if (typeof code === 'number' && code !== 0) {
    await rmQuiet(ff, IN_NAME);
    await rmQuiet(ff, OUT_NAME);
    throw new Error(
      code === 1
        ? 'Konwersja do MP4 przekroczyla limit czasu (klip jest za dlugi). Wybierz krotszy zakres i sprobuj ponownie.'
        : `ffmpeg zakonczyl prace bledem (kod ${code}) — plik MP4 nie powstal.`
    );
  }

  let data: unknown;
  try {
    data = await ff.readFile(OUT_NAME);
  } finally {
    await rmQuiet(ff, IN_NAME);
  }
  if (!(data instanceof Uint8Array) || data.length === 0) {
    await rmQuiet(ff, OUT_NAME);
    throw new Error('ffmpeg nie zwrocil pliku MP4 (pusty wynik konwersji).');
  }

  const bytes = new Uint8Array(data);
  const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
    type: 'video/mp4',
  });

  // Sprzatanie FS ffmpeg.
  await rmQuiet(ff, OUT_NAME);

  // Ostatnia linia obrony: nie wypuszczaj pliku, ktory nie jest MP4.
  if (!looksLikeMp4(bytes)) {
    throw new Error('Konwersja nie utworzyla poprawnego pliku MP4 (brak naglowka MP4/H.264).');
  }

  onProgress?.(100, 'Gotowe (MP4).');
  return blob;
}
