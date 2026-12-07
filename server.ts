import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import multer from 'multer';
import JSZip from 'jszip';
import { createServer as createViteServer } from 'vite';
import {
  formatClipFilename,
  type AnalysisPayload,
  type VsCategory,
  type VsClip,
  type VsConfig,
} from './src/utils/clipPipeline';

const PORT = Number(process.env.PORT || 3000);
const WORKSPACE_DIR = path.resolve(os.tmpdir(), 'vsbattle-workspace');
const UPLOADS_DIR = path.join(WORKSPACE_DIR, 'uploads');
const JOBS_DIR = path.join(WORKSPACE_DIR, 'jobs');

const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{3,64}$/;
const ALLOWED_MIME = new Set(['video/mp4', 'application/octet-stream']);
const ALLOWED_EXT = new Set(['.mp4']);

const MAX_UPLOAD_BYTES = 1 * 1024 * 1024 * 1024; // 1 GB
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB per chunk
const CHUNK_ID_RE = /^[a-zA-Z0-9_-]{3,64}$/;

/** Blokuje adresy lokalne/prywatne (ochrona przed SSRF w proxy audio). */
function isForbiddenHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (h === '0.0.0.0' || h === '::1' || h === '[::1]') return true;
  // IPv4 z literalami (np. 127.0.0.1)
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true; // link-local / metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  }
  return false;
}

interface JobState {
  status: 'queued' | 'running' | 'done' | 'error';
  stage: 'detection' | 'vlm' | 'render' | 'enhance' | 'done' | 'error';
  message: string;
  videoId: string;
  clips: VsClip[];
  metadata: AnalysisPayload['metadata'] | null;
  progress: number;
  startedAt: number;
}

const jobs = new Map<string, JobState>();

function ensureConfined(baseDir: string, target: string): string {
  const base = path.resolve(baseDir);
  const resolved = path.resolve(target);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
    throw new Error('Path escapes workspace directory');
  }
  return resolved;
}

function resolvePython(module = 'src.main'): { cmd: string; args: string[] } {
  // Prefer the project-local venv, then system python, then py launcher.
  const local = path.resolve(process.cwd(), '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(local)) {
    return { cmd: local, args: ['-m', module] };
  }
  if (process.platform === 'win32') {
    return { cmd: 'python', args: ['-m', module] };
  }
  return { cmd: 'python3', args: ['-m', module] };
}

function serializeClip(raw: {
  rank?: number;
  category?: string;
  vs_score?: number;
  focal_x?: number;
  start_sec?: number;
  end_sec?: number;
  duration_sec?: number;
  start_ms?: number;
  filename?: string;
  description?: string;
  subject?: string;
  sharpness_laplacian?: number | null;
  mean_luma?: number | null;
}): VsClip {
  const rank = Math.max(1, Math.floor(Number(raw.rank) || 1));
  const category = (String(raw.category || 'INTRO_AURA').toUpperCase()) as VsCategory;
  const vsScore = Math.max(0, Math.min(100, Math.round(Number(raw.vs_score) || 0)));
  const startMs = Math.max(0, Math.round(Number(raw.start_ms) || 0));
  const filename =
    typeof raw.filename === 'string' && raw.filename.endsWith('.mp4')
      ? raw.filename
      : formatClipFilename(rank, category, vsScore, startMs);
  return {
    id: filename.replace(/\.mp4$/, ''),
    rank,
    category,
    vs_score: vsScore,
    focal_x: Number(raw.focal_x) || 0.5,
    start_sec: Number(raw.start_sec) || 0,
    end_sec: Number(raw.end_sec) || 0,
    duration_sec: Number(raw.duration_sec) || 0,
    filename,
    description: String(raw.description || ''),
    subject: String(raw.subject || ''),
    sharpness_laplacian:
      raw.sharpness_laplacian == null ? null : Number(raw.sharpness_laplacian),
    mean_luma: raw.mean_luma == null ? null : Number(raw.mean_luma),
  };
}

async function ensureDirs(): Promise<void> {
  await Promise.all([
    fsp.mkdir(WORKSPACE_DIR, { recursive: true }),
    fsp.mkdir(UPLOADS_DIR, { recursive: true }),
    fsp.mkdir(JOBS_DIR, { recursive: true }),
  ]);
}

