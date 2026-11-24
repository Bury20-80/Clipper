"""Frame-accurate FFmpeg exporter, ranking, edge trimming, and result.json writer.

Scope: take scored VS Battle shots, trim junk edges, rank by vs_score,
apply smart 9:16 crop centered on focal_x, and render 1080x1920 libx264 clips.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Callable

from .scene_detector import compute_frame_metrics, estimate_focal_x_fallback
from .schemas import (
    ExportableClip,
    PipelineConfig,
    PipelineResult,
    VideoMetadata,
    VsTaggedShot,
    sanitize_category,
)


def ensure_ffmpeg_available() -> None:
    """Verify ffmpeg and ffprobe are on PATH."""
    missing = [b for b in ("ffmpeg", "ffprobe") if shutil.which(b) is None]
    if missing:
        raise RuntimeError(
            f"Required media binary not found in PATH: {', '.join(missing)}. "
            "Install FFmpeg with: winget install --id Gyan.FFmpeg -e"
        )


def probe_video_metadata(video_path: Path) -> VideoMetadata:
    """Extract duration, resolution, FPS, and audio stream presence via ffprobe."""
    ensure_ffmpeg_available()
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(video_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"ffprobe failed for {video_path}: {proc.stderr.strip()}")

    payload = json.loads(proc.stdout)
    streams = payload.get("streams", [])
    video_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    if video_stream is None:
        raise RuntimeError(f"No video stream found in {video_path}")

    has_audio = any(s.get("codec_type") == "audio" for s in streams)
    raw_fps = video_stream.get("avg_frame_rate") or video_stream.get("r_frame_rate") or "0/1"
    num_str, _, den_str = raw_fps.partition("/")
    fps = float(num_str) / float(den_str) if den_str and float(den_str) > 0 else 0.0
    duration_sec = float(payload.get("format", {}).get("duration") or video_stream.get("duration") or 0.0)

    return VideoMetadata(
        source_path=str(video_path.resolve()),
        duration_sec=round(duration_sec, 3),
        fps=round(fps, 3),
        width=int(video_stream.get("width") or 0),
        height=int(video_stream.get("height") or 0),
        has_audio=has_audio,
    )


def format_clip_filename(rank: int, category: str, vs_score: int, start_ms: int) -> str:
    """{rank:02d}_{category}_score{vs_score}_{start_ms}ms.mp4"""
    cat = sanitize_category(category) or "INTRO_AURA"
    return f"{rank:02d}_{cat}_score{vs_score}_{start_ms}ms.mp4"


def _trim_and_clamp(
    start_sec: float,
    end_sec: float,
    fps: float,
    config: PipelineConfig,
    video_duration: float,
) -> tuple[float, float]:
    safe_fps = fps if fps > 0 else 24.0
    frame = 1.0 / safe_fps
    trim = min(frame * config.trim_frames, (end_sec - start_sec) / 3.0)
    start = max(0.0, start_sec + trim)
    end = min(video_duration, end_sec - trim)
    if end - start > config.max_duration:
        end = start + config.max_duration
    if end > video_duration:
        end = video_duration
        start = max(0.0, end - config.max_duration)
    if end - start < config.min_duration:
        start = max(0.0, start_sec)
        end = min(video_duration, end_sec)
    final_start = max(0.0, start)
    final_end = min(video_duration, max(final_start + 0.05, end))
    return round(final_start, 3), round(final_end, 3)


def prepare_clips(
    video_path: Path,
    shots: list,
    tags: list[VsTaggedShot],
    metadata: VideoMetadata,
    config: PipelineConfig,
) -> tuple[list[ExportableClip], list[VsTaggedShot]]:
    """Filter, score, trim, rank, and name exportable clips."""
    exportable: list[ExportableClip] = []
    rejected: list[VsTaggedShot] = []
    usable = [
        (shot, tag)
        for shot, tag in zip(shots, tags)
        if tag.is_usable and tag.vs_score >= config.min_score
    ]

    # Sort by score descending, keep at most max_clips.
    usable.sort(key=lambda pair: pair[1].vs_score, reverse=True)
    usable = usable[: config.max_clips]

    for rank, (shot, tag) in enumerate(usable, start=1):
        start_sec, end_sec = _trim_and_clamp(
            shot.start_sec, shot.end_sec, metadata.fps, config, metadata.duration_sec
        )
        duration = round(end_sec - start_sec, 3)
        if duration < config.min_duration:
            rejected.append(tag)
            continue
        start_ms = int(round(start_sec * 1000))

        lap: float | None = None
        luma: float | None = None
        try:
            lap, luma, _black = compute_frame_metrics(str(video_path), start_sec, end_sec)
        except Exception:  # noqa: BLE001
            lap = luma = None

        focal_x = tag.focal_x
        if focal_x < 0.001 or abs(focal_x - 0.5) < 0.001:
            # VLM returned no decisive focal point — fall back to motion/face center.
            focal_x = estimate_focal_x_fallback(str(video_path), start_sec, end_sec)

        filename = format_clip_filename(rank, tag.category, tag.vs_score, start_ms)
        exportable.append(
            ExportableClip(
                rank=rank,
                category=sanitize_category(tag.category) or "INTRO_AURA",
                vs_score=tag.vs_score,
                focal_x=round(focal_x, 3),
                start_sec=start_sec,
                end_sec=end_sec,
                duration_sec=duration,
                start_ms=start_ms,
                filename=filename,
                description=tag.description,
                subject=tag.subject,
                sharpness_laplacian=lap,
                mean_luma=luma,
            )
        )

    all_rejected = [t for t in tags if not t.is_usable or t.vs_score < config.min_score]
    return exportable, all_rejected


def _compute_vertical_crop(
    src_width: int,
    src_height: int,
    focal_x: float,
    out_w: int = 1080,
    out_h: int = 1920,
) -> tuple[int, int, int, int] | None:
    """Return (crop_w, crop_h, crop_x, crop_y) on the original frame."""
    if src_width <= 0 or src_height <= 0:
        return None
    target_ar = out_w / out_h
    src_ar = src_width / src_height
    if src_ar >= target_ar:
        base_h = src_height
        base_w = src_height * target_ar
    else:
        base_w = src_width
        base_h = src_width / target_ar

    crop_w = max(2, min(src_width, int(round(base_w)) - (int(round(base_w)) % 2)))
    crop_h = max(2, min(src_height, int(round(base_h)) - (int(round(base_h)) % 2)))
    fx = max(0.0, min(1.0, focal_x))
    crop_x = max(0, min(src_width - crop_w, int(round(fx * src_width - crop_w / 2.0))))
    crop_y = max(0, min(src_height - crop_h, int(round((src_height - crop_h) / 2.0))))
    return crop_w, crop_h, crop_x, crop_y


def _build_ffmpeg_cut_cmd(
    source_path: Path,
    output_path: Path,
    clip: ExportableClip,
    src_width: int,
    src_height: int,
    config: PipelineConfig,
    has_audio: bool,
) -> list[str]:
    duration = max(0.05, clip.duration_sec)
    cmd = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        f"{clip.start_sec:.3f}",
        "-i",
        str(source_path),
        "-t",
        f"{duration:.3f}",
    ]

    crop = _compute_vertical_crop(src_width, src_height, clip.focal_x)
    if crop is not None:
        cw, ch, cx, cy = crop
        cmd.extend(
            [
                "-vf",
                f"crop={cw}:{ch}:{cx}:{cy},scale=1080:1920:flags=lanczos,setsar=1",
            ]
        )
    else:
        cmd.extend(
            [
                "-vf",
                "scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,"
                "crop=1080:1920,setsar=1",
            ]
        )

    cmd.extend(["-c:v", "libx264", "-crf", "18", "-preset", "fast", "-pix_fmt", "yuv420p"])

    if config.fps > 0:
        cmd.extend(["-r", f"{config.fps:.2f}"])

    if config.audio == "mute" or not has_audio:
        cmd.append("-an")
    else:
        cmd.extend(["-c:a", "aac", "-b:a", "192k"])

    cmd.extend(["-movflags", "+faststart", str(output_path)])
    return cmd


def export_clips(
    source_path: Path,
    output_dir: Path,
    clips: list[ExportableClip],
    src_width: int,
    src_height: int,
    config: PipelineConfig,
    has_audio: bool,
    on_clip_done: Callable[[int, int, str], None] | None = None,
) -> None:
    """Render all exportable clips to 1080x1920 via FFmpeg."""
    ensure_ffmpeg_available()
    output_dir.mkdir(parents=True, exist_ok=True)
    for idx, clip in enumerate(clips, start=1):
        out_path = output_dir / clip.filename
        cmd = _build_ffmpeg_cut_cmd(
            source_path, out_path, clip, src_width, src_height, config, has_audio
        )
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0 or not out_path.exists():
            raise RuntimeError(
                f"FFmpeg export failed for {clip.filename}: {proc.stderr.strip()}"
            )
        if on_clip_done is not None:
            on_clip_done(idx, len(clips), clip.filename)


def write_result(
    output_dir: Path,
    metadata: VideoMetadata,
    config: PipelineConfig,
    video_summary: str,
    shots: list,
    clips: list[ExportableClip],
    rejected: list[VsTaggedShot],
) -> Path:
    """Write result.json describing the pipeline outcome."""
    result = PipelineResult(
        source_video=metadata,
        pipeline_config=config,
        video_summary=video_summary,
        total_shots_detected=len(shots),
        total_exported=len(clips),
        clips=clips,
        rejected_shots=rejected,
    )
    path = output_dir / "result.json"
    path.write_text(result.model_dump_json(indent=2), encoding="utf-8")
    return path