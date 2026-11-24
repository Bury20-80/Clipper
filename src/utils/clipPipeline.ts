/**
 * Domain logic for Semantic Video Clipper — VS Battle MP4 → 9:16 clips.
 *
 * This module is deliberately narrow. Everything here serves a single workflow:
 *   Upload MP4 -> Shot Detection (PySceneDetect) -> VLM Scoring (Gemini)
 *   -> Smart 9:16 Crop & Export (FFmpeg) -> Preview / Download ZIP
 *
 * Key concepts:
 *  - `VsCategory` — the five VS Battle edit categories a shot can be tagged as.
 *  - `vs_score` (0–100) — normalized edit usefulness returned by the VLM.
 *  - `focal_x` (0.0–1.0) — normalized horizontal center of the subject/action
 *    used to drive the smart 9:16 crop (fallback 0.5).
 */

export type VsCategory =
  | 'INTRO_AURA'
  | 'ACTION_SPEED'
  | 'IMPACT_STRENGTH'
  | 'HAX_ABILITY'
  | 'FLEX_VICTORY';

export const VS_CATEGORIES: readonly VsCategory[] = [
  'INTRO_AURA',
  'ACTION_SPEED',
  'IMPACT_STRENGTH',
  'HAX_ABILITY',
  'FLEX_VICTORY',
] as const;

export const VS_CATEGORY_LABELS: Record<VsCategory, string> = {
  INTRO_AURA: 'Intro / Aura',
  ACTION_SPEED: 'Speed / Dash',
  IMPACT_STRENGTH: 'Impact',
  HAX_ABILITY: 'Hax / Ultimate',
  FLEX_VICTORY: 'Flex / Victory',
};

/** Short uppercase badge shown on gallery cards. */
export const VS_CATEGORY_BADGES: Record<VsCategory, string> = {
  INTRO_AURA: 'INTRO',
  ACTION_SPEED: 'SPEED',
  IMPACT_STRENGTH: 'IMPACT',
  HAX_ABILITY: 'HAX',
  FLEX_VICTORY: 'FLEX',
};

export type AudioMode = 'mute' | 'keep';

export interface VsConfig {
  /** Minimum vs_score (0–100) for a clip to be exported. Default 70. */
  minScore: number;
  /** Maximum number of ranked clips to keep. Default 15. */
  maxClips: number;
  /** Mute audio (recommended for VS edits) or keep original SFX. */
  audio: AudioMode;
  /** Minimum clip duration in seconds (0.8 default). */
  minDuration: number;
  /** Maximum clip duration in seconds (3.5 default). */
  maxDuration: number;
  /** Force output FPS. 0 = preserve source FPS. */
  fps: number;
  /** Trim `trimFrames` frames from each edge of a shot before export. */
  trimFrames: number;
}

export const DEFAULT_VS_CONFIG: VsConfig = {
  minScore: 70,
  maxClips: 15,
  audio: 'mute',
  minDuration: 0.8,
  maxDuration: 3.5,
  fps: 0,
  trimFrames: 2,
};

export interface VideoMetadata {
  videoId: string;
  filename: string;
  durationSec: number;
  fps: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

export interface VsClip {
  /** Stable id used by the frontend gallery. */
  id: string;
  /** Rank after sorting by vs_score descending (1-based). */
  rank: number;
  category: VsCategory;
  vs_score: number;
  focal_x: number;
  start_sec: number;
  end_sec: number;
  duration_sec: number;
  /** Final export filename (already edge-trimmed). */
  filename: string;
  description: string;
  subject: string;
  sharpness_laplacian: number | null;
  mean_luma: number | null;
}

export interface AnalysisPayload {
  metadata: VideoMetadata;
  videoSummary: string;
  shots: Array<{ start_sec: number; end_sec: number }>;
  clips: VsClip[];
}

export function sanitizeCategory(raw?: string | null): VsCategory | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (VS_CATEGORIES as readonly string[]).includes(cleaned)
    ? (cleaned as VsCategory)
    : undefined;
}

export function clampScore(raw?: number | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.round(Math.max(0, Math.min(100, n)));
}

export function clampFocalX(raw?: number | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0.5;
  return Number(Math.max(0, Math.min(1, n)).toFixed(3));
}
export function formatClipFilename(
  rank: number,
  category: VsCategory | (string & {}),
  vsScore: number,
  startMs: number
): string {
  const r = String(Math.max(1, Math.floor(rank))).padStart(2, '0');
  const cat = sanitizeCategory(category) ?? 'INTRO_AURA';
  const score = clampScore(vsScore);
  const ms = String(Math.max(0, Math.round(startMs))).padStart(6, '0');
  return `${r}_${cat}_score${score}_${ms}ms.mp4`;
}

