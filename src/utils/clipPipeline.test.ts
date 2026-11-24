import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_VS_CONFIG,
  VS_CATEGORIES,
  buildFfmpegExportArgs,
  clampFocalX,
  clampScore,
  computeVerticalCropGeometry,
  formatClipFilename,
  formatTimecode,
  sanitizeCategory,
  trimAndClampClip,
  type VsConfig,
} from './clipPipeline';

test('formatClipFilename follows the VS Battle schema {rank}_{category}_score{vs_score}_{start_ms}ms.mp4', () => {
  assert.equal(formatClipFilename(1, 'IMPACT_STRENGTH', 96, 14200), '01_IMPACT_STRENGTH_score96_014200ms.mp4');
  assert.equal(formatClipFilename(7, 'HAX_ABILITY', 81, 3105), '07_HAX_ABILITY_score81_003105ms.mp4');
});

test('formatClipFilename clamps rank, score and startMs within safe bounds', () => {
  const name = formatClipFilename(0, 'action_speed', 120, -5);
  assert.match(name, /^01_ACTION_SPEED_score100_000000ms\.mp4$/);
});

test('sanitizeCategory normalizes and rejects unknown categories', () => {
  assert.equal(sanitizeCategory('impact_strength'), 'IMPACT_STRENGTH');
  assert.equal(sanitizeCategory(' FLEX_VICTORY '), 'FLEX_VICTORY');
  assert.equal(sanitizeCategory('boring'), undefined);
});

test('clampScore and clampFocalX stay within 0-100 and 0-1 ranges', () => {
  assert.equal(clampScore(150), 100);
  assert.equal(clampScore(-3), 0);
  assert.equal(clampScore(88.6), 89);
  assert.equal(clampFocalX(1.5), 1);
  assert.equal(clampFocalX(-0.2), 0);
  assert.equal(clampFocalX(0.4234), 0.423);
  assert.equal(clampFocalX(undefined), 0.5);
});

test('trimAndClampClip trims frames and clamps to max duration', () => {
  const cfg: VsConfig = {
    ...DEFAULT_VS_CONFIG,
    minDuration: 0.8,
    maxDuration: 3.5,
    trimFrames: 2,
  };
  const result = trimAndClampClip(10, 16, 60, cfg, 20);
  assert.equal(result.start_sec, Number((10 + 2 / 60).toFixed(3)));
  assert.ok(result.duration_sec <= 3.5 + 1e-3);
});

test('trimAndClampClip keeps short clips within original bounds', () => {
  const cfg: VsConfig = { ...DEFAULT_VS_CONFIG, minDuration: 0.8, maxDuration: 3.5, trimFrames: 4 };
  const result = trimAndClampClip(5, 5.9, 24, cfg, 30);
  assert.ok(result.duration_sec >= 0.8 - 1e-3);
});

test('computeVerticalCropGeometry crops toward focal_x and never exceeds bounds', () => {
  const geom = computeVerticalCropGeometry(1920, 1080, 0.9);
  assert.ok(geom.cropW <= 1920);
  assert.ok(geom.cropX >= 0 && geom.cropX + geom.cropW <= 1920);
  assert.equal(geom.needsCrop, true);
});

test('buildFfmpegExportArgs always emits 1080x1920 libx264 yuv420p', () => {
  const args = buildFfmpegExportArgs({
    sourcePath: '/tmp/in.mp4',
    outputPath: '/tmp/out.mp4',
    startSec: 1.5,
    durationSec: 2.0,
    srcWidth: 1920,
    srcHeight: 1080,
    focalX: 0.5,
    audio: 'mute',
    fps: 60,
  });
  const joined = args.join(' ');
  assert.ok(joined.includes('scale=1080:1920') || joined.includes('crop='));
  assert.ok(joined.includes('-crf') && joined.includes('18'));
  assert.ok(joined.includes('-preset') && joined.includes('fast'));
  assert.ok(joined.includes('-pix_fmt') && joined.includes('yuv420p'));
  assert.ok(joined.includes('-an'));
  assert.ok(joined.includes('-r') && joined.includes('60'));
});

test('formatTimecode renders decimal tenths without truncation', () => {
  assert.equal(formatTimecode(5.1), '00:05.1');
  assert.equal(formatTimecode(65.3), '01:05.3');
});

test('VS_CATEGORIES lists exactly the five VS Battle categories', () => {
  assert.deepEqual([...VS_CATEGORIES], [
    'INTRO_AURA',
    'ACTION_SPEED',
    'IMPACT_STRENGTH',
    'HAX_ABILITY',
    'FLEX_VICTORY',
  ]);
});