import React, { useCallback, useRef, useState } from 'react';
import {
  Music,
  Link2,
  Download,
  Loader2,
  CheckCircle2,
  AlertCircle,
  ClipboardPaste,
} from 'lucide-react';
import { inspectAudioUrl } from './audioFetch';
import { exportAudioAsMp3 } from './audioConvert';
import type { AudioInspection, AudioExportProgress } from './audioTypes';
import { formatBytes } from '../video/estimation';

const BITRATES: Array<{ value: 128 | 192 | 256 | 320; label: string }> = [
  { value: 128, label: '128 kbps' },
  { value: 192, label: '192 kbps' },
  { value: 256, label: '256 kbps' },
  { value: 320, label: '320 kbps (najlepsza)' },
];

/**
 * Panel "Link -> MP3". Wklej bezposredni link do pliku audio (np. .mp3),
 * aplikacja pobiera bajty przez proxy i zapisuje MP3:
 *  - gdy zrodlo to MP3: zapis 1:1, zero rekompresji (jakosc nietknieta)
 *  - gdy inny format: konwersja do MP3 wybranym bitratem
 */
export default function AudioDownloader() {
  const [url, setUrl] = useState('');
  const [info, setInfo] = useState<AudioInspection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<AudioExportProgress | null>(null);
  const [resultName, setResultName] = useState<string | null>(null);
  const [bitrate, setBitrate] = useState<128 | 192 | 256 | 320>(320);
  const inputRef = useRef<HTMLInputElement>(null);

  const inspect = useCallback(async (value?: string) => {
    const target = (value ?? url).trim();
    if (!target) {
      setError('Wklej link do pliku audio.');
      return;
    }
    setError(null);
    setInfo(null);
    setInspecting(true);
    try {
      const ins = await inspectAudioUrl(target);
      setInfo(ins);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nie udalo sie sprawdzic linku.');
    } finally {
      setInspecting(false);
    }
  }, [url]);

  const pasteFromClipboard = useCallback(async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setUrl(text);
        if (inputRef.current) inputRef.current.value = text;
        await inspect(text);
      }
    } catch {
      setError('Brak dostepu do schowka — wklej link recznie.');
    }
  }, [inspect]);

  const handleExport = useCallback(async () => {
    if (!info || exporting) return;
    setExporting(true);
    setError(null);
    setResultName(null);
    setProgress({ phase: 'download', percent: 0, message: 'Start...' });
    try {
      const result = await exportAudioAsMp3(info, bitrate, (p) => setProgress(p));
      const objectUrl = URL.createObjectURL(result.blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = result.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 4000);
      setResultName(result.filename);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Eksport MP3 nie powiodl sie.');
    } finally {
      setExporting(false);
    }
  }, [info, bitrate, exporting]);

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8">
      <div className="mb-6 text-center">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-sky-500/40 bg-sky-500/15">
          <Music className="h-6 w-6 text-sky-400" />
        </div>
        <h2 className="font-display text-xl font-semibold text-slate-100">Link → MP3</h2>
        <p className="mt-1 text-xs text-slate-400">
          Wklej bezpośredni link do pliku audio. Jeśli źródło to MP3 — zapisujemy bajty 1:1, bez utraty jakości.
        </p>
      </div>

      <div className="rounded-2xl border border-white/10 bg-[#12161F] p-4">
        <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/30 px-3 py-2">
          <Link2 className="h-4 w-4 shrink-0 text-slate-500" />
          <input
            ref={inputRef}
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void inspect();
            }}
            placeholder="https://example.com/utwor.mp3"
            className="min-w-0 flex-1 bg-transparent text-sm text-slate-100 outline-none placeholder:text-slate-600"
            spellCheck={false}
          />
          <button
            type="button"
            onClick={() => void pasteFromClipboard()}
            className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] text-slate-400 hover:bg-white/5 hover:text-slate-200"
            title="Wklej ze schowka"
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
            Wklej
          </button>
        </div>

        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={() => void inspect()}
            disabled={inspecting || !url.trim()}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-700 px-4 py-2 text-xs font-semibold text-slate-100 hover:bg-slate-600 disabled:opacity-40"
          >
            {inspecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Sprawdź link
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={!info || exporting}
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
          >
            {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            Pobierz MP3
          </button>
        </div>

        {/* Ustawienia bitrate widoczne tylko gdy plik nie jest MP3 (zadanie tylko czytelne). */}
        {info && info.kind !== 'mp3' && (
          <div className="mt-3">
            <label className="mb-1 block text-[10px] uppercase tracking-wide text-slate-500">
              Bitrate konwersji (zrodlo: {info.kind.toUpperCase()})
            </label>
            <div className="grid grid-cols-4 gap-1.5">
              {BITRATES.map((b) => (
                <button
                  key={b.value}
                  type="button"
                  onClick={() => setBitrate(b.value)}
                  disabled={exporting}
                  className={`rounded-md border px-2 py-1 text-[10px] font-medium transition-colors ${
                    bitrate === b.value
                      ? 'border-sky-400 bg-sky-500/15 text-sky-200'
                      : 'border-white/10 text-slate-300 hover:bg-white/5'
                  }`}
                >
                  {b.value}
                </button>
              ))}
            </div>
            <p className="mt-1 text-[10px] text-slate-500">Wybierz {bitrate} kbps — wyzszy = lepsza jakosc.</p>
          </div>
        )}
      </div>

      {/* Status: blad */}
      {error && (
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Status: info o pliku */}
      {info && !error && (
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div>
              Format: <span className="font-mono">{info.kind.toUpperCase()}</span>
              {info.kind === 'mp3' ? ' — zapis 1:1, bez rekompresji' : ' — konwersja do MP3'}
            </div>
            {info.sizeBytes != null && (
              <div className="text-emerald-300/80">Rozmiar: {formatBytes(info.sizeBytes)}</div>
            )}
          </div>
        </div>
      )}

      {/* Status: postep eksportu */}
      {exporting && progress && (
        <div className="mt-4 space-y-1.5">
          <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-sky-400 transition-all"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
          <p className="text-center text-[11px] text-slate-400">
            {progress.message} {Math.round(progress.percent)}%
          </p>
        </div>
      )}

      {/* Status: sukces */}
      {resultName && !exporting && (
        <div className="mt-4 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-center text-xs text-sky-200">
          Zapisano: <span className="font-mono">{resultName}</span>
        </div>
      )}
    </div>
  );
}