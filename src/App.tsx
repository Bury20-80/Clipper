import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Upload,
  Download,
  X,
  Package,
  Loader2,
  AlertCircle,
  Sparkles,
  CheckCircle2,
  Scissors,
  Wand2,
  Film,
  Zap,
} from 'lucide-react';
import {
  DEFAULT_VS_CONFIG,
  VS_CATEGORY_BADGES,
  type VsCategory,
  type VsClip,
  type VsConfig,
} from './utils/clipPipeline';

type Stage = 'idle' | 'detection' | 'vlm' | 'render' | 'done' | 'error';

interface JobStatus {
  jobId: string;
  status: 'queued' | 'running' | 'done' | 'error';
  stage: string;
  message: string;
  progress: number;
  clips: Array<VsClip & { streamUrl?: string }>;
  metadata: {
    videoId: string;
    filename: string;
    durationSec: number;
    fps: number;
    width: number;
    height: number;
    hasAudio: boolean;
  } | null;
}

const STAGE_LABELS: Record<string, string> = {
  detection: 'Detekcja ujęć (PySceneDetect)',
  vlm: 'Scoring VLM (Gemini)',
  render: 'Render 9:16 (FFmpeg)',
  done: 'Gotowe',
  error: 'Błąd',
};

const STAGE_ICONS: Record<string, React.ReactNode> = {
  detection: <Scissors className="h-4 w-4" />,
  vlm: <Sparkles className="h-4 w-4" />,
  render: <Wand2 className="h-4 w-4" />,
  done: <CheckCircle2 className="h-4 w-4" />,
  error: <AlertCircle className="h-4 w-4" />,
};

const STAGE_ORDER = ['detection', 'vlm', 'render', 'done'] as const;

function parseApiJson<T>(res: Response, fallback: string): Promise<T> {
  return res.text().then((raw) => {
    let parsed: (T & { error?: string }) | null = null;
    if (raw.trim()) {
      try {
        parsed = JSON.parse(raw) as T & { error?: string };
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) {
      throw new Error(parsed?.error || `${fallback} (HTTP ${res.status}).`);
    }
    if (parsed === null) throw new Error(`${fallback} (nieprawidłowa odpowiedź serwera).`);
    return parsed;
  });
}

export default function App() {
  const [config, setConfig] = useState<VsConfig>(DEFAULT_VS_CONFIG);
  const [file, setFile] = useState<File | null>(null);
  const [videoId, setVideoId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState<Stage>('idle');
  const [message, setMessage] = useState('');
  const [job, setJob] = useState<JobStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [removedIds, setRemovedIds] = useState<Set<string>>(new Set());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pollRef = useRef<number | null>(null);

  const visibleClips = (job?.clips ?? []).filter((c) => !removedIds.has(c.id));

  const handleFiles = useCallback((files: FileList | File[]) => {
    const f = Array.from(files)[0];
    if (!f) return;
    if (f.type !== 'video/mp4' && !f.name.toLowerCase().endsWith('.mp4')) {
      setError('Dozwolone są wyłącznie pliki MP4.');
      return;
    }
    setFile(f);
    setError(null);
    setJob(null);
    setJobId(null);
    setRemovedIds(new Set());
  }, []);

  const onDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setDragging(false);
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        handleFiles(e.dataTransfer.files);
      }
    },
    [handleFiles]
  );

  const uploadAndRun = useCallback(async () => {
    if (!file) return;
    setUploading(true);
    setUploadProgress(0);
    setError(null);
    setStage('idle');
    setMessage('Przesyłanie pliku MP4...');
    try {
      const form = new FormData();
      form.append('file', file);
      const uploadRes = await fetch('/api/upload', { method: 'POST', body: form });
      const { videoId: vid } = await parseApiJson<{ videoId: string }>(
        uploadRes,
        'Upload nie powiódł się.'
      );
      setVideoId(vid);
      setUploading(false);
      setUploadProgress(100);
      setRunning(true);
      setStage('detection');
      setMessage('Detekcja ujęć (PySceneDetect)...');
      const analyzeRes = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: vid,
          minScore: config.minScore,
          maxClips: config.maxClips,
          audio: config.audio,
          minDuration: config.minDuration,
          maxDuration: config.maxDuration,
          fps: config.fps,
          trimFrames: config.trimFrames,
        }),
      });
      const { jobId: jid } = await parseApiJson<{ jobId: string }>(
        analyzeRes,
        'Pipeline nie wystartował.'
      );
      setJobId(jid);
    } catch (err) {
      setUploading(false);
      setRunning(false);
      setStage('error');
      setError(err instanceof Error ? err.message : 'Błąd przetwarzania.');
    }
  }, [file, config]);

  const stopPolling = useCallback(() => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!jobId) return;
    stopPolling();
    const tick = async () => {
      try {
        const res = await fetch(`/api/jobs/${jobId}`);
        const data = await parseApiJson<JobStatus>(res, 'Błąd odczytu statusu.');
        setJob(data);
        setMessage(data.message);
        if (data.stage === 'vlm') setStage('vlm');
        else if (data.stage === 'render') setStage('render');
        else if (data.status === 'done') {
          setStage('done');
          stopPolling();
        } else if (data.status === 'error') {
          setStage('error');
          setError(data.message || 'Pipeline zakończył się błędem.');
          stopPolling();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Błąd odczytu statusu.');
        stopPolling();
      }
    };
    void tick();
    pollRef.current = window.setInterval(tick, 1200);
    return stopPolling;
  }, [jobId, stopPolling]);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const downloadZip = async () => {
    if (!jobId) return;
    try {
      const res = await fetch(`/api/jobs/${jobId}/zip`);
      if (!res.ok) throw new Error('Błąd generowania ZIP.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'vs_battle_9x16_clips.zip';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Błąd ZIP.');
    }
  };

  const removeClip = (id: string) => {
    setRemovedIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  };

  const currentStage = stage === 'idle' ? null : stage;

  return (
    <div className="min-h-screen bg-[#0B0E14] text-slate-100">
      <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-6">
        {/* Header */}
        <header className="mb-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 border border-amber-500/40">
              <Zap className="h-5 w-5 text-amber-400" />
            </div>
            <div>
              <h1 className="font-display text-lg font-semibold tracking-tight">
                Semantic Video Clipper
              </h1>
              <p className="text-xs text-slate-400">
                MP4 → frame-accurate 9:16 klipy pod VS Battle edity (TikTok / Reels / Shorts)
              </p>
            </div>
          </div>
          {jobId && stage === 'done' && (
            <button
              type="button"
              onClick={() => void downloadZip()}
              className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-amber-400 transition-colors"
            >
              <Package className="h-4 w-4" />
              Download All (ZIP)
            </button>
          )}
        </header>

        {error && (
          <div
            role="alert"
            className="mb-4 flex items-center justify-between gap-3 rounded-lg bg-rose-500/10 border border-rose-500/35 px-4 py-3 text-xs text-rose-200"
          >
            <div className="flex items-center gap-2.5">
              <AlertCircle className="h-4 w-4 text-rose-400 shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-rose-300 hover:text-white underline shrink-0"
            >
              Zamknij
            </button>
          </div>
        )}

        {/* Upload zone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          onClick={() => fileInputRef.current?.click()}
          className={`mb-6 cursor-pointer rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors ${
            dragging
              ? 'border-amber-500 bg-amber-500/10'
              : 'border-white/15 bg-[#12161F] hover:border-white/30'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="video/mp4,.mp4"
            className="hidden"
            onChange={(e) => {
              if (e.target.files) handleFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <Upload className="mx-auto mb-3 h-8 w-8 text-amber-400" />
          {file ? (
            <p className="text-sm text-slate-200">
              {file.name} · {(file.size / (1024 * 1024)).toFixed(1)} MB
            </p>
          ) : (
            <p className="text-sm text-slate-300">
              Przeciągnij plik <span className="font-mono text-amber-300">.mp4</span> tutaj lub kliknij, aby wybrać
            </p>
          )}
          <p className="mt-1 text-xs text-slate-500">Cutscenki z gier, anime, filmy — do 1 GB</p>
        </div>

        {/* Controls */}
        <div className="mb-6 grid grid-cols-1 gap-4 rounded-2xl bg-[#12161F] border border-white/[0.08] p-5 sm:grid-cols-3">
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="min-score" className="text-slate-300 font-medium">Min Score</label>
              <span className="font-mono text-amber-300 tabular-nums">{config.minScore}</span>
            </div>
            <input
              id="min-score"
              type="range"
              min={0}
              max={100}
              step={1}
              value={config.minScore}
              onChange={(e) => setConfig((prev) => ({ ...prev, minScore: Number(e.target.value) }))}
              className="w-full accent-amber-500 cursor-pointer"
            />
            <p className="text-[11px] text-slate-500">Pomiń klipy poniżej wyniku (domyślnie 70)</p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="max-clips" className="text-slate-300 font-medium">Max klipów</label>
              <span className="font-mono text-amber-300 tabular-nums">{config.maxClips}</span>
            </div>
            <input
              id="max-clips"
              type="range"
              min={1}
              max={60}
              step={1}
              value={config.maxClips}
              onChange={(e) => setConfig((prev) => ({ ...prev, maxClips: Number(e.target.value) }))}
              className="w-full accent-amber-500 cursor-pointer"
            />
            <p className="text-[11px] text-slate-500">Liczba najlepszych klipów do eksportu</p>
          </div>

          <div className="space-y-2">
            <span className="block text-xs text-slate-300 font-medium">Audio</span>
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#0B0E14] p-1 border border-white/[0.07]">
              <button
                type="button"
                onClick={() => setConfig((prev) => ({ ...prev, audio: 'mute' }))}
                className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                  config.audio === 'mute'
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Mute
              </button>
              <button
                type="button"
                onClick={() => setConfig((prev) => ({ ...prev, audio: 'keep' }))}
                className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                  config.audio === 'keep'
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Keep SFX
              </button>
            </div>
            <p className="text-[11px] text-slate-500">Mute zalecane — pod VS edit wchodzi osobna muzyka</p>
          </div>
        </div>

        {/* Run button */}
        {file && !jobId && (
          <div className="mb-6">
            <button
              type="button"
              onClick={() => void uploadAndRun()}
              disabled={uploading || running}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-3 text-sm font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50 transition-colors"
            >
              {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
              {uploading ? `Przesyłanie... ${uploadProgress}%` : 'Wygeneruj klipy 9:16 (Shot Detection → Gemini → FFmpeg)'}
            </button>
          </div>
        )}

        {/* Pipeline status */}
        {(running || stage === 'done' || stage === 'error') && (
          <div className="mb-6 rounded-2xl bg-[#12161F] border border-white/[0.08] p-5">
            <div className="mb-4 flex items-center gap-2">
              <Film className="h-4 w-4 text-amber-400" />
              <h2 className="text-sm font-semibold text-slate-200">Pipeline</h2>
              <span className="ml-auto text-xs text-slate-400">{message}</span>
            </div>
            <ol className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {STAGE_ORDER.map((s, i) => {
                const idx = stage === 'error' ? 0 : (STAGE_ORDER as readonly string[]).indexOf(stage);
                const isDone = i < idx;
                const isActive = stage === s;
                const isError = stage === 'error' && i === 0;
                return (
                  <li
                    key={s}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                      isError
                        ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                        : isDone || stage === 'done'
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                        : isActive
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                        : 'border-white/[0.06] text-slate-500'
                    }`}
                  >
                    {isError ? (
                      <AlertCircle className="h-4 w-4" />
                    ) : isDone || stage === 'done' ? (
                      <CheckCircle2 className="h-4 w-4" />
                    ) : isActive ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      STAGE_ICONS[s]
                    )}
                    <span>{STAGE_LABELS[s]}</span>
                  </li>
                );
              })}
            </ol>
          </div>
        )}

        {/* Gallery */}
        {stage === 'done' && (
          <section>
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-200">
                Klipy 9:16 <span className="text-slate-500">({visibleClips.length})</span>
              </h2>
              <button
                type="button"
                onClick={() => void downloadZip()}
                className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                Download All (ZIP)
              </button>
            </div>
            {visibleClips.length === 0 ? (
              <p className="text-xs text-slate-500">Brak klipów spełniających kryteria.</p>
            ) : (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {visibleClips.map((clip) => (
                  <ClipCard key={clip.id} clip={clip} onRemove={() => removeClip(clip.id)} />
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

function ClipCard({
  clip,
  onRemove,
}: {
  clip: VsClip & { streamUrl?: string };
  onRemove: () => void;
}) {
  const badge = VS_CATEGORY_BADGES[clip.category as VsCategory] ?? clip.category;
  const jobIdFromUrl = clip.streamUrl?.split('/').slice(-2, -1)[0] ?? '';
  return (
    <div className="group relative overflow-hidden rounded-xl bg-[#12161F] border border-white/[0.08]">
      <div className="aspect-[9/16] w-full overflow-hidden bg-black">
        <video
          src={clip.streamUrl}
          muted
          loop
          playsInline
          preload="metadata"
          onMouseEnter={(e) => {
            void e.currentTarget.play();
          }}
          onMouseLeave={(e) => {
            e.currentTarget.pause();
            e.currentTarget.currentTime = 0;
          }}
          className="h-full w-full object-cover"
        />
      </div>
      <div className="absolute left-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
        {badge}
      </div>
      <div className="absolute right-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[10px] text-slate-100">
        {clip.vs_score}
      </div>
      <button
        type="button"
        onClick={onRemove}
        aria-label="Usuń klip"
        className="absolute bottom-1.5 right-1.5 rounded-md bg-black/60 p-1 text-slate-300 hover:text-rose-300 transition-colors"
      >
        <X className="h-3.5 w-3.5" />
      </button>
      <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-[10px] text-slate-400">
        <span className="truncate">{clip.filename}</span>
        <a
          href={`/api/clips/${jobIdFromUrl}/${clip.filename}/download`}
          download
          className="shrink-0 text-amber-400 hover:text-amber-300"
          title="Pobierz pojedynczy klip"
        >
          <Download className="h-3.5 w-3.5" />
        </a>
      </div>
    </div>
  );
}