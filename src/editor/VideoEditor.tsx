import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Upload, Scissors, Sparkles, Settings, Play, Pause, Volume2, VolumeX,
  Download, Loader2, Image as ImageIcon, Film, Lock, Unlock, X, RotateCcw,
  Clapperboard, Gauge, Eye,
} from 'lucide-react';
import CropOverlay from './CropOverlay';
import Sidebar from './Sidebar';
import {
  ASPECT_PRESETS, QUALITY_PRESETS, RESOLUTION_PRESETS, FILTER_PRESETS,
  DEFAULT_FILTERS, DEFAULT_UPSCALE,
  type CropRect, type TrimRange, type FilterValues, type ExportSettings,
  type AspectPresetId, type QualityId, type ResolutionId, type OutputFormat,
  type FitMode, type SourceInfo, type ImageSourceInfo,
} from '../video/types';
import { buildFilterCss, FILTER_SLIDERS, formatTime } from '../video/effects';
import {
  appendFilterCss, stackFilters, type FilterLayer, type FilterPreview,
} from '../filters/filterCatalog';
import {
  estimateOutputBytes, formatBytes, formatBitrate, computeOutputBitrate, resolveOutputSize,
} from '../video/estimation';
import { combineFilters, type ExportProgress } from '../video/recorder';
import { exportVideo } from '../video/exportVideo';
import { renderImageToVideo } from '../video/imageToVideo';

type Mode = 'idle' | 'video' | 'image';
type Tab = 'crop' | 'effects' | 'export';

const DEFAULT_EXPORT: ExportSettings = {
  format: 'mp4',
  quality: 'high',
  resolution: 'custom',
  customWidth: 1080,
  customHeight: 1920,
  keepAspect: true,
  fitMode: 'crop',
  bgColor: '#000000',
  fps: 30,
  upscale: { ...DEFAULT_UPSCALE },
};

export default function VideoEditor() {
  // ── Źródła ──
  const [mode, setMode] = useState<Mode>('idle');
  const [source, setSource] = useState<SourceInfo | null>(null);
  const [imgSource, setImgSource] = useState<ImageSourceInfo | null>(null);

  // ── Edycja ──
  const [crop, setCrop] = useState<CropRect>({ x: 0, y: 0, width: 1, height: 1 });
  const [aspectId, setAspectId] = useState<AspectPresetId>('free');
  const [trim, setTrim] = useState<TrimRange>({ start: 0, end: 5 });
  const [filters, setFilters] = useState<FilterValues>({ ...DEFAULT_FILTERS });
  const [settings, setSettings] = useState<ExportSettings>({ ...DEFAULT_EXPORT });
  const [filterPreset, setFilterPreset] = useState<string>('none');
  const [filterLayers, setFilterLayers] = useState<FilterLayer[]>([]);

  /** Laczy suwaki efektow + stos warstw 60 filtrow w jeden string CSS. */
  const combinedFilterCss = useMemo(() => {
    const base = buildFilterCss(filters);
    const stack = stackFilters(filterLayers);
    return combineFilters(base, stack);
  }, [filters, filterLayers]);

  // ── Podglad efektu (hover) — obraz "jak bedzie wygladal" ZANIM dodasz filtr ──
  const [preview, setPreview] = useState<FilterPreview | null>(null);
  /** CSS faktycznie nakladany na podglad: baza + (opcjonalnie) podgladany efekt. */
  const previewFilterCssFull = useMemo(
    () => (preview ? appendFilterCss(combinedFilterCss, preview.css) : combinedFilterCss),
    [combinedFilterCss, preview]
  );

  // ── Odtwarzacz ──
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>('crop');

  // ── Eksport ──
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportUrl, setExportUrl] = useState<string | null>(null);
  const [exportName, setExportName] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const exportHandleRef = useRef<{ cancel: () => void } | null>(null);

  const aspect = useMemo(
    () => ASPECT_PRESETS.find((a) => a.id === aspectId) ?? ASPECT_PRESETS[0],
    [aspectId]
  );

  /** Rozmiary docelowe z cropa + ustawień. */
  const outSize = useMemo(() => {
    if (mode === 'image') {
      const up = settings.upscale.enabled ? settings.upscale.scale : 1;
      const bw = settings.customWidth * up;
      const bh = settings.customHeight * up;
      if (settings.keepAspect && imgSource) {
        const ratio = imgSource.width / imgSource.height;
        return { width: Math.round(bh * ratio), height: Math.round(bh) };
      }
      return { width: Math.round(bw), height: Math.round(bh) };
    }
    return resolveOutputSize(crop, settings, source?.width ?? 1920, source?.height ?? 1080);
  }, [mode, crop, settings, imgSource, source]);

  /** Szacowany rozmiar pliku. */
  const estBytes = useMemo(() => {
    const dur = mode === 'video' ? trim.end - trim.start : settings.fps > 0 ? 5 : 5;
    const src = source ? { sizeBytes: source.sizeBytes, durationSec: source.durationSec } : null;
    return estimateOutputBytes(settings, dur, src);
  }, [mode, trim, settings, source]);

  /** Ustawia proporcje i crop dla presetu (głównie 9:16). */
  const applyAspect = useCallback(
    (id: AspectPresetId) => {
      setAspectId(id);
      const preset = ASPECT_PRESETS.find((a) => a.id === id);
      if (!preset || !preset.ratio || mode !== 'video' || !source) return;
      const vw = source.width || 16;
      const vh = source.height || 9;
      const srcAspect = vw / vh;
      const target = preset.ratio.w / preset.ratio.h;
      let w = crop.width;
      let h = crop.height;
      if (target > srcAspect) {
        h = crop.width / target;
      } else {
        w = crop.height * target;
      }
      const x = (crop.width - w) / 2 + crop.x;
      const y = (crop.height - h) / 2 + crop.y;
      setCrop(clampCrop({ x, y, width: w, height: h }));
    },
    [mode, source, crop]
  );

  /** Obsluga wideo (drop / input). */
  const handleVideoFile = useCallback((file: File) => {
    const okType =
      file.type.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(file.name);
    if (!okType) {
      alert('Dozwolone pliki wideo: MP4, WebM, MOV.');
      return;
    }
    const url = URL.createObjectURL(file);
    setMode('video');
    setSource({
      name: file.name,
      sizeBytes: file.size,
      width: 0,
      height: 0,
      durationSec: 0,
      hasAudio: true,
      url,
      type: file.type || 'video/mp4',
    });
    setCrop({ x: 0, y: 0, width: 1, height: 1 });
    setTrim({ start: 0, end: 0 });
    setActiveTab('crop');
  }, []);

  /** Obsluga obrazu (tryb obraz -> wideo). */
  const handleImageFile = useCallback((file: File) => {
    if (!file.type.startsWith('image/')) {
      alert('Dozwolone pliki obrazow: JPG, PNG, WebP.');
      return;
    }
    const url = URL.createObjectURL(file);
    setMode('image');
    setImgSource({
      name: file.name,
      sizeBytes: file.size,
      width: 0,
      height: 0,
      url,
      type: file.type,
    });
    setTrim({ start: 0, end: 5 });
    setActiveTab('export');
  }, []);

  const onVideoMeta = useCallback(() => {
    const v = videoRef.current;
    if (!v || !source) return;
    const dur = v.duration || 0;
    const w = v.videoWidth || 0;
    const h = v.videoHeight || 0;
    setSource({ ...source, width: w, height: h, durationSec: dur });
    setDuration(dur);
    setTrim({ start: 0, end: dur });
    setCrop({ x: 0, y: 0, width: 1, height: 1 });
  }, [source]);

  const onImageMeta = useCallback(() => {
    const im = imageRef.current;
    if (!im || !imgSource) return;
    const w = im.naturalWidth || 0;
    const h = im.naturalHeight || 0;
    setImgSource({ ...imgSource, width: w, height: h });
    setSettings((prev) => ({
      ...prev,
      customWidth: w,
      customHeight: Math.round((h / w) * 1080),
    }));
  }, [imgSource]);

  const resetProject = useCallback(() => {
    if (exportHandleRef.current) exportHandleRef.current.cancel();
    if (source) URL.revokeObjectURL(source.url);
    if (imgSource) URL.revokeObjectURL(imgSource.url);
    if (exportUrl) URL.revokeObjectURL(exportUrl);
    setMode('idle');
    setSource(null);
    setImgSource(null);
    setCrop({ x: 0, y: 0, width: 1, height: 1 });
    setTrim({ start: 0, end: 5 });
    setFilters({ ...DEFAULT_FILTERS });
    setSettings({ ...DEFAULT_EXPORT });
    setExportUrl(null);
    setExporting(false);
    setExportProgress(null);
    setCurrentTime(0);
    setDuration(0);
    setIsPlaying(false);
    setFilterPreset('none');
  }, [source, imgSource, exportUrl]);

  // ---- Odtwarzacz ----
  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play();
    } else {
      v.pause();
    }
  }, []);

  const seekTo = useCallback(
    (t: number) => {
      const v = videoRef.current;
      if (!v || !duration) return;
      const clampedT = Math.min(duration, Math.max(0, t));
      v.currentTime = clampedT;
      setCurrentTime(clampedT);
    },
    [duration]
  );

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  }, []);

  // ---- Efekty ----
  const applyFilterPreset = useCallback((id: string) => {
    setFilterPreset(id);
    const p = FILTER_PRESETS[id as keyof typeof FILTER_PRESETS];
    // Preset = stan od zera (nie sumuje z poprzednim), zeby dalo sie go ZDJAC.
    setFilterLayers([]);
    setFilters(() => ({ ...DEFAULT_FILTERS, ...(p?.value ?? {}) }));
  }, []);

  const resetFilters = useCallback(() => {
    setFilters({ ...DEFAULT_FILTERS });
    setFilterLayers([]);
    setFilterPreset('none');
  }, []);

  useEffect(() => {
    const v = videoRef.current;
    if (v) v.style.filter = previewFilterCssFull;
  }, [previewFilterCssFull]);

  // Podglad efektu nie moze "zostac" po zmianie zakladki/plikow.
  useEffect(() => {
    setPreview(null);
  }, [activeTab, mode]);

  useEffect(() => {
    return () => {
      if (source) URL.revokeObjectURL(source.url);
      if (imgSource) URL.revokeObjectURL(imgSource.url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Eksport ----
  const startExport = useCallback(async () => {
    if (exporting) return;
    if (mode === 'video' && !videoRef.current) return;
    if (mode === 'image' && !imageRef.current) return;

    setExporting(true);
    setExportUrl(null);
    setExportProgress({ phase: 'render', percent: 0, message: 'Start...' });

    // WAZNE: eksport rysuje klatki z elementu <video>, wiec musi byc odtwarzalny.
    // Przegladarka moze odmowic play() (autoplay), jesli uzytkownik nie kliknal
    // na stronie — wtedy plik wychodzi pusty/czarny. Wyciszamy i probujemy od nowa.
    const v = videoRef.current;
    if (mode === 'video' && v) {
      v.muted = true;
      setMuted(true);
    }

    const onProgress = (p: ExportProgress) => setExportProgress(p);

    try {
      let blob: Blob | null = null;
      const out = outSize;

      if (mode === 'video') {
        const v = videoRef.current!;
        const handle = exportVideo({
          videoEl: v,
          trim,
          outW: out.width,
          outH: out.height,
          crop,
          filters,
          settings,
          format: settings.format,
          onProgress,
          extraFilter: stackFilters(filterLayers),
        });
        exportHandleRef.current = handle;
        blob = await handle.done;
      } else if (mode === 'image') {
        const im = imageRef.current!;
        const handle = renderImageToVideo({
          image: im,
          durationSec: 5,
          outW: out.width,
          outH: out.height,
          filters,
          settings,
          onProgress,
          extraFilter: stackFilters(filterLayers),
        });
        exportHandleRef.current = handle;
        blob = await handle.done;
        // Nagrywanie z canvasa daje WebM — ZAWSZE konwertujemy do MP4.
        if (blob && !blob.type.includes('mp4')) {
          const { loadFfmpeg, resetFfmpeg } = await import('../video/ffmpeg');
          const { transcodeWebmToMp4 } = await import('../video/ffmpegExport');
          const toMp4 = async (attempt: number) => {
            if (attempt > 0) resetFfmpeg(); // czysty worker po nieudanej probie
            setExportProgress({
              phase: 'encode',
              percent: 95,
              message: attempt === 0 ? 'Ladowanie silnika MP4 (ffmpeg.wasm)...' : 'Ponowne ladowanie silnika...',
            });
            const ff = await loadFfmpeg();
            if (!ff) {
              throw new Error(
                'Nie udalo sie zaladowac silnika ffmpeg.wasm, ktory tworzy plik MP4 (brak /ffmpeg-core lub /ffmpeg-worker.js). ' +
                  'Uruchom serwer przez `npm run dev` i odswiez strone.'
              );
            }
            setExportProgress({ phase: 'encode', percent: 96, message: 'Konwersja do MP4 (H.264)...' });
            return transcodeWebmToMp4(ff, blob!, {
              quality: settings.quality,
              hasAudio: false, // obraz -> wideo nie ma dzwieku; MP4 dostaje cicha sciezke
            });
          };
          try {
            blob = await toMp4(0);
          } catch (err) {
            blob = await toMp4(1).catch(async () => {
              // WASM zawiodl -> konwersja na serwerze (natywny FFmpeg).
              setExportProgress({ phase: 'encode', percent: 96, message: 'Konwersja do MP4 na serwerze (FFmpeg)...' });
              const res = await fetch(`/api/convert/webm-to-mp4?name=${encodeURIComponent('obraz_5s.mp4')}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: blob,
              });
              const info = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
              if (!res.ok || !info.url) throw err; // pokaz pierwotny, czytelny blad
              const fileRes = await fetch(info.url);
              if (!fileRes.ok) throw err;
              return new Blob([await fileRes.arrayBuffer()], { type: 'video/mp4' });
            });
          }
        }
      }
      exportHandleRef.current = null;
      if (blob) {
        const url = URL.createObjectURL(blob);
        setExportUrl(url);
        const name = defaultExportName(mode);
        setExportName(name);
        setExportProgress({
          phase: 'done',
          percent: 100,
          message: `Zapisano ${name} (${formatFileSize(blob.size)})`,
        });
        triggerDownload(url, name);
      } else {
        setExportProgress({ phase: 'done', percent: 0, message: 'Eksport anulowany.' });
      }
    } catch (err) {
      exportHandleRef.current = null;
      setExportProgress({
        phase: 'error',
        percent: 0,
        message: err instanceof Error ? err.message : 'Eksport nie powiodl sie.',
        notice: 'Plik nie zostal zapisany. Sprobuj ponownie lub wybierz mniejszy zakres (trim).',
      });
    } finally {
      setExporting(false);
    }
  }, [exporting, mode, trim, crop, filters, settings, outSize, filterLayers]);

  const cancelExport = useCallback(() => {
    if (exportHandleRef.current) exportHandleRef.current.cancel();
  }, []);

  const downloadAgain = useCallback(() => {
    if (!exportUrl) return;
    triggerDownload(exportUrl, exportName ?? 'studio_video.mp4');
  }, [exportUrl, exportName]);

  const onDropFiles = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const files = Array.from(e.dataTransfer.files);
      if (files.length === 0) return;
      const videoFile = files.find((f) => f.type.startsWith('video/'));
      const imageFile = files.find((f) => f.type.startsWith('image/'));
      if (videoFile) handleVideoFile(videoFile);
      else if (imageFile) handleImageFile(imageFile);
      else alert('Przeciagnij plik wideo lub obraz.');
    },
    [handleVideoFile, handleImageFile]
  );

  return (
    <div className="flex h-screen flex-col bg-[#0B0E14] text-slate-100">
      <header className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-sky-500/40 bg-sky-500/15">
            <Film className="h-4 w-4 text-sky-400" />
          </div>
          <div>
            <h1 className="font-display text-sm font-semibold tracking-tight">Studio Video</h1>
            <p className="text-[10px] text-slate-400">
              {source?.name || imgSource?.name || 'Przycinanie · Efekty · Eksport'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {exportUrl && !exporting && (
            <button
              type="button"
              onClick={downloadAgain}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20"
              title={`Zapisz ponownie: ${exportName ?? 'studio_video.mp4'}`}
            >
              <Download className="h-3.5 w-3.5" /> Pobierz MP4
            </button>
          )}
          {mode !== 'idle' && (
            <button
              type="button"
              onClick={resetProject}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/5"
            >
              <X className="h-3.5 w-3.5" /> Zmien wideo
            </button>
          )}
          <button
            type="button"
            onClick={() => void startExport()}
            disabled={exporting || mode === 'idle'}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
          >
            {exporting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            Eksportuj
          </button>
        </div>
      </header>

      {mode === 'idle' ? (
        <UploadScreen
          dragging={dragging}
          setDragging={setDragging}
          onDropFiles={onDropFiles}
          onPickVideo={() => fileInputRef.current?.click()}
          onPickImage={() => imgInputRef.current?.click()}
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          <main className="flex min-w-0 flex-1 flex-col">
            <div className="relative flex min-h-0 flex-1 items-center justify-center bg-black/40 p-4">
              <div
                className="relative overflow-hidden rounded-lg shadow-2xl ring-1 ring-white/10"
                style={{
                  aspectRatio: `${outSize.width} / ${outSize.height}`,
                  maxHeight: 'calc(100vh - 200px)',
                  maxWidth: '100%',
                }}
              >
                <video
                  ref={videoRef}
                  src={source?.url}
                  playsInline
                  onLoadedMetadata={onVideoMeta}
                  onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onDurationChange={(e) => setDuration(e.currentTarget.duration || 0)}
                  className="h-full w-full object-contain"
                  style={{ filter: previewFilterCssFull }}
                />
                <img
                  ref={imageRef}
                  src={imgSource?.url}
                  onLoad={onImageMeta}
                  alt=""
                  className={`h-full w-full object-contain ${mode === 'image' ? '' : 'hidden'}`}
                  style={{ filter: previewFilterCssFull }}
                />
                {mode === 'video' && (
                  <CropOverlay crop={crop} aspectRatio={aspect.ratio} onCrop={setCrop} />
                )}
                {mode === 'video' && (
                  <div className="absolute right-2 top-2 rounded bg-black/60 px-2 py-0.5 font-mono text-[10px] text-sky-200">
                    {aspect.label} · {Math.round(outSize.width)}x{Math.round(outSize.height)}
                  </div>
                )}
                {preview && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center bg-black/55 px-3 py-1.5 text-[11px] font-medium text-sky-100 backdrop-blur-sm">
                    <Eye className="mr-1.5 h-3 w-3" />
                    Podglad efektu: <span className="ml-1 font-semibold text-white">{preview.label}</span>
                    <span className="ml-2 text-[10px] text-sky-300/80">kliknij filtr, aby dodac</span>
                  </div>
                )}
              </div>
            </div>
            <PlayerBar
              isPlaying={isPlaying}
              currentTime={currentTime}
              duration={duration}
              muted={muted}
              onPlay={togglePlay}
              onSeek={seekTo}
              onMute={toggleMute}
              onTrim={mode === 'video' ? setTrim : undefined}
              trim={trim}
            />
          </main>

          <Sidebar
            activeTab={activeTab}
            setActiveTab={setActiveTab}
            aspectId={aspectId}
            onAspect={applyAspect}
            crop={crop}
            setCrop={setCrop}
            filters={filters}
            setFilters={setFilters}
            filterPreset={filterPreset}
            onFilterPreset={applyFilterPreset}
            onResetFilters={resetFilters}
            filterLayers={filterLayers}
            setFilterLayers={setFilterLayers}
            onPreview={setPreview}
            settings={settings}
            setSettings={setSettings}
            source={source}
            imgSource={imgSource}
            mode={mode}
            outSize={outSize}
            estBytes={estBytes}
            exporting={exporting}
            exportProgress={exportProgress}
            exportUrl={exportUrl}
            onExport={() => void startExport()}
            onCancelExport={cancelExport}
            onDownloadAgain={downloadAgain}
          />
        </div>
      )}

      {/* ukryte inputy plikow */}
      <input
        ref={fileInputRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleVideoFile(f);
          e.target.value = '';
        }}
      />
      <input
        ref={imgInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleImageFile(f);
          e.target.value = '';
        }}
      />
    </div>
  );
}

function clampCrop(r: CropRect): CropRect {
  const w = Math.min(1, Math.max(0.05, r.width));
  const h = Math.min(1, Math.max(0.05, r.height));
  const x = Math.min(1 - w, Math.max(0, r.x));
  const y = Math.min(1 - h, Math.max(0, r.y));
  return { x, y, width: w, height: h };
}

/**
 * Wymusza pobranie pliku. Element <a> MUSI byc w DOM (w Safari/Firefox klik
 * poza dokumentem bywa ignorowany), a revoke nastepuje z opoznieniem, zeby
 * pobieranie zdazylo sie rozpoczac.
 */
function triggerDownload(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
  }, 1000);
}

/** Zawsze `.mp4` — aplikacja nie zapisuje plikow WebM. */
function defaultExportName(mode: Mode): string {
  const base = mode === 'image' ? 'obraz_5s' : 'studio_video';
  return `${base}.mp4`;
}

/** Czytelny rozmiar pliku (KB/MB) do komunikatu po pobraniu. */
function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Ekran startowy — drag & drop. */
function UploadScreen({
  dragging,
  setDragging,
  onDropFiles,
  onPickVideo,
  onPickImage,
}: {
  dragging: boolean;
  setDragging: (d: boolean) => void;
  onDropFiles: (e: React.DragEvent) => void;
  onPickVideo: () => void;
  onPickImage: () => void;
}) {
  return (
    <div
      className="flex flex-1 items-center justify-center p-6"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDropFiles}
    >
      <div
        className={`w-full max-w-xl rounded-2xl border-2 border-dashed px-8 py-12 text-center transition-colors ${
          dragging ? 'border-sky-400 bg-sky-500/10' : 'border-white/15 bg-[#12161F]'
        }`}
      >
        <Upload className="mx-auto mb-4 h-10 w-10 text-sky-400" />
        <h2 className="font-display text-lg font-semibold text-slate-100">
          Przeciagnij plik tutaj
        </h2>
        <p className="mt-1 text-xs text-slate-400">
          Wideo (MP4, WebM, MOV) lub obraz (JPG, PNG, WebP) — wszystko w przegladarce.
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={onPickVideo}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-sky-400"
          >
            <Film className="h-4 w-4" /> Otworz wideo
          </button>
          <button
            type="button"
            onClick={onPickImage}
            className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-white/5"
          >
            <ImageIcon className="h-4 w-4" /> Obraz → 5 s wideo
          </button>
        </div>
        <div className="mt-6 grid grid-cols-3 gap-2 text-[11px] text-slate-500">
          <div className="rounded-lg bg-black/20 p-2">
            <Scissors className="mx-auto mb-1 h-4 w-4 text-sky-400" />
            Przytnij 9:16
          </div>
          <div className="rounded-lg bg-black/20 p-2">
            <Sparkles className="mx-auto mb-1 h-4 w-4 text-sky-400" />
            Filtry i efekty
          </div>
          <div className="rounded-lg bg-black/20 p-2">
            <Gauge className="mx-auto mb-1 h-4 w-4 text-sky-400" />
            Jakosc + upscale AI
          </div>
        </div>
      </div>
    </div>
  );
}

/** Pasek odtwarzacza + suwak trimu. */
function PlayerBar({
  isPlaying,
  currentTime,
  duration,
  muted,
  onPlay,
  onSeek,
  onMute,
  onTrim,
  trim,
}: {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  muted: boolean;
  onPlay: () => void;
  onSeek: (t: number) => void;
  onMute: () => void;
  onTrim?: (t: TrimRange) => void;
  trim: TrimRange;
}) {
  return (
    <div className="border-t border-white/[0.06] bg-[#12161F] px-4 py-2.5">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onPlay}
          className="flex h-8 w-8 items-center justify-center rounded-full bg-sky-500 text-slate-950 hover:bg-sky-400"
        >
          {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
        </button>
        <button
          type="button"
          onClick={onMute}
          className="flex h-8 w-8 items-center justify-center rounded-full border border-white/10 text-slate-300 hover:bg-white/5"
        >
          {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
        </button>
        <span className="font-mono text-[11px] tabular-nums text-slate-400">
          {formatTime(currentTime)} / {formatTime(duration)}
        </span>
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.01}
          value={currentTime}
          onChange={(e) => onSeek(Number(e.target.value))}
          className="flex-1 accent-sky-400"
        />
        {onTrim && (
          <div className="flex items-center gap-1.5 text-[10px]">
            <span className="text-slate-500">Trim</span>
            <input
              type="number"
              min={0}
              max={duration}
              step={0.1}
              value={Math.round(trim.start * 10) / 10}
              onChange={(e) =>
                onTrim({ ...trim, start: Math.max(0, Math.min(duration, Number(e.target.value))) })
              }
              className="w-14 rounded border border-white/10 bg-black/30 px-1 py-0.5 text-center font-mono text-slate-200"
            />
            <span className="text-slate-500">–</span>
            <input
              type="number"
              min={0}
              max={duration}
              step={0.1}
              value={Math.round(trim.end * 10) / 10}
              onChange={(e) =>
                onTrim({ ...trim, end: Math.max(0, Math.min(duration, Number(e.target.value))) })
              }
              className="w-14 rounded border border-white/10 bg-black/30 px-1 py-0.5 text-center font-mono text-slate-200"
            />
          </div>
        )}
      </div>
    </div>
  );
}