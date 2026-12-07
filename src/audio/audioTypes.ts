/**
 * Typy dla modulu "Link -> MP3" (pobieranie bezposredniego audio).
 *
 * Zasada: nie rekompresujemy, jesli zrodlo juz jest MP3. Zapisujemy bajty 1:1
 * (zachowana jakosc). Gdy zrodlo jest w innym formacie (WAV/OGG/FLAC/M4A/M4R),
 * dekodujemy przez Web Audio API i kodujemy do MP3 raz — strata tylko ze MP3.
 */

export type AudioKind =
  | 'mp3'
  | 'wav'
  | 'ogg'
  | 'flac'
  | 'm4a'
  | 'aac'
  | 'opus'
  | 'weba'
  | 'unknown';

export interface AudioInspection {
  url: string;
  finalUrl: string;
  kind: AudioKind;
  contentType: string;
  sizeBytes: number | null;
  isDirect: boolean;
}

export interface AudioExportProgress {
  phase: 'download' | 'decode' | 'encode' | 'done' | 'error';
  percent: number;
  message: string;
}

export interface AudioExportResult {
  blob: Blob;
  filename: string;
  mode: 'passthrough' | 'transcoded';
}