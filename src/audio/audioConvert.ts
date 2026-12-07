import type { AudioExportProgress, AudioExportResult, AudioInspection } from './audioTypes';
import { fetchAudioBlob } from './audioFetch';

/**
 * Eksportuje audio z URL jako gotowe MP3.
 *
 * - Jesli zrodlo JEST MP3: zapisujemy bajty 1:1 (passthrough). Zero rekompresji,
 *   zero utraty jakosci — plik bit-w-bit taki sam jak z serwera.
 * - Inny format: dekodujemy przez Web Audio API i kodujemy raz do MP3.
 *   (Formaty typu WAV/FLAC sa bezstratne; MP3 ponizej 320 kbps jest "transparentne".)
 */
export async function exportAudioAsMp3(
  inspection: AudioInspection,
  bitrateKbps: 128 | 192 | 256 | 320,
  onProgress: (p: AudioExportProgress) => void
): Promise<AudioExportResult> {
  const baseName = deriveBasename(inspection.url);

  // 1) Pobieramy bajty przez proxy.
  onProgress({ phase: 'download', percent: 5, message: 'Pobieranie audio ze zrodla...' });
  const blob = await fetchAudioBlob(inspection.url);

  // 2) Bezposredni MP3 -> zapis 1:1.
  if (inspection.kind === 'mp3') {
    onProgress({ phase: 'done', percent: 100, message: 'Gotowe (bez rekompresji, bajty 1:1).' });
    return { blob, filename: `${baseName}.mp3`, mode: 'passthrough' };
  }

  // 3) Inny format -> dekodowanie i kodowanie do MP3.
  onProgress({ phase: 'decode', percent: 10, message: 'Dekodowanie audio...' });
  const arrayBuf = await blob.arrayBuffer();
  const ctx = new AudioContext();
  let audioBuffer: AudioBuffer;
  try {
    audioBuffer = await ctx.decodeAudioData(arrayBuf.slice(0));
  } finally {
    try {
      await ctx.close();
    } catch {
      /* ignore */
    }
  }

  onProgress({ phase: 'encode', percent: 20, message: 'Kodowanie MP3...' });
  const channels = Math.min(2, audioBuffer.numberOfChannels);
  const sampleRate = audioBuffer.sampleRate;
  const left = audioBuffer.getChannelData(0);
  const right = channels > 1 ? audioBuffer.getChannelData(1) : left;

  // lamejs importowany dynamicznie (nie blokuje startu SPA).
  const { Mp3Encoder } = await import('lamejs');
  const encoder = new Mp3Encoder(channels, sampleRate, bitrateKbps);
  const blockSize = 1152;
  const mp3Chunks: BlobPart[] = [];
  const total = left.length;

  const l16 = new Int16Array(blockSize);
  const r16 = new Int16Array(blockSize);

  for (let i = 0; i < total; i += blockSize) {
    const n = Math.min(blockSize, total - i);
    for (let j = 0; j < n; j++) {
      l16[j] = floatToInt16(left[i + j]);
    }
    let chunk: Int8Array;
    if (channels > 1) {
      for (let j = 0; j < n; j++) {
        r16[j] = floatToInt16(right[i + j]);
      }
      chunk = encoder.encodeBuffer(l16.subarray(0, n), r16.subarray(0, n));
    } else {
      chunk = encoder.encodeBuffer(l16.subarray(0, n));
    }
    if (chunk.length > 0) mp3Chunks.push(chunk.slice());
    if ((i / blockSize) % 40 === 0) {
      const pct = 20 + Math.round((i / total) * 75);
      onProgress({ phase: 'encode', percent: pct, message: `Kodowanie MP3... ${pct}%` });
    }
  }
  const tail = encoder.flush();
  if (tail.length > 0) mp3Chunks.push(tail.slice());

  const out = new Blob(mp3Chunks, { type: 'audio/mpeg' });
  onProgress({ phase: 'done', percent: 100, message: 'Gotowe! MP3 zapisane.' });
  return { blob: out, filename: `${baseName}.mp3`, mode: 'transcoded' };
}

/** float [-1, 1] -> Int16 */
function floatToInt16(v: number): number {
  const s = Math.max(-1, Math.min(1, v));
  return s < 0 ? s * 0x8000 : s * 0x7fff;
}

/** Nazwa pliku z URL (bez query), fallback "audio". */
export function deriveBasename(url: string): string {
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).pop() || 'audio';
    return last.replace(/\.[a-z0-9]+$/i, '').replace(/[^a-z0-9._-]/gi, '_') || 'audio';
  } catch {
    return 'audio';
  }
}