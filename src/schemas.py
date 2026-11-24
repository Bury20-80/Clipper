"""Pydantic v2 data contracts for the VS Battle pipeline.

Scope: Upload MP4 -> Shot Detection -> VLM Scoring (Gemini) -> 9:16 Export.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

_SLUG_CLEAN_RE = re.compile(r"[^a-z0-9]+")

# The five VS Battle edit categories.
VsCategory = Literal[
    "INTRO_AURA",
    "ACTION_SPEED",
    "IMPACT_STRENGTH",
    "HAX_ABILITY",
    "FLEX_VICTORY",
]

VS_CATEGORIES: tuple[VsCategory, ...] = (
    "INTRO_AURA",
    "ACTION_SPEED",
    "IMPACT_STRENGTH",
    "HAX_ABILITY",
    "FLEX_VICTORY",
)

AudioMode = Literal["mute", "keep"]


def sanitize_action_slug(value: str) -> str:
    """Normalize an arbitrary label into a filesystem-safe snake_case slug."""
    cleaned = _SLUG_CLEAN_RE.sub("_", value.strip().lower()).strip("_")
    return cleaned[:48] if cleaned else "visual_clip"


def sanitize_category(raw: str) -> VsCategory | None:
    """Normalize a category label into a valid VsCategory or None."""
    cleaned = re.sub(r"[^A-Z0-9_]+", "_", raw.strip().upper()).strip("_")
    if cleaned in VS_CATEGORIES:
        return cleaned  # type: ignore[return-value]
    return None


class DetectedShot(BaseModel):
    """Physical shot interval detected by PySceneDetect."""

    start_sec: float = Field(..., ge=0.0)
    end_sec: float = Field(..., gt=0.0)

    @property
    def duration_sec(self) -> float:
        return round(self.end_sec - self.start_sec, 3)

    @model_validator(mode="after")
    def _order(self) -> "DetectedShot":
        if self.end_sec <= self.start_sec:
            raise ValueError("end_sec must be greater than start_sec")
        self.start_sec = round(self.start_sec, 3)
        self.end_sec = round(self.end_sec, 3)
        return self


class VsTaggedShot(BaseModel):
    """VLM output for a single shot: category, vs_score, focal_x, framing."""

    category: str = Field(..., description="VS Battle category (one of the five categories).")
    vs_score: int = Field(..., ge=0, le=100, description="0-100 edit usefulness score.")
    focal_x: float = Field(
        default=0.5,
        ge=0.0,
        le=1.0,
        description="Normalized horizontal center (0.0 left to 1.0 right) of the main character/action.",
    )
    is_usable: bool = Field(
        default=True,
        description="False for boring/rejected shots (static dialog, text, black screens, heavy blur).",
    )
    description: str = Field(default="", description="Short visual description.")
    subject: str = Field(default="", description="Main visible subject or character.")
    reason: str = Field(default="", description="Rejection reason when is_usable=False.")

    @field_validator("category")
    @classmethod
    def _normalize_category(cls, value: str) -> str:
        return value.strip().upper()

    @model_validator(mode="after")
    def _clamp(self) -> "VsTaggedShot":
        self.vs_score = round(min(100, max(0, self.vs_score)))
        self.focal_x = round(min(1.0, max(0.0, self.focal_x)), 3)
        return self


class PipelineConfig(BaseModel):
    """Runtime parameters governing detection, VLM inference, filtering, and FFmpeg export."""

    min_score: int = Field(default=70, ge=0, le=100)
    max_clips: int = Field(default=15, ge=1, le=100)
    audio: AudioMode = "mute"
    min_duration: float = Field(default=0.8, gt=0.0)
    max_duration: float = Field(default=3.5, gt=0.5)
    fps: float = Field(default=0.0, ge=0.0)
    trim_frames: int = Field(default=2, ge=0, le=8)
    adaptive_threshold: float = Field(default=3.0, ge=0.5, le=10.0)
    min_scene_len: int = Field(default=15, ge=1, le=120)
    gemini_model: str = "gemini-2.5-flash"

    @model_validator(mode="after")
    def _validate_duration_bounds(self) -> "PipelineConfig":
        if self.max_duration < self.min_duration:
            raise ValueError("max_duration must be greater than or equal to min_duration")
        return self


class VideoMetadata(BaseModel):
    """Technical metadata probed via ffprobe."""

    source_path: str
    duration_sec: float = Field(..., ge=0.0)
    fps: float = Field(..., ge=0.0)
    width: int = Field(..., ge=0)
    height: int = Field(..., ge=0)
    has_audio: bool = True


class ExportableClip(BaseModel):
    """A shot accepted for 9:16 export after scoring + edge trimming."""

    rank: int = Field(..., ge=1)
    category: VsCategory
    vs_score: int = Field(..., ge=0, le=100)
    focal_x: float = Field(default=0.5, ge=0.0, le=1.0)
    start_sec: float = Field(..., ge=0.0)
    end_sec: float = Field(..., gt=0.0)
    duration_sec: float = Field(..., gt=0.0)
    start_ms: int = Field(..., ge=0)
    filename: str = Field(..., description="Export-safe filename, already edge-trimmed.")
    description: str = ""
    subject: str = ""
    sharpness_laplacian: float | None = None
    mean_luma: float | None = None

    @model_validator(mode="after")
    def _round_times(self) -> "ExportableClip":
        self.start_sec = round(self.start_sec, 3)
        self.end_sec = round(self.end_sec, 3)
        self.duration_sec = round(self.duration_sec, 3)
        self.start_ms = max(0, int(round(self.start_sec * 1000)))
        return self


class PipelineResult(BaseModel):
    """Full JSON result returned by the Python CLI (written to result.json)."""

    schema_version: str = "1.0.0"
    generated_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    source_video: VideoMetadata
    pipeline_config: PipelineConfig
    video_summary: str = ""
    total_shots_detected: int = 0
    total_exported: int = 0
    clips: list[ExportableClip] = Field(default_factory=list)
    rejected_shots: list[VsTaggedShot] = Field(default_factory=list)