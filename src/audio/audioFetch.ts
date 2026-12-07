import type { AudioInspection, AudioKind } from './audioTypes';

/** Adres proxy na backendzie (server.ts). */
const PROXY_PATH = '/api/audio-proxy';

function guessKind(contentType: string, url: string): AudioKind {
  const ct = contentType.toLowerCase();
  const u = url.toLowerCase().split('?')[0];
  if (ct.includes('audio/mpeg') || u.endsWith('.mp3') || ct.includes('audio/mp3')) return 'mp3';
  if (ct.includes('audio/wav') || ct.includes('audio/x-wav') || u.endsWith('.wav')) return 'wav';
  if (ct.includes('audio/ogg') || u.endsWith('.ogg') || u.endsWith('.oga')) return 'ogg';
  if (ct.includes('audio/flac') || ct.includes('audio/x-flac') || u.endsWith('.flac')) return 'flac';
  if (ct.includes('audio/mp4') || ct.includes('audio/m4a') || ct.includes('audio/x-m4a') || u.endsWith('.m4a') || u.endsWith('.m4r')) return 'm4a';
  if (ct.includes('audio/aac') || u.endsWith('.aac')) return 'aac';
  if (ct.includes('audio/opus') || u.endsWith('.opus')) return 'opus';
  if (u.endsWith('.weba') || ct.includes('audio/webm')) return 'weba';
  return 'unknown';
}

/** Buduje URL proxy (zachowujac oryginalny URL w parametrze). */
export function proxiedUrl(url: string): string {
  return `${PROXY_PATH}?url=${encodeURIComponent(url)}`;
}

/**
 * Sprawdza bezposredni URL audio przez proxy: content-type, rozmiar, czy
 * serwer zwrocil bajty (a nie stronę HTML/404/anty-bot).
 */
export async function inspectAudioUrl(url: string): Promise<AudioInspection> {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new Error('Podaj poprawny adres URL (np. https://.../utwor.mp3).');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Dozwolone sa tylko adresy http(s).');
  }
  const res = await fetch(proxiedUrl(parsed.toString()), { method: 'GET', headers: { 'x-audio-probe': '1' } });
  if (!res.ok) {
    let msg = `Zrodlo odpowiedzialo bledem ${res.status}.`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j?.error) msg = j.error;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  const contentType = res.headers.get('x-upstream-type') || res.headers.get('content-type') || '';
  const lenHeader = res.headers.get('content-length');
  const sizeBytes = lenHeader ? Number(lenHeader) : null;
  // Nie zuzywamy calego ciala na tym etapie — anulujemy.
  if (res.body) {
    try {
      await res.body.cancel();
    } catch {
      /* ignore */
    }
  }
  return {
    url: parsed.toString(),
    finalUrl: parsed.toString(),
    kind: guessKind(contentType, parsed.toString()),
    contentType: contentType || 'nieznany',
    sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : null,
    isDirect: true,
  };
}

/** Pobiera bajty audio przez proxy (1:1, bez dekodowania). */
export async function fetchAudioBlob(url: string): Promise<Blob> {
  const res = await fetch(proxiedUrl(url));
  if (!res.ok) {
    throw new Error(`Nie udalo sie pobrac audio (${res.status}).`);
  }
  return await res.blob();
}