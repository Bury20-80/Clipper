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

interface JobState {
  status: 'queued' | 'running' | 'done' | 'error';
  stage: 'detection' | 'vlm' | 'render' | 'done' | 'error';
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

function resolvePython(): { cmd: string; args: string[] } {
  // Prefer the project-local venv, then system python, then py launcher.
  const local = path.resolve(process.cwd(), '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(local)) {
    return { cmd: local, args: ['-m', 'src.main'] };
  }
  if (process.platform === 'win32') {
    return { cmd: 'python', args: ['-m', 'src.main'] };
  }
  return { cmd: 'python3', args: ['-m', 'src.main'] };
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
function runPythonPipeline(jobId: string, videoPath: string, config: VsConfig): void {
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
    const resultPath = path.join(jobDir, 'result.json');
    try {
      const raw = JSON.parse(fs.readFileSync(resultPath, 'utf-8')) as {
        source_video?: AnalysisPayload['metadata'];
        video_summary?: string;
        clips?: Array<Parameters<typeof serializeClip>[0]>;
        total_shots_detected?: number;
      };
      const clips = (raw.clips ?? []).map(serializeClip).sort((a, b) => b.vs_score - a.vs_score);
      state.clips = clips;
      state.metadata = raw.source_video ?? null;
      state.status = 'done';
      state.stage = 'done';
      state.progress = 100;
      state.message = `Gotowe: ${clips.length} klipów 9:16.`;
    } catch (e) {
      state.status = 'error';
      state.stage = 'error';
      state.message = `Nie udało się odczytać wyniku: ${e instanceof Error ? e.message : String(e)}`;
    }
  });
}

function createApp(): express.Express {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // --- Upload ---
  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
      filename: (_req, file, cb) => {
        const id = crypto.randomBytes(16).toString('hex');
        cb(null, `${id}${path.extname(file.originalname).toLowerCase() || '.mp4'}`);
      },
    }),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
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

  app.post('/api/upload', upload.single('file'), async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'Brak pliku w uploadzie.' });
      return;
    }
    try {
      const videoId = path.basename(req.file.filename, path.extname(req.file.filename));
      const metadata = await probeVideo(req.file.path, videoId, req.file.originalname);
      res.json({ videoId, metadata });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Błąd odczytu pliku.' });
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
    setImmediate(() => runPythonPipeline(jobId, videoPath, cfg));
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
    const jobDir = path.join(JOBS_DIR, req.params.id);
    const zip = new JSZip();
    for (const clip of job.clips) {
      const filePath = path.join(jobDir, clip.filename);
      if (fs.existsSync(filePath)) {
        zip.file(clip.filename, fs.readFileSync(filePath));
      }
    }
    const buffer = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="vs_battle_9x16_clips.zip"');
    res.send(Buffer.from(buffer));
  });
}

async function start(): Promise<void> {
  await ensureDirs();
  const app = createApp();
  createStaticServe(app);
  createDownloadRoutes(app);

  const port = PORT;
  const server = http.createServer(app);

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: { port: 5173 } },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(port, () => {
    // eslint-disable-next-line no-console
    console.log(`Semantic Video Clipper (VS Battle) ready on http://localhost:${port}`);
  });
}

void start();