"""Python CLI entrypoint for Semantic Video Clipper (VS Battle).

Pipeline: MP4 -> PySceneDetect -> Gemini scoring -> 9:16 FFmpeg export.

The Node/Express server spawns this script with:
  python -m src.main <input.mp4> <output_dir> --min-score 70 --max-clips 15 \
      --audio mute --min-duration 0.8 --max-duration 3.5 --fps 0 --trim-frames 2
It writes `result.json` into <output_dir> and exits 0 on success.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .clip_exporter import (
    export_clips,
    prepare_clips,
    probe_video_metadata,
    write_result,
)
from .scene_detector import PySceneDetectDetector
from .schemas import PipelineConfig
from .vlm_analyzer import get_analyzer


def run_pipeline(
    video_path: Path,
    output_dir: Path,
    config: PipelineConfig,
) -> Path:
    """Run the full VS Battle pipeline and return the result.json path."""
    video_path = video_path.resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    # 1. Probe source metadata.
    metadata = probe_video_metadata(video_path)

    # 2. Shot detection (PySceneDetect).
    print("[DETECT] Running PySceneDetect shot detection...", file=sys.stderr, flush=True)
    detector = PySceneDetectDetector(
        adaptive_threshold=config.adaptive_threshold,
        min_scene_len_frames=config.min_scene_len,
    )
    shots = detector.detect(str(video_path))
    if not shots:
        raise RuntimeError("PySceneDetect found no usable shots in the video.")

    # 3. VLM scoring (Gemini) or local OpenCV heuristic fallback.
    analyzer = get_analyzer(model_name=config.gemini_model)
    tags = analyzer.analyze_shots(str(video_path), shots, config)

    # 4. Filter / trim / rank.
    clips, rejected = prepare_clips(video_path, shots, tags, metadata, config)

    # 5. Export 9:16 clips via FFmpeg.
    print(f"[EXPORT] Rendering {len(clips)} clips (9:16) via FFmpeg...", file=sys.stderr, flush=True)
    export_clips(
        source_path=video_path,
        output_dir=output_dir,
        clips=clips,
        src_width=metadata.width,
        src_height=metadata.height,
        config=config,
        has_audio=metadata.has_audio,
    )

    summary = (
        f"Detected {len(shots)} shots; {len(clips)} passed (vs_score >= {config.min_score})."
    )
    return write_result(
        output_dir=output_dir,
        metadata=metadata,
        config=config,
        video_summary=summary,
        shots=shots,
        clips=clips,
        rejected=rejected,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="semantic-clipper")
    parser.add_argument("video", type=Path, help="Input MP4 path.")
    parser.add_argument("output_dir", type=Path, help="Output directory for clips + result.json.")
    parser.add_argument("--min-score", type=int, default=70, help="Minimum vs_score (0-100).")
    parser.add_argument("--max-clips", type=int, default=15, help="Maximum number of clips.")
    parser.add_argument("--audio", choices=["mute", "keep"], default="mute")
    parser.add_argument("--min-duration", type=float, default=0.8)
    parser.add_argument("--max-duration", type=float, default=3.5)
    parser.add_argument("--fps", type=float, default=0.0, help="Force output FPS (0 = source).")
    parser.add_argument("--trim-frames", type=int, default=2)
    parser.add_argument("--gemini-model", default="gemini-2.5-flash")

    args = parser.parse_args(argv)

    if not args.video.exists():
        print(f"Input video not found: {args.video}", file=sys.stderr)
        return 2

    config = PipelineConfig(
        min_score=args.min_score,
        max_clips=args.max_clips,
        audio=args.audio,
        min_duration=args.min_duration,
        max_duration=args.max_duration,
        fps=args.fps,
        trim_frames=args.trim_frames,
        gemini_model=args.gemini_model,
    )

    try:
        result_path = run_pipeline(args.video, args.output_dir, config)
    except Exception as exc:  # noqa: BLE001
        print(f"Pipeline failed: {exc}", file=sys.stderr)
        return 1

    print(f"Done. result.json at {result_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())