export interface ClipGeometry {
  /** Crop rect on the ORIGINAL frame in pixels. */
  cropW: number;
  cropH: number;
  cropX: number;
  cropY: number;
  /** True when a horizontal crop toward `focal_x` is required. */
  needsCrop: boolean;
}

/**
 * Compute the 9:16 crop rectangle on the original frame, centered on `focalX`.
 * The window never leaves the frame boundary.
 */
export function computeVerticalCropGeometry(
  srcWidth: number,
  srcHeight: number,
  focalX = 0.5,
  outW = 1080,
  outH = 1920
): ClipGeometry {
  const sw = Math.max(2, Math.round(srcWidth || 1280));
  const sh = Math.max(2, Math.round(srcHeight || 720));
  const targetAr = outW / outH;

  let baseW: number;
  let baseH: number;
  if (sw / sh >= targetAr) {
    baseH = sh;
    baseW = sh * targetAr;
  } else {
    baseW = sw;
    baseH = sw / targetAr;
  }

  // Even dims for yuv420p.
  const roundW = Math.round(baseW);
  const roundH = Math.round(baseH);
  const cropW = Math.min(sw, Math.max(2, roundW - (roundW % 2)));
  const cropH = Math.min(sh, Math.max(2, roundH - (roundH % 2)));

  const fx = clampFocalX(focalX);
  let cropX = Math.round(fx * sw - cropW / 2);
  cropX = Math.max(0, Math.min(sw - cropW, cropX));
  const cropY = Math.max(0, Math.min(sh - cropH, Math.round((sh - cropH) / 2)));

  const needsCrop = cropW < sw || cropX > 0;
  return { cropW, cropH, cropX, cropY, needsCrop };
}

/**
 * Apply edge trimming (remove `trimFrames` frames from each edge) plus
 * duration clamping against the VS min/max range.
 */
export function trimAndClampClip(
  startSec: number,
  endSec: number,
  fps: number,
  config: VsConfig,
  videoDurationSec: number
): { start_sec: number; end_sec: number; duration_sec: number } {
  const safeFps = fps > 0 ? fps : 24;
  const frame = 1 / safeFps;
  const trimSec = Math.min(frame * config.trimFrames, (endSec - startSec) / 3);
  let start = Math.max(0, startSec + trimSec);
  let end = Math.min(videoDurationSec, endSec - trimSec);

  // Enforce max duration by keeping the leading window.
  if (end - start > config.maxDuration) {
    end = start + config.maxDuration;
  }
  if (end > videoDurationSec) {
    end = videoDurationSec;
    start = Math.max(0, end - config.maxDuration);
  }
  if (end - start < config.minDuration) {
    // Too short after trimming — widen back within the original bounds.
    start = Math.max(0, startSec);
    end = Math.min(videoDurationSec, endSec);
  }

  const finalStart = Number(Math.max(0, start).toFixed(3));
  const finalEnd = Number(
    Math.min(videoDurationSec, Math.max(finalStart + 0.05, end)).toFixed(3)
  );
  return {
    start_sec: finalStart,
    end_sec: finalEnd,
    duration_sec: Number((finalEnd - finalStart).toFixed(3)),
  };
}

/**
 * Build FFmpeg args for a single 9:16 VS Battle clip export.
 * Always 1080x1920, libx264, -crf 18, -preset fast, -pix_fmt yuv420p,
 * optional fps override and audio policy.
 */
export function buildFfmpegExportArgs(params: {
  sourcePath: string;
  outputPath: string;
  startSec: number;
  durationSec: number;
  srcWidth: number;
  srcHeight: number;
  focalX: number;
  fps?: number;
  audio: AudioMode;
}): string[] {
  const geom = computeVerticalCropGeometry(params.srcWidth, params.srcHeight, params.focalX);
  const args: string[] = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-ss',
    Math.max(0, params.startSec).toFixed(3),
    '-i',
    params.sourcePath,
    '-t',
    Math.max(0.05, params.durationSec).toFixed(3),
  ];

  if (geom.needsCrop) {
    args.push(
      '-vf',
      `crop=${geom.cropW}:${geom.cropH}:${geom.cropX}:${geom.cropY},scale=1080:1920:flags=lanczos,setsar=1`
    );
  } else {
    args.push(
      '-vf',
      `scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,setsar=1`
    );
  }

  args.push('-c:v', 'libx264', '-crf', '18', '-preset', 'fast', '-pix_fmt', 'yuv420p');

  const fps = Number(params.fps);
  if (fps > 0) {
    args.push('-r', String(fps));
  }

  if (params.audio === 'mute') {
    args.push('-an');
  } else {
    args.push('-c:a', 'aac', '-b:a', '192k');
  }

  args.push('-movflags', '+faststart', params.outputPath);
  return args;
}

export function formatTimecode(seconds: number): string {
  const totalTenths = Math.max(0, Math.round(seconds * 10));
  const tenths = totalTenths % 10;
  const totalSeconds = Math.floor(totalTenths / 10);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}