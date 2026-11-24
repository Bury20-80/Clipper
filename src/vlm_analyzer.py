"""Vision-Language Model analyzer (Gemini) for VS Battle shot scoring.

Each detected shot is scored by Gemini which returns:
  - category: one of INTRO_AURA / ACTION_SPEED / IMPACT_STRENGTH /
    HAX_ABILITY / FLEX_VICTORY
  - vs_score: 0-100 edit usefulness
  - focal_x: normalized horizontal subject center (0.0-1.0)
  - is_usable: false for boring shots (static dialog, text, black, blur)
"""
from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Callable, Protocol

import cv2
import numpy as np
from google import genai
from google.genai import types

from .schemas import DetectedShot, PipelineConfig, VsTaggedShot

VS_BATTLE_SYSTEM_PROMPT = """
You are a senior editor specializing in VS Battle edits for TikTok / Reels / Shorts.
Your job is to tag short action clips from game cutscenes, anime, or movies for a
fast-paced vertical (9:16) edit.

You must REJECT boring shots and keep ONLY shots that work in a VS Battle edit:
- ACCEPT (high vs_score, is_usable=true): dramatic character entrances, aura
  reveals, face/eye close-ups with a confident pose (INTRO_AURA); fast motion,
  dashes, dodges, weapon swings, dynamic camera (ACTION_SPEED); hits, impacts,
  explosions, environment destruction, impact frames (IMPACT_STRENGTH); powers,
  magic, special effects, ultimates (HAX_ABILITY); smiles, standing over an
  opponent, victory pose (FLEX_VICTORY).
- REJECT (low vs_score, is_usable=false): static dialogue scenes, on-screen text
  or subtitles, black screens, fade-to-black transitions, heavily blurred or
  motion-blurred frames, generic landscape pans without a focal character.

For every usable shot return:
  - category: one of INTRO_AURA | ACTION_SPEED | IMPACT_STRENGTH | HAX_ABILITY | FLEX_VICTORY
  - vs_score: integer 0-100 (higher = stronger for a VS Battle edit)
  - focal_x: float 0.0-1.0 = the horizontal center of the main character/action
    within the frame (used to pan the 9:16 crop onto the subject).
  - is_usable: boolean
  - description / subject: short.
For rejected shots set is_usable=false, vs_score below 40, and give a short reason.
"""


def build_vs_battle_prompt(config: PipelineConfig) -> str:
    lines = [
        "Tag the shot(s) below for a VS Battle 9:16 edit.",
        f"- Minimum usable vs_score for export is {config.min_score}.",
        f"- Target clip window {config.min_duration:.1f}s-{config.max_duration:.1f}s.",
    ]
    if config.max_duration <= 4.0:
        lines.append("- Prefer tight, punchy beats; long action scenes should be cut to the strongest fragment.")
    return "\n".join(lines)


def _retry_with_backoff(fn: Callable[[], object], max_attempts: int = 4, base_delay: float = 2.0) -> object:
    last_error: Exception | None = None
    for attempt in range(1, max_attempts + 1):
        try:
            return fn()
        except Exception as exc:  # noqa: BLE001
            last_error = exc
            message = str(exc).lower()
            retryable = any(
                token in message
                for token in (
                    "429",
                    "resource_exhausted",
                    "503",
                    "unavailable",
                    "overloaded",
                    "500",
                    "502",
                    "504",
                    "timeout",
                    "econnreset",
                )
            )
            if not retryable or attempt == max_attempts:
                raise
            time.sleep(base_delay * (2 ** (attempt - 1)))
    assert last_error is not None
    raise last_error


def _extract_midframe(
    video_path: str,
    start_sec: float,
    end_sec: float,
    output_path: Path,
    width: int = 480,
) -> Path:
    """Extract a single representative frame from the middle of a shot as JPEG."""
    mid = start_sec + max(0.0, end_sec - start_sec) / 2.0
    cmd = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        f"{mid:.3f}",
        "-i",
        video_path,
        "-vframes",
        "1",
        "-vf",
        f"scale={width}:-2",
        "-q:v",
        "4",
        str(output_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0 or not output_path.exists():
        raise RuntimeError(f"FFmpeg frame extraction failed: {proc.stderr.strip()}")
    return output_path


class GeminiVlmAnalyzer:
    """Scores each detected shot via Gemini (single mid-frame per shot)."""

    def __init__(self, api_key: str | None = None, model_name: str = "gemini-2.5-flash") -> None:
        resolved = api_key or os.getenv("GEMINI_API_KEY")
        if not resolved:
            raise RuntimeError("Missing GEMINI_API_KEY environment variable.")
        self.client = genai.Client(api_key=resolved)
        self.model_name = model_name

    def score_shot(self, frame_path: Path, shot: DetectedShot, config: PipelineConfig) -> VsTaggedShot:
        image_bytes = frame_path.read_bytes()
        prompt = (
            f"{build_vs_battle_prompt(config)}\n"
            f"Shot window: {shot.start_sec:.2f}s to {shot.end_sec:.2f}s "
            f"(duration {shot.duration_sec:.2f}s).\n"
            "Return strict JSON."
        )

        def _call() -> object:
            return self.client.models.generate_content(
                model=self.model_name,
                contents=[
                    types.Part.from_bytes(data=image_bytes, mime_type="image/jpeg"),
                    prompt,
                ],
                config=types.GenerateContentConfig(
                    system_instruction=VS_BATTLE_SYSTEM_PROMPT,
                    response_mime_type="application/json",
                    response_schema=VsTaggedShot,
                    temperature=0.2,
                ),
            )

        response = _retry_with_backoff(_call)
        raw_text = getattr(response, "text", None) or ""
        if not raw_text.strip():
            raise RuntimeError("Gemini returned an empty response during shot scoring.")
        return VsTaggedShot.model_validate_json(raw_text)

    def analyze_shots(
        self,
        video_path: str,
        shots: list[DetectedShot],
        config: PipelineConfig,
        on_shot_done: Callable[[int, int], None] | None = None,
    ) -> list[VsTaggedShot]:
        tags: list[VsTaggedShot] = []
        with tempfile.TemporaryDirectory(prefix="vsbattle_frames_") as tmp_dir:
            for idx, shot in enumerate(shots):
                frame_path = _extract_midframe(
                    video_path,
                    shot.start_sec,
                    shot.end_sec,
                    Path(tmp_dir) / f"shot_{idx}.jpg",
                )
                tag = self.score_shot(frame_path, shot, config)
                tags.append(tag)
                if on_shot_done is not None:
                    on_shot_done(idx + 1, len(shots))
        return tags


class ShotAnalyzer(Protocol):
    """Common interface for VLM and local heuristic shot analyzers."""

    def analyze_shots(
        self,
        video_path: str,
        shots: list[DetectedShot],
        config: PipelineConfig,
        on_shot_done: Callable[[int, int], None] | None = None,
    ) -> list[VsTaggedShot]: ...


class LocalHeuristicAnalyzer:
    """Local OpenCV heuristic scorer used when GEMINI_API_KEY is not set.

    Evaluates each shot using:
      - Motion dynamics (dense optical flow + frame differences)
      - Sharpness (Laplacian variance)
      - Visual energy (HSV saturation / brightness spikes)
      - Character/face presence + focal_x estimation
    """

    def __init__(self) -> None:
        self._face_cascade = None
        try:
            cascade_path = os.path.join(
                cv2.data.haarcascades, "haarcascade_frontalface_default.xml"
            )
            if os.path.exists(cascade_path):
                self._face_cascade = cv2.CascadeClassifier(cascade_path)
        except Exception:  # noqa: BLE001
            self._face_cascade = None

    def _score_single_shot(
        self,
        cap: cv2.VideoCapture,
        shot: DetectedShot,
        samples: int = 5,
    ) -> VsTaggedShot:
        duration = max(0.05, shot.end_sec - shot.start_sec)
        prev_gray: np.ndarray | None = None
        lap_values: list[float] = []
        luma_values: list[float] = []
        sat_values: list[float] = []
        flow_means: list[float] = []
        flow_peaks: list[float] = []
        diff_means: list[float] = []
        face_centers: list[float] = []
        motion_centers: list[float] = []

        fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
        if fps <= 0:
            fps = 30.0
        total_frames = max(1, int(round(duration * fps)))
        step = max(1, total_frames // samples)

        cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, shot.start_sec) * 1000.0)
        for i in range(samples):
            if i > 0:
                for _ in range(step - 1):
                    if not cap.grab():
                        break
            ok, frame = cap.read()
            if not ok or frame is None:
                break

            small = cv2.resize(frame, (320, 180), interpolation=cv2.INTER_AREA)
            gray_320 = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
            hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)

            lap_values.append(float(cv2.Laplacian(gray_320, cv2.CV_64F).var()))
            luma_values.append(float(gray_320.mean()))
            sat_values.append(float(hsv[:, :, 1].mean()))

            if self._face_cascade is not None:
                faces = self._face_cascade.detectMultiScale(
                    gray_320, 1.1, 4, minSize=(18, 18)
                )
                for (x, _y, w, _h) in faces:
                    face_centers.append((x + w / 2.0) / 320.0)

            gray_160 = cv2.resize(gray_320, (160, 90), interpolation=cv2.INTER_AREA)
            if prev_gray is not None:
                diff = cv2.absdiff(prev_gray, gray_160)
                diff_means.append(float(diff.mean()))

                flow = cv2.calcOpticalFlowFarneback(
                    prev_gray, gray_160, None, 0.5, 2, 12, 2, 5, 1.1, 0
                )
                mag = np.sqrt(flow[:, :, 0] ** 2 + flow[:, :, 1] ** 2)
                flow_means.append(float(mag.mean()))
                flow_peaks.append(float(np.percentile(mag, 90)))

                # Motion-weighted horizontal centroid
                thresh = (mag > max(1.0, float(mag.mean()) * 1.5)).astype(np.uint8) * 255
                moments = cv2.moments(thresh)
                if moments["m00"] > 200:
                    cx = moments["m10"] / moments["m00"]
                    motion_centers.append(cx / 160.0)
            prev_gray = gray_160

        if not lap_values:
            return VsTaggedShot(
                category="INTRO_AURA",
                vs_score=15,
                focal_x=0.5,
                is_usable=False,
                description="Unreadable shot frames",
                subject="",
                reason="No frames decoded",
            )

        avg_lap = float(np.mean(lap_values))
        avg_luma = float(np.mean(luma_values))
        avg_sat = float(np.mean(sat_values))
        mean_flow = float(np.mean(flow_means)) if flow_means else 0.0
        peak_flow = float(np.max(flow_peaks)) if flow_peaks else 0.0
        mean_diff = float(np.mean(diff_means)) if diff_means else 0.0
        has_face = len(face_centers) > 0

        if face_centers:
            focal_x = float(np.median(face_centers))
        elif motion_centers:
            focal_x = float(np.median(motion_centers))
        else:
            focal_x = 0.5
        focal_x = round(min(1.0, max(0.0, focal_x)), 3)

        # Reject black screens or severely blurred/flat frames.
        if avg_luma < 12.0 or avg_lap < 12.0:
            return VsTaggedShot(
                category="INTRO_AURA",
                vs_score=20,
                focal_x=focal_x,
                is_usable=False,
                description="Dark or low-detail shot",
                subject="",
                reason="Black screen or heavy blur (local heuristic)",
            )

        # Normalized feature scores in [0.0, 1.0].
        sharp_norm = min(1.0, avg_lap / 250.0)
        motion_norm = min(1.0, mean_flow / 4.0)
        impact_norm = min(1.0, peak_flow / 10.0)
        diff_norm = min(1.0, mean_diff / 28.0)
        vfx_norm = min(1.0, avg_sat / 140.0)
        face_bonus = 1.0 if has_face else 0.0

        # Heuristic VS Battle score (0-100).
        raw_score = (
            28.0
            + 24.0 * sharp_norm
            + 22.0 * max(motion_norm, diff_norm)
            + 12.0 * impact_norm
            + 10.0 * vfx_norm
            + 8.0 * face_bonus
        )
        vs_score = int(round(min(98.0, max(10.0, raw_score))))

        # Assign VS Battle category heuristically.
        if peak_flow >= 5.5 or (mean_diff >= 18.0 and impact_norm >= 0.55):
            category = "IMPACT_STRENGTH"
            desc = "High-impact motion burst (local OpenCV heuristic)"
        elif mean_flow >= 2.2 or mean_diff >= 12.0:
            category = "ACTION_SPEED"
            desc = "Fast movement / dynamic camera (local OpenCV heuristic)"
        elif avg_sat >= 105.0 and sharp_norm >= 0.35:
            category = "HAX_ABILITY"
            desc = "High-saturation VFX / ability glow (local OpenCV heuristic)"
        elif has_face and mean_flow < 1.5:
            category = "INTRO_AURA"
            desc = "Character close-up / aura framing (local OpenCV heuristic)"
        else:
            category = "FLEX_VICTORY" if has_face or sharp_norm >= 0.6 else "INTRO_AURA"
            desc = "Clean character/scene framing (local OpenCV heuristic)"

        return VsTaggedShot(
            category=category,
            vs_score=vs_score,
            focal_x=focal_x,
            is_usable=vs_score >= 45,
            description=desc,
            subject="character" if has_face else "scene",
            reason="" if vs_score >= 45 else "Low visual dynamics (local heuristic)",
        )

    def analyze_shots(
        self,
        video_path: str,
        shots: list[DetectedShot],
        config: PipelineConfig,
        on_shot_done: Callable[[int, int], None] | None = None,
    ) -> list[VsTaggedShot]:
        tags: list[VsTaggedShot] = []
        cap = cv2.VideoCapture(video_path)
        if not cap.isOpened():
            raise RuntimeError(f"Unable to open video for local heuristic scoring: {video_path}")
        try:
            for idx, shot in enumerate(shots):
                tag = self._score_single_shot(cap, shot)
                tags.append(tag)
                if on_shot_done is not None:
                    on_shot_done(idx + 1, len(shots))
        finally:
            cap.release()
        return tags


def get_analyzer(
    api_key: str | None = None,
    model_name: str = "gemini-2.5-flash",
) -> ShotAnalyzer:
    """Return GeminiVlmAnalyzer when GEMINI_API_KEY is set, else LocalHeuristicAnalyzer."""
    resolved = (api_key or os.getenv("GEMINI_API_KEY") or "").strip()
    if not resolved or resolved == "MY_GEMINI_API_KEY":
        print(
            "[LOCAL FALLBACK] GEMINI_API_KEY is not set — running local OpenCV heuristic scoring (no VLM).",
            file=sys.stderr,
            flush=True,
        )
        return LocalHeuristicAnalyzer()
    print(
        f"[VLM] GEMINI_API_KEY detected — using Gemini VLM scoring ({model_name}).",
        file=sys.stderr,
        flush=True,
    )
    return GeminiVlmAnalyzer(api_key=resolved, model_name=model_name)