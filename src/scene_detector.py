"""Shot Boundary Detection (PySceneDetect) + frame metrics for the VS Battle pipeline.

Also provides a focal_x fallback estimator (OpenCV motion / face center) used
when the VLM does not return a focal point.
"""
from __future__ import annotations

import cv2
import numpy as np
from scenedetect import AdaptiveDetector, SceneManager, open_video

from .schemas import DetectedShot


class PySceneDetectDetector:
    """Fast CPU shot detector backed by PySceneDetect AdaptiveDetector."""

    def __init__(
        self,
        adaptive_threshold: float = 3.0,
        min_scene_len_frames: int = 15,
    ) -> None:
        self.adaptive_threshold = adaptive_threshold
        self.min_scene_len_frames = min_scene_len_frames

    def detect(self, video_path: str) -> list[DetectedShot]:
        if not video_path or not __import__("os").path.exists(video_path):
            raise FileNotFoundError(f"Video file not found: {video_path}")

        video = open_video(video_path)
        manager = SceneManager()
        manager.add_detector(
            AdaptiveDetector(
                adaptive_threshold=self.adaptive_threshold,
                min_scene_len=self.min_scene_len_frames,
            )
        )
        manager.detect_scenes(video=video, show_progress=False, frame_skip=1)
        scene_list = manager.get_scene_list(start_in_scene=True)

        if not scene_list:
            duration = video.duration.get_seconds()
            if duration > 0:
                return [DetectedShot(start_sec=0.0, end_sec=round(duration, 3))]
            return []

        return [
            DetectedShot(
                start_sec=round(start_tc.get_seconds(), 3),
                end_sec=round(end_tc.get_seconds(), 3),
            )
            for start_tc, end_tc in scene_list
            if end_tc.get_seconds() > start_tc.get_seconds()
        ]


def estimate_focal_x_fallback(
    video_path: str,
    start_sec: float,
    end_sec: float,
    samples: int = 4,
) -> float:
    """Estimate a normalized horizontal focal center using motion + saliency.

    When the VLM does not provide a focal_x, use frame-difference (motion) energy
    and, if available, an OpenCV Haar face detector to guess where the action is.
    Falls back to 0.5 (center crop).
    """
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        return 0.5

    duration = max(0.05, end_sec - start_sec)
    prev_gray: np.ndarray | None = None
    motion_centers: list[float] = []
    face_centers: list[float] = []
    face_cascade = None
    try:
        import os
        cascade_path = os.path.join(cv2.data.haarcascades, "haarcascade_frontalface_default.xml")
        if os.path.exists(cascade_path):
            face_cascade = cv2.CascadeClassifier(cascade_path)
    except Exception:  # noqa: BLE001
        face_cascade = None

    try:
        for i in range(max(1, samples)):
            ts = start_sec + duration * (i / max(1, samples))
            cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, ts) * 1000.0)
            ok, frame = cap.read()
            if not ok or frame is None:
                continue
            small = cv2.resize(frame, (160, 90), interpolation=cv2.INTER_AREA)
            gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)

            if face_cascade is not None:
                faces = face_cascade.detectMultiScale(gray, 1.1, 5, minSize=(12, 12))
                for (x, _y, w, _h) in faces:
                    face_centers.append((x + w / 2) / 160.0)

            if prev_gray is not None:
                diff = cv2.absdiff(prev_gray, gray)
                thresh = cv2.threshold(diff, 25, 255, cv2.THRESH_BINARY)[1]
                moments = cv2.moments(thresh)
                if moments["m00"] > 500:
                    cx = moments["m10"] / moments["m00"]
                    motion_centers.append(cx / 160.0)
            prev_gray = gray
    finally:
        cap.release()

    if face_centers:
        return round(float(np.median(face_centers)), 3)
    if motion_centers:
        return round(float(np.median(motion_centers)), 3)
    return 0.5


def compute_frame_metrics(
    video_path: str,
    start_sec: float,
    end_sec: float,
    sample_fractions: tuple[float, ...] = (0.2, 0.5, 0.8),
    black_luma_threshold: float = 12.0,
) -> tuple[float, float, bool]:
    """Return (laplacian_variance, mean_luma, is_black_screen) for a shot."""
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open video for metrics: {video_path}")

    duration = max(0.05, end_sec - start_sec)
    lap_values: list[float] = []
    luma_values: list[float] = []
    try:
        for frac in sample_fractions:
            ts = start_sec + duration * frac
            cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, ts) * 1000.0)
            ok, frame = cap.read()
            if not ok or frame is None:
                continue
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            lap_values.append(float(cv2.Laplacian(gray, cv2.CV_64F).var()))
            luma_values.append(float(gray.mean()))
    finally:
        cap.release()

    if not lap_values:
        return 0.0, 0.0, True

    avg_lap = round(float(np.mean(lap_values)), 2)
    avg_luma = round(float(np.mean(luma_values)), 2)
    return avg_lap, avg_luma, avg_luma < black_luma_threshold