const execFileAsync = promisify(execFile);

async function probeVideo(filePath: string, videoId: string, filename: string): Promise<AnalysisPayload['metadata']> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }
  );
  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
      duration?: string;
    }>;
  };
  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  if (!videoStream) throw new Error('Plik nie zawiera strumienia wideo.');
  const hasAudio = streams.some((s) => s.codec_type === 'audio');
  const rawFps = videoStream.avg_frame_rate || videoStream.r_frame_rate || '24/1';
  const [numStr, denStr] = rawFps.split('/');
  const num = Number(numStr || 24);
  const den = Number(denStr || 1);
  const fps = den > 0 ? Number((num / den).toFixed(2)) : 24;
  const durationSec = Number(Number(parsed.format?.duration || videoStream.duration || 0).toFixed(2));
  return {
    videoId,
    filename,
    durationSec,
    fps,
    width: Number(videoStream.width || 1280),
    height: Number(videoStream.height || 720),
    hasAudio,
  };
}

function resolveUploadedPath(videoId: string): string {
  if (!VIDEO_ID_RE.test(videoId)) throw new Error('Nieprawidłowy identyfikator wideo.');
  const files = fs.readdirSync(UPLOADS_DIR);
  const match = files.find((f) => f.startsWith(`${videoId}.`));
  if (!match) throw new Error('Nie znaleziono pliku wideo.');
  return ensureConfined(UPLOADS_DIR, path.join(UPLOADS_DIR, match));
}
function runPythonPipeline(
  jobId: string,
  videoPath: string,
  config: VsConfig,
  enhance: boolean,
  enhanceScale: 2 | 4,
  enhanceModel: string,
  removeSubtitles: boolean
): void {
  const state = jobs.get(jobId);
  if (!state) return;
  state.status = 'running';
  state.stage = 'detection';
  state.message = 'Detekcja ujęć (PySceneDetect)...';

  const jobDir = path.join(JOBS_DIR, jobId);
  fs.mkdirSync(jobDir, { recursive: true });
  const { cmd, args: baseArgs } = resolvePython();
  const pyArgs = [
    ...baseArgs,
    videoPath,
    jobDir,
    '--min-score',
    String(config.minScore),
    '--max-clips',
    String(config.maxClips),
    '--audio',
    config.audio,
    '--min-duration',
    String(config.minDuration),
    '--max-duration',
    String(config.maxDuration),
    '--fps',
    String(config.fps),
    '--trim-frames',
    String(config.trimFrames),
  ];

  const child = spawn(cmd, pyArgs, {
    cwd: process.cwd(),
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let outBuf = '';
  let errBuf = '';
  child.stdout.on('data', (chunk: Buffer) => {
    outBuf += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    errBuf += text;
    if (/detect|scen|shot|frame/i.test(text)) {
      state.stage = 'detection';
    } else if (/gemini|vlm|score|tag/i.test(text)) {
      state.stage = 'vlm';
    } else if (/ffmpeg|render|export|crop/i.test(text)) {
      state.stage = 'render';
    }
  });

  child.on('error', (err) => {
    state.status = 'error';
    state.stage = 'error';
    state.message = `Nie udało się uruchomić Pythona: ${err.message}`;
  });

  child.on('close', (code) => {
    if (code !== 0) {
      state.status = 'error';
      state.stage = 'error';
      state.message = errBuf.trim().split('\n').pop() || 'Pipeline zakończył się błędem.';
      return;
    }
    let clips: VsClip[] = [];
    try {
      const resultPath = path.join(jobDir, 'result.json');
      const raw = JSON.parse(fs.readFileSync(resultPath, 'utf-8')) as {
        source_video?: AnalysisPayload['metadata'];
        video_summary?: string;
        clips?: Array<Parameters<typeof serializeClip>[0]>;
        total_shots_detected?: number;
      };
      clips = (raw.clips ?? []).map(serializeClip).sort((a, b) => b.vs_score - a.vs_score);
      state.clips = clips;
      state.metadata = raw.source_video ?? null;
    } catch (e) {
      state.status = 'error';
      state.stage = 'error';
      state.message = `Nie udało się odczytać wyniku: ${e instanceof Error ? e.message : String(e)}`;
      return;
    }

    if (clips.length === 0) {
      state.status = 'done';
      state.stage = 'done';
      state.progress = 100;
      state.message = 'Gotowe: brak klipów spełniających kryteria.';
      return;
    }

    if (enhance) {
      runEnhancePass(jobId, jobDir, clips, enhanceScale, enhanceModel, removeSubtitles);
    } else {
      state.status = 'done';
      state.stage = 'done';
      state.progress = 100;
      state.message = `Gotowe: ${clips.length} klipów 9:16.`;
    }
  });
}

function runEnhancePass(
  jobId: string,
  jobDir: string,
  clips: VsClip[],
  scale: 2 | 4,
  model: string,
  removeSubtitles: boolean
): void {
  const state = jobs.get(jobId);
  if (!state) return;

  state.stage = 'enhance';
  state.message = `Upscale + usuwanie napisów (Real-ESRGAN, ${scale}x)...`;

  const remaining = clips.map((c) => c.filename);

  const runNext = (): void => {
    const cur = jobs.get(jobId);
    if (!cur || cur.status === 'error') return;
    const filename = remaining.shift();
    if (!filename) {
      // All enhanced — finalize.
      cur.status = 'done';
      cur.stage = 'done';
      cur.progress = 100;
      cur.message = `Gotowe: ${clips.length} klipów (AI Upscale + usunięte napisy).`;
      return;
    }
    const inputPath = path.join(jobDir, filename);
    const outPath = path.join(jobDir, `${filename}.enhanced.mp4`);
    cur.message = `Upscale + usuwanie napisów: ${filename}...`;

    const { cmd, args } = resolvePython('src.enhance_clip');
    const pyArgs = [
      ...args,
      '--input',
      inputPath,
      '--output',
      outPath,
      '--scale',
      String(scale),
      '--model',
      model,
      '--vs-style',
    ];
    if (removeSubtitles) {
      pyArgs.push('--remove-subtitles');
    }
    const child = spawn(cmd, pyArgs, {
      cwd: process.cwd(),
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      // Rejestruj realny postęp etapu enhance z logów enhance_clip.py.
      const doneClip = clips.length - remaining.length;
      const base = Math.floor((doneClip / clips.length) * 100);
      const inpaint = text.match(/(?:Inpaint|Upscale|RENDER):\s*(\d+)\/(\d+)/i);
      if (inpaint) {
        const [n, tot] = [Number(inpaint[1]), Number(inpaint[2])];
        const pctInClip = tot > 0 ? Math.round((n / tot) * 100) : 100;
        const overall = Math.min(99, base + Math.floor(pctInClip / clips.length));
        cur.progress = overall;
      } else if (/\[1\/4\]|\[2\/4\]|\[3\/4\]|\[4\/4\]/.test(text)) {
        cur.stage = 'enhance';
      }
    });

    child.on('error', (err) => {
      cur.status = 'error';
      cur.stage = 'error';
      cur.message = `Nie udało się uruchomić enhance_clip.py: ${err.message}`;
    });

    child.on('close', (code) => {
      const st = jobs.get(jobId);
      if (!st) return;
      if (code !== 0) {
        st.status = 'error';
        st.stage = 'error';
        st.message = `Enhance nie powiódł się dla ${filename}.`;
        return;
      }
      if (fs.existsSync(outPath)) {
        // Zastąp oryginał wersją enhanced (streamUrl/gallery pozostają aktualne).
        fs.rmSync(inputPath, { force: true });
        fs.renameSync(outPath, inputPath);
      }
      runNext();
    });
  };

  runNext();
}

/**
 * Uruchamia natywny FFmpeg z podanymi argumentami (linia polecen dokladnie tak,
 * jak w ffmpeg.wasm) i zwraca kod wyjscia (0 = OK). Log bledow idzie do stderr serwera.
 */
function runFfmpeg(args: string[], timeoutMs = 10 * 60 * 1000): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', ...args], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let err = '';
    child.stderr?.on('data', (c: Buffer) => {
      err += c.toString();
      if (err.length > 4000) err = err.slice(-4000);
    });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stderr: `spawn: ${e.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && err.trim()) {
        // eslint-disable-next-line no-console
        console.error('ffmpeg:', err.trim().split('\n').slice(-3).join(' | '));
      }
      resolve({ code: code ?? -1, stderr: err });
    });
  });
}

function createApp(): express.Express {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // --- Audio proxy: pobiera BEZPOSREDNI plik/stream audio z URL i przekazuje
  // bajty 1:1 do przegladarki. Nie rekompresuje — zachowuje jakosc zrodla.
  // Sluzy tez do ominiecia CORS dla legalnych, publicznych plikow audio.
  // Uwaga: to NIE jest ekstraktor YouTube/Spotify/TikTok (lamałyby ToS). ---
  app.get('/api/audio-proxy', async (req, res) => {
    const raw = String(req.query.url || '');
    let target: URL;
    try {
      target = new URL(raw);
    } catch {
      res.status(400).json({ error: 'Nieprawidlowy URL.' });
      return;
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      res.status(400).json({ error: 'Dozwolone sa tylko adresy http(s).' });
      return;
    }
    // Ochrona SSRF: blokuj adresy lokalne / prywatne / metadata chmury.
    if (isForbiddenHost(target.hostname)) {
      res.status(403).json({ error: 'Ten adres hosta jest zablokowany.' });
      return;
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 30_000);
    try {
      const upstream = await fetch(target.toString(), {
        redirect: 'follow',
        signal: ac.signal,
        headers: { 'user-agent': 'StudioVideo/1.0 (+audio-proxy)', accept: '*/*' },
      });
      if (!upstream.ok || !upstream.body) {
        res.status(502).json({ error: `Zrodlo odrzucilo zadanie (${upstream.status}).` });
        return;
      }
      const ct = upstream.headers.get('content-type') || 'application/octet-stream';
      const len = upstream.headers.get('content-length');
      res.setHeader('Content-Type', ct);
      res.setHeader('X-Upstream-Type', ct);
      if (len) res.setHeader('Content-Length', len);
      res.setHeader('Cache-Control', 'no-store');
      if (upstream.body) {
        await pipeline(upstream.body as unknown as NodeJS.ReadableStream, res);
      } else {
        res.end();
      }
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Nie udalo sie pobrac audio.',
        });
      }
    } finally {
      clearTimeout(timer);
    }
  });


  // --- Upload (chunked, 0-100% progress, up to 1 GB) ---
  const chunkUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: UPLOAD_CHUNK_BYTES + 1024 * 1024, files: 1 },
    fileFilter: (_req, file, cb) => {
      const mimeOk = ALLOWED_MIME.has(file.mimetype);
      const ext = path.extname(file.originalname).toLowerCase();
      const extOk = ALLOWED_EXT.has(ext);
      if (!mimeOk || !extOk) {
        cb(new Error('Dozwolone są wyłącznie pliki MP4.'));
        return;
      }
      cb(null, true);
    },
  });

  // Zapisz pojedynczy chunk jako osobny plik tymczasowy `${videoId}.part.${index}`.
  // Celowo NIE używamy flags:'a' + start (Node ignoruje start przy append).
  app.post('/api/upload/chunk', chunkUpload.single('chunk'), async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'Brak chunk w uploadzie.' });
      return;
    }
    const videoId = String(req.body.videoId || '');
    const index = Number(req.body.index);
    if (!CHUNK_ID_RE.test(videoId) || !Number.isInteger(index) || index < 0) {
      res.status(400).json({ error: 'Nieprawidłowy videoId lub indeks chunk.' });
      return;
    }
    const chunkPath = path.join(UPLOADS_DIR, `${videoId}.part.${index}`);
    try {
      await fsp.writeFile(chunkPath, req.file.buffer);
      res.json({ ok: true, received: index });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Błąd zapisu chunk.' });
    }
  });

  // Sklej wszystkie części w docelowy .mp4 i usuń pliki .part.*.
  app.post('/api/upload/complete', async (req, res) => {
    const videoId = String(req.body.videoId || '');
    const filename = String(req.body.filename || 'video.mp4');
    const totalChunks = Number(req.body.chunks);
    const totalBytes = Number(req.body.total) || 0;
    if (!CHUNK_ID_RE.test(videoId) || !Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 256) {
      res.status(400).json({ error: 'Nieprawidłowe dane finalizacji.' });
      return;
    }
    if (totalBytes > MAX_UPLOAD_BYTES) {
      res.status(413).json({ error: 'Plik przekracza limit 1 GB.' });
      return;
    }
    const ext = path.extname(filename).toLowerCase() || '.mp4';
    if (!ALLOWED_EXT.has(ext)) {
      res.status(400).json({ error: 'Dozwolone są wyłącznie pliki MP4.' });
      return;
    }
    const finalPath = path.join(UPLOADS_DIR, `${videoId}${ext}`);
    const parts: string[] = [];
    let bytesWritten = 0;
    try {
      // Weryfikuj kompletność przed scalaniem.
      for (let i = 0; i < totalChunks; i++) {
        const p = path.join(UPLOADS_DIR, `${videoId}.part.${i}`);
        if (!fs.existsSync(p)) throw new Error(`Brakuje części ${i}.`);
        parts.push(p);
      }
      // Sekwencyjnie strumieniuj każdą część do docelowego pliku (pipeline).
      await fsp.rm(finalPath, { force: true });
      for (const part of parts) {
        await pipeline(fs.createReadStream(part), fs.createWriteStream(finalPath, { flags: 'a' }));
        bytesWritten += fs.statSync(part).size;
        fs.rmSync(part, { force: true }); // sprzątanie części po scaleniu
      }
      if (bytesWritten === 0) throw new Error('Plik wynikowy jest pusty.');
      const metadata = await probeVideo(finalPath, videoId, filename);
      res.json({ videoId, metadata });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Błąd scalania plików.' });
    }
  });

  // --- Analyze (run pipeline) ---
  app.post('/api/analyze', async (req, res) => {
    const videoId = String(req.body.videoId || '');
    let videoPath: string;
    try {
      videoPath = resolveUploadedPath(videoId);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Zły videoId.' });
      return;
    }
    const cfg: VsConfig = {
      minScore: Math.max(0, Math.min(100, Number(req.body.minScore) || 70)),
      maxClips: Math.max(1, Math.min(100, Number(req.body.maxClips) || 15)),
      audio: req.body.audio === 'keep' ? 'keep' : 'mute',
      minDuration: Math.max(0.2, Number(req.body.minDuration) || 0.8),
      maxDuration: Math.max(0.5, Number(req.body.maxDuration) || 3.5),
      fps: Math.max(0, Number(req.body.fps) || 0),
      trimFrames: Math.max(0, Math.min(8, Number(req.body.trimFrames) || 2)),
    };
    const enhance = Boolean(req.body.enhance);
    const enhanceScale: 2 | 4 = Number(req.body.enhanceScale) === 4 ? 4 : 2;
    // Model upscale (realesr-animevideov3 dla anime / realesrgan-x4plus dla realistycznych gier).
    const enhanceModel: string =
      req.body.enhanceModel === 'realesrgan-x4plus' ? 'realesrgan-x4plus' : 'realesr-animevideov3';
    const removeSubtitles: boolean = Boolean(req.body.removeSubtitles);
    if (cfg.maxDuration < cfg.minDuration) {
      res.status(400).json({ error: 'maxDuration nie może być mniejsze niż minDuration.' });
      return;
    }
    const jobId = crypto.randomBytes(12).toString('hex');
    jobs.set(jobId, {
      status: 'queued',
      stage: 'detection',
      message: 'Kolejkowanie pipeline\u0020...',
      videoId,
      clips: [],
      metadata: null,
      progress: 0,
      startedAt: Date.now(),
    });
    res.json({ jobId });
    setImmediate(() =>
      runPythonPipeline(jobId, videoPath, cfg, enhance, enhanceScale, enhanceModel, removeSubtitles)
    );
  });

  return app;
}

function createStaticServe(app: express.Express): void {
  app.use('/api/clips', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use('/api/clips', express.static(JOBS_DIR, { fallthrough: true }));
}
function createDownloadRoutes(app: express.Express): void {
  // --- Konwersja WebM -> MP4 natywnym FFmpeg (fallback eksportu z przegladarki) ---
  //
  // Dlaczego serwer: eksport w przegladarce nagrywa WebM (canvas + MediaRecorder),
  // a MP4 robi ffmpeg.wasm. Gdy WASM nie wystartuje albo zabraknie mu pamieci,
  // plik MP4 nie powstawal i nie bylo czego pobrac. Tutaj ten sam wynik powstaje
  // natywnym FFmpeg (szybko, bez limitow pamieci), a przegladarka tylko go pobiera.
  const CONVERT_DIR = path.join(WORKSPACE_DIR, 'convert');
  const CONVERT_ID_RE = /^[a-zA-Z0-9_-]{6,64}$/;
  const MAX_CONVERT_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
  const CONVERT_TTL_MS = 2 * 60 * 60 * 1000; // 2 h

  const cleanupConvert = (): void => {
    try {
      const now = Date.now();
      for (const f of fs.readdirSync(CONVERT_DIR)) {
        const p = path.join(CONVERT_DIR, f);
        const stat = fs.statSync(p);
        if (now - stat.mtimeMs > CONVERT_TTL_MS) fs.rmSync(p, { force: true });
      }
    } catch {
      /* niekrytyczne */
    }
  };
  cleanupConvert();
  setInterval(cleanupConvert, 30 * 60 * 1000).unref?.();

  // Przyjmuje surowe bajty nagrania (body: application/octet-stream) i zwraca
  // PRAWDZIWY MP4 (H.264 + AAC, yuv420p, faststart) pod `/api/convert/:id/mp4`.
  app.post('/api/convert/webm-to-mp4', express.raw({ type: () => true, limit: '2gb' }), async (req, res) => {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (body.length < 1024) {
      res.status(400).json({ error: 'Puste nagranie — nie ma czego konwertowac.' });
      return;
    }
    if (body.length > MAX_CONVERT_BYTES) {
      res.status(413).json({ error: 'Nagranie przekracza limit 2 GB.' });
      return;
    }
    await fsp.mkdir(CONVERT_DIR, { recursive: true });
    const id = crypto.randomBytes(12).toString('hex');
    const inPath = path.join(CONVERT_DIR, `${id}.src`);
    const outPath = path.join(CONVERT_DIR, `${id}.mp4`);
    const nameRaw = String(req.query.name || 'studio_video.mp4');
    const safeName = (nameRaw.replace(/[^a-zA-Z0-9_.-]/g, '_').replace(/\.mp4$/i, '') || 'studio_video') + '.mp4';
    try {
      await fsp.writeFile(inPath, body);
      // Ten sam zestaw argumentow, co transcodeWebmToMp4() w przegladarce;
      // audio zawsze istnieje (gdy nagranie go nie ma -> cicha sciezka AAC).
      const ff = await runFfmpeg([
        '-y',
        '-i', inPath,
        '-f', 'lavfi',
        '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
        '-map', '0:v:0',
        '-map', '1:a:0',
        '-c:v', 'libx264',
        '-preset', 'medium',
        '-crf', '21',
        '-pix_fmt', 'yuv420p',
        // -vf MUSI byc po wszystkich wejsciach (inaczej ffmpeg przypisze je do wejscia).
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-movflags', '+faststart',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-shortest',
        outPath,
      ]);
      if (ff.code !== 0 || !fs.existsSync(outPath) || fs.statSync(outPath).size < 1000) {
        const detail = ff.stderr.trim().split('\n').slice(-2).join(' | ');
        res.status(500).json({ error: `FFmpeg nie utworzyl MP4 (kod ${ff.code}). ${detail}` });
        return;
      }
      res.json({
        id,
        url: `/api/convert/${id}/mp4`,
        downloadUrl: `/api/convert/${id}/mp4?download=1&name=${encodeURIComponent(safeName)}`,
        filename: safeName,
        bytes: fs.statSync(outPath).size,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Blad konwersji do MP4.' });
    } finally {
      fs.rmSync(inPath, { force: true });
    }
  });

  app.get('/api/convert/:id/mp4', (req, res) => {
    const { id } = req.params;
    if (!CONVERT_ID_RE.test(id)) {
      res.status(400).json({ error: 'Nieprawidlowy identyfikator.' });
      return;
    }
    const filePath = path.join(CONVERT_DIR, `${id}.mp4`);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Plik MP4 wygasl lub nie istnieje — wyeksportuj ponownie.' });
      return;
    }
    const name = String(req.query.name || 'studio_video.mp4').replace(/[^a-zA-Z0-9_.-]/g, '_');
    const size = fs.statSync(filePath).size;
    const range = req.headers.range;
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Accept-Ranges', 'bytes');
    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="${name.endsWith('.mp4') ? name : name + '.mp4'}"`);
    }
    // Range: przegladarki (i odtwarzacze) uzywaja go do przewijania podgladu.
    const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (start > end || start >= size) {
        res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
      res.setHeader('Content-Length', String(end - start + 1));
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
    res.setHeader('Content-Length', String(size));
    fs.createReadStream(filePath).pipe(res);
  });

  // Job status (polling)
  app.get('/api/jobs/:id', (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Nie znaleziono zadania.' });
      return;
    }
    const jobDir = path.join(JOBS_DIR, req.params.id);
    const clipFiles = job.status === 'done' && fs.existsSync(jobDir)
      ? fs.readdirSync(jobDir).filter((f) => f.endsWith('.mp4'))
      : [];
    res.json({
      jobId: req.params.id,
      status: job.status,
      stage: job.stage,
      message: job.message,
      progress: job.progress,
      clips: job.clips.map((c) => ({
        ...c,
        streamUrl: `/api/clips/${req.params.id}/${c.filename}`,
      })),
      metadata: job.metadata,
      clipFiles,
    });
  });

  // Download a single clip as attachment
  app.get('/api/clips/:jobId/:filename/download', (req, res) => {
    const { jobId, filename } = req.params;
    if (!/^[a-zA-Z0-9_.-]+\.mp4$/.test(filename)) {
      res.status(400).json({ error: 'Nieprawidłowa nazwa pliku.' });
      return;
    }
    const jobDir = ensureConfined(JOBS_DIR, path.join(JOBS_DIR, jobId));
    const filePath = path.join(jobDir, filename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Nie znaleziono klipu.' });
      return;
    }
    res.download(filePath, filename);
  });

  // Download all clips as a ZIP bundle (built with JSZip)
  app.get('/api/jobs/:id/zip', async (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job || job.status !== 'done') {
      res.status(400).json({ error: 'Zadanie nie jest gotowe.' });
      return;
    }
    const jobDir = ensureConfined(JOBS_DIR, path.join(JOBS_DIR, req.params.id));
    const zip = new JSZip();
    for (const clip of job.clips) {
      const filePath = path.join(jobDir, clip.filename);
      if (fs.existsSync(filePath)) {
        zip.file(clip.filename, fs.readFileSync(filePath));
      }
    }
    // MP4 jest już skompresowany — STORE (bez DEFLATE) oszczędza RAM i CPU.
    const buffer = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'STORE',
    });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="vs_battle_9x16_clips.zip"');
    res.setHeader('Content-Length', String(buffer.length));
    res.send(Buffer.from(buffer));
  });
}

async function start(): Promise<void> {
  try {
    await startServer();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'EADDRINUSE') {
      // eslint-disable-next-line no-console
      console.error(
        `Port ${PORT} jest już zajęty. Zamknij poprzednią instancję ` +
          `(np. \`start-prod.ps1\`) albo ustaw inny PORT, np. \`PORT=3001 npm run dev\`.`
      );
      process.exit(1);
    }
    throw err;
  }
}

async function startServer(): Promise<void> {
  await ensureDirs();
  // Okresowo usuwaj porzucone części uploadu (.part.* starsze niż 2 h).
  const cleanupChunks = (): void => {
    try {
      const now = Date.now();
      for (const f of fs.readdirSync(UPLOADS_DIR)) {
        if (f.includes('.part.')) {
          const p = path.join(UPLOADS_DIR, f);
          const stat = fs.statSync(p);
          if (now - stat.mtimeMs > 2 * 60 * 60 * 1000) {
            fs.rmSync(p, { force: true });
          }
        }
      }
    } catch {
      /* niekrytyczne */
    }
  };
  cleanupChunks();
  setInterval(cleanupChunks, 30 * 60 * 1000);

  const app = createApp();
  // Diagnostyka (CLINE_DEBUG_HTTP=1): log wszystkich zadan HTTP — pozwala zobaczyc
  // dokladny URL kazdego 404, takze tych z wnetrza workera (importScripts/wasm).
  if (process.env.CLINE_DEBUG_HTTP === '1') {
    app.use((req, _res, next) => {
      const raw = req.originalUrl || req.url;
      const is404 = raw.includes('404');
      const line = `${is404 ? '[404?]' : '[req]'} ${req.method} ${raw} ua=${String(req.headers['user-agent'] || '').slice(0, 40)}\n`;
      try {
        fs.appendFileSync(path.resolve(process.cwd(), '.cline_http.log'), line);
      } catch {
        /* niekrytyczne */
      }
      next();
    });
  }
  createStaticServe(app);
  // Self-hosted ffmpeg.wasm core (ten sam origin -> brak problemu CSP/CORS i
  // brak zaleznosci od zewnetrznego CDN). Eksport MP4 dziala niezawodnie.
  app.use(
    '/ffmpeg-core',
    express.static(path.resolve(process.cwd(), 'node_modules/@ffmpeg/core/dist/umd'), {
      setHeaders: (resProm, filePath) => {
        if (filePath.endsWith('.wasm')) resProm.setHeader('Content-Type', 'application/wasm');
        if (filePath.endsWith('.js')) resProm.setHeader('Content-Type', 'text/javascript');
        resProm.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        // Rdzen jest importowany w worker (importScripts) — naglowki CORS/COEP
        // musza pozwolic na uzycie cross-origin isolation i zagniezdzonego wasm.
        resProm.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        resProm.setHeader('Access-Control-Allow-Origin', '*');
      },
    })
  );
  createDownloadRoutes(app);

  // Klasyczny worker ffmpeg.wasm (wlasna implementacja protokolu) — rozwiazuje
  // problem "failed to import ffmpeg-core.js", ktory blokowal eksport do MP4.
  // Plik `public/ffmpeg-worker.js` (ten sam kod co FFMPEG_WORKER_SOURCE) jest
  // serwowany bezposrednio, BEZ przepuszczania przez Vite/bundler: tylko wtedy
  // zostaje klasycznym workerem i `importScripts()` rdzenia UMD dziala.
  // Naglowki no-store: po aktualizacji workera przegladarka nie moze trzymac
  // starej, zepsutej kopii.
  app.get('/ffmpeg-worker.js', async (_req, res) => {
    const staticPath = path.resolve(process.cwd(), 'public/ffmpeg-worker.js');
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Access-Control-Allow-Origin', '*');
    try {
      if (fs.existsSync(staticPath)) {
        res.send(fs.readFileSync(staticPath, 'utf8'));
        return;
      }
      const { FFMPEG_WORKER_SOURCE } = await import('./src/video/ffmpegWorkerSource');
      res.send(FFMPEG_WORKER_SOURCE);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('Nie udalo sie wystawic workera ffmpeg:', err);
      res.status(500).type('text/plain').send('ffmpeg worker unavailable');
    }
  });

  const port = PORT;
  let vite: Awaited<ReturnType<typeof createViteServer>> | null = null;
  const server = http.createServer(app);

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    vite = await createViteServer({
      server: { middlewareMode: true, hmr: { port: 5173 } },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(port, () => {
    // eslint-disable-next-line no-console
    console.log(`Semantic Video Clipper (VS Battle) ready on http://localhost:${port}`);
  });

  // EADDRINUSE jest asynchroniczny - obsluz go takze na poziomie serwera HTTP,
  // zeby proces nie padal z surowym stack trace.
  server.once('error', (err: NodeJS.ErrnoException) => {
    // eslint-disable-next-line no-console
    console.error(
      err.code === 'EADDRINUSE'
        ? `Port ${PORT} jest już zajęty. Zamknij poprzednią instancję albo ustaw inny PORT.`
        : `Błąd serwera HTTP: ${err.message}`
    );
    void vite?.close();
    process.exit(1);
  });

  // Zamknij serwer HTTP i watcher Vite przy SIGINT/SIGTERM, zeby port nie
  // zostawal zajety przez wiszacy proces (EADDRINUSE przy kolejnym starcie).
  const shutdown = (signal: NodeJS.Signals): void => {
    // eslint-disable-next-line no-console
    console.log(`Received ${signal}, shutting down...`);
    server.close(() => process.exit(0));
    void vite?.close();
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

void start();