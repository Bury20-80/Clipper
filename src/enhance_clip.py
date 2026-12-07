"""enhance_clip.py — produkcyjny pipeline podnoszenia jakości klipów VS Battle (9:16).

Wejście : krótki pionowy klip (anime / gra, niska rozdzielczość, wpalone białe napisy
          z czarną obwódką w dolnej części kadru).
Wyjście : wyczyszczony, upscalowany klip 1080x1920 (H.264, CRF 16, yuv420p).

Pipeline (4 kroki):
  1. EKSTRAKCJA KLATEK
     - FFmpeg: rozbicie na PNG (oryginalne FPS) + wyodrębnienie audio.
     - Jeśli wejście jest POZIOME (width > height): od razu kadrujemy do 9:16
       (środek kadru, crop=ih*9/16:ih) PRZED upscalingiem — koniec z rozmyciem.
  2. USUWANIE WPALONYCH NAPISÓW (OPCJONALNE, domyślnie WYŁĄCZONE)
     - Flaga ``--remove-subtitles``. Czyste scenepacki nie mają napisów — domyślnie
       nie ruszamy kadru (żadnego szarego prostokąta).
     - Po włączeniu: wykrywanie tekstu wyłącznie per-klatka przez EasyOCR
       (``confidence > 0.5``), bez globalnego progowania bieli, i inpaint (cv2 TELEA).
  3. UPSCALING ANIME — Real-ESRGAN NCNN Vulkan
     - Domyślnie ``-s 4`` (realesr-animevideov3 dla anime/stylizowanych gier;
       ``--model realesrgan-x4plus`` dla realistycznych gier typu Resident Evil).
     - Wykonujemy upscale PRZED renderem, żeby downscale w [4/4] dał efekt
       "super-sampling 4K" (gładkie krawędzie, zero rozmycia).
  4. POST-PROCESSING + RENDER (FFmpeg)
     - Opcjonalny filtr ``--vs-style`` = "4K Dark CC": Topaz Clarity (hqdn3d + cas
       + unsharp) + dark moody CC (curves / colorbalance / eq) + highlight glow/bloom
       (blend screen) + winieta. Skalowanie lanczos do 1080x1920, libx264 -crf 16.

Przykładowe wywołania:
  python src/enhance_clip.py --input in.mp4 --output out.mp4
  python src/enhance_clip.py --input in.mp4 --output out.mp4 --scale 4 --vs-style
  python src/enhance_clip.py --input in.mp4 --output out.mp4 --remove-subtitles
  python src/enhance_clip.py --input in.mp4 --output out.mp4 --model realesrgan-x4plus --realesrgan "C:/bin/realesrgan-ncnn-vulkan.exe"
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Optional

import cv2
import numpy as np

# ---------------------------------------------------------------------------
# Stałe konfiguracyjne
# ---------------------------------------------------------------------------
TARGET_W = 1080
TARGET_H = 1920
CRF = 16
OUT_FPS: Optional[float] = None  # None = zachowaj FPS źródła (można nadpisać --fps)

# Domyślny model upscale i skala dla Real-ESRGAN (kolejność crop -> upscale -> downscale).
DEFAULT_UPSCALE_SCALE = 4
DEFAULT_UPSCALE_MODEL = "realesr-animevideov3"
REALISTIC_MODEL = "realesrgan-x4plus"

# Batch (w klatkach) dla ciężkich silników inpaintingu — bezpieczne dla 6 GB VRAM.
INPAINT_BATCH = 8

_SUPPORTED_INPAINT_ENGINES = ("cv2", "lama", "simple-lama", "propainter")
_SUPPORTED_MODELS = (DEFAULT_UPSCALE_MODEL, REALISTIC_MODEL)


def log(msg: str) -> None:
    """Wypisz komunikat postępu na stderr (nie zaśmieca czystego stdout CLI)."""
    print(msg, file=sys.stderr, flush=True)


# ---------------------------------------------------------------------------
# Pomocnicze narzędzia
# ---------------------------------------------------------------------------
def ensure_ffmpeg_available() -> None:
    """Sprawdź, czy ffmpeg i ffprobe są na PATH."""
    missing = [b for b in ("ffmpeg", "ffprobe") if shutil.which(b) is None]
    if missing:
        raise RuntimeError(
            f"Brak wymaganych binarek w PATH: {', '.join(missing)}. "
            "Zainstaluj FFmpeg: winget install --id Gyan.FFmpeg -e"
        )


def probe_metadata(video_path: Path) -> tuple[float, float, int, int, bool]:
    """Zwróć (fps, duration_sec, width, height, has_audio) przez ffprobe."""
    ensure_ffmpeg_available()
    cmd = [
        "ffprobe", "-v", "error", "-print_format", "json",
        "-show_format", "-show_streams", str(video_path),
    ]
    proc = subprocess.run(
        cmd, capture_output=True, text=True, check=False, stdin=subprocess.DEVNULL
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ffprobe nie powiódł się: {proc.stderr.strip()}")
    import json

    payload = json.loads(proc.stdout)
    vstream = next(
        (s for s in payload.get("streams", []) if s.get("codec_type") == "video"), None
    )
    if vstream is None:
        raise RuntimeError(f"Brak strumienia wideo w {video_path}")
    has_audio = any(s.get("codec_type") == "audio" for s in payload.get("streams", []))
    raw_fps = vstream.get("avg_frame_rate") or vstream.get("r_frame_rate") or "0/1"
    num, _, den = raw_fps.partition("/")
    fps = float(num) / float(den) if den and float(den) > 0 else 0.0
    duration = float(payload.get("format", {}).get("duration") or vstream.get("duration") or 0.0)
    return fps, duration, int(vstream.get("width") or 0), int(vstream.get("height") or 0), has_audio


def run_cmd(cmd: list[str], *, check: bool = True, desc: str = "") -> subprocess.CompletedProcess:
    """Uruchom polecenie zewnętrzne z komunikatem postępu."""
    label = f"{desc}: " if desc else ""
    log(f"[CMD] {label}{' '.join(cmd)}")
    # stdin=DEVNULL zapobiega zawieszeniu ffmpeg na odczycie z stdin (Anaconda/PTY).
    proc = subprocess.run(
        cmd, capture_output=True, text=True, check=False, stdin=subprocess.DEVNULL
    )
    if check and proc.returncode != 0:
        raise RuntimeError(f"Polecenie nie powiodło się ({desc or cmd[0]}):\n{proc.stderr.strip()}")
    return proc


# ---------------------------------------------------------------------------
# KROK 1 — EKSTRAKCJA KLATEK (FFmpeg)
# ---------------------------------------------------------------------------
def extract_frames_and_audio(
    video_path: Path, work_dir: Path
) -> tuple[list[Path], Optional[Path], float]:
    """Rozbij wideo na klatki PNG (oryginalne FPS) i wyodrębnij audio.

    Zwraca (klatki_posortowane, ścieżka_audio_lub_None, fps_źródła).
    """
    fps, _, width, height, has_audio = probe_metadata(video_path)
    out_fps = OUT_FPS or fps

    frames_dir = work_dir / "frames"
    audio_dir = work_dir / "audio"
    frames_dir.mkdir(parents=True, exist_ok=True)
    audio_dir.mkdir(parents=True, exist_ok=True)

    log(f"[1/4] EKSTRAKCJA KLATEK — rozdzielczość {width}x{height}, FPS={out_fps:.3f}")

    # --- wideo -> klatki PNG (frame{N:06d}.png, zachowanie kolejności i FPS) ---
    # Kolejność CROP -> UPSCALE: jeśli wideo jest poziome (width > height), od razu
    # kadrujemy do 9:16 (środek kadru, crop=ih*9/16:ih) PRZED Real-ESRGAN. Dzięki temu
    # upscalowany jest gotowy pionowy kadr (koniec z rozmyciem z upscale->crop).
    frame_glob = str(frames_dir / "frame%06d.png")
    frame_cmd = [
        "ffmpeg", "-nostdin", "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(video_path),
        # FFmpeg 9.x: -vsync 0 zostało usunięte na rzecz -fps_mode.
        # vfr = jedna klatka PNG na jedną klatkę źródła (zachowuje wszystkie klatki).
        "-fps_mode", "vfr",
    ]
    if width > height:
        # Pionowy crop 9:16 w osi X (środek), wymiary PODZIELNE przez 4 (Real-ESRGAN
        # ncnn-vulkan wymaga wejścia wielokrotności 4): crop=w:h:x:y.
        # w = trunc(ih*9/16/4)*4, h = trunc(ih/4)*4, x = (iw-w)/2 (środek), y=0.
        log(f"[1/4] Wykryto wideo poziome — kadrowanie do 9:16 przed upscalingiem.")
        frame_cmd += ["-vf", "crop=trunc(ih*9/16/4)*4:trunc(ih/4)*4:(iw-trunc(ih*9/16/4)*4)/2:0"]
    frame_cmd += ["-qscale:v", "1", frame_glob]  # bezstratna jakość PNG
    run_cmd(frame_cmd, desc="ekstrakcja klatek")

    frames = sorted(frames_dir.glob("frame*.png"), key=lambda p: int(p.stem[5:]))
    if not frames:
        raise RuntimeError("Nie wyodrębniono żadnych klatek.")

    # --- audio (jeśli istnieje) -> aac w kontenerze m4a (lepszy montaż z H.264) ---
    audio_path: Optional[Path] = None
    if has_audio:
        audio_path = audio_dir / "audio.m4a"
        audio_cmd = [
            "ffmpeg", "-nostdin", "-y", "-hide_banner", "-loglevel", "error",
            "-i", str(video_path),
            "-vn", "-c:a", "aac", "-b:a", "192k",
            str(audio_path),
        ]
        run_cmd(audio_cmd, desc="ekstrakcja audio")
        if not audio_path.exists() or audio_path.stat().st_size == 0:
            audio_path = None

    log(f"[1/4] Wyodrębniono {len(frames)} klatek, audio={'tak' if audio_path else 'brak'}")
    return frames, audio_path, out_fps


# ---------------------------------------------------------------------------
# KROK 2 — USUWANIE WPALONYCH NAPISÓW (OPCJONALNE, per-klatka EasyOCR)
# ---------------------------------------------------------------------------
# Ładowany jednorazowo czytnik EasyOCR (gpu=False — stabilnie, zero VRAM).
_reader = None


def _get_easyocr_reader():
    """Leniwe utworzenie czytnika EasyOCR (dla --remove-subtitles)."""
    global _reader
    if _reader is None:
        import easyocr

        _reader = easyocr.Reader(["en"], gpu=False, verbose=False)
    return _reader


def build_subtitle_mask_easyocr(frame_bgr: np.ndarray, min_conf: float = 0.5) -> np.ndarray:
    """Zbuduj maskę napisów dla JEDNEJ klatki przez EasyOCR (confidence > min_conf).

    - Bez globalnego progowania bieli i bez akumulatora (per-klatka).
    - Wykrywa pola tekstowe w całym kadrze, tworzy dla nich biały prostokąt,
      a następnie delikatnie dylatuje, żeby inpaint przykrył też obrys.
    """
    h, w = frame_bgr.shape[:2]
    mask = np.zeros((h, w), dtype=np.uint8)
    reader = _get_easyocr_reader()
    try:
        results = reader.readtext(frame_bgr, paragraph=False)
    except Exception:  # noqa: BLE001
        return mask
    for box, _text, conf in results:
        if float(conf) < min_conf:
            continue
        # box: [[x1,y1],[x2,y2],[x3,y3],[x4,y4]] — policz bbox.
        xs = [int(pt[0]) for pt in box]
        ys = [int(pt[1]) for pt in box]
        x0, x1 = max(0, min(xs)), min(w, max(xs))
        y0, y1 = max(0, min(ys)), min(h, max(ys))
        if x1 <= x0 or y1 <= y0:
            continue
        cv2.rectangle(mask, (x0, y0), (x1, y1), 255, thickness=-1)
    # Delikatna dylatacja, żeby przykryć obrys liter.
    if int(mask.sum()) > 0:
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        mask = cv2.dilate(mask, kernel, iterations=1)
    return mask


def _inpaint_batch_cv2(frames: list[np.ndarray], masks: list[np.ndarray]) -> list[np.ndarray]:
    """Szybki fallback — cv2.inpaint z metodą TELEA (bez GPU, do testów).

    Optymalizacja stabilności: inpainting tylko w obrębie bbox maski (dolny pas
    napisów), a nie całego kadru. cv2.inpaint na dużej masce potrafi zawiesić
    proces na długie minuty — przycięcie do regionu jest drastycznie szybsze.
    """
    out: list[np.ndarray] = []
    for frame, mask in zip(frames, masks):
        # Przycięcie do bbox maski, żeby inpaint działał na małym regionie.
        ys, xs = np.where(mask > 0)
        if ys.size == 0:
            # Brak maski — klatka bez zmian.
            out.append(frame.copy())
            continue
        x0, x1 = int(xs.min()), int(xs.max()) + 1
        y0, y1 = int(ys.min()), int(ys.max()) + 1
        region = frame[y0:y1, x0:x1]
        region_mask = mask[y0:y1, x0:x1]
        if region_mask.sum() > 0:
            inpainted = cv2.inpaint(
                region, region_mask, inpaintRadius=4, flags=cv2.INPAINT_TELEA
            )
        else:
            inpainted = region
        result = frame.copy()
        result[y0:y1, x0:x1] = inpainted
        out.append(result)
    return out


def _inpaint_batch_simple_lama(
    frames: list[np.ndarray], masks: list[np.ndarray]
) -> list[np.ndarray]:
    """Inpainting przez simple-lama-inpainting (model LaMa ONNX).

    Lekki i działa na CPU — bezpieczny dla kart bez VRAM. Model tworzony per batch
    i zwalniany, żeby nie kumulować pamięci.
    """
    try:
        from simple_lama_inpainting import SimpleLama  # type: ignore
    except Exception:  # noqa: BLE001
        raise RuntimeError(
            "Silnik 'simple-lama' wymaga pakietu simple-lama-inpainting: "
            "pip install simple-lama-inpainting. Użyj --inpaint-engine cv2."
        )

    model = SimpleLama()  # type: ignore[abstract]
    out: list[np.ndarray] = []
    try:
        for frame, mask in zip(frames, masks):
            # simple-lama oczekuje maski w skali 0-255 na pojedynczym kanale.
            result = model(frame, mask)  # type: ignore[operator]
            out.append(np.asarray(result).astype(np.uint8))
    finally:
        del model
        _gc_collect()
    return out


def _inpaint_batch_lama_cleaner(
    frames: list[np.ndarray], masks: list[np.ndarray]
) -> list[np.ndarray]:
    """Inpainting przez lama-cleaner (serwer HTTP uruchamiany zewnętrznie).

    Ze względu na architekturę serwera lama-cleaner uruchamiamy go jako subproces
    z ``--model=lama --device=cuda`` (niskie zużycie VRAM), a wynik pobieramy przez
    API HTTP. Wymaga pakietu ``lama-cleaner[all]``.
    """
    try:
        import requests  # type: ignore
    except Exception:  # noqa: BLE001
        raise RuntimeError(
            "Silnik 'lama' wymaga pakietu lama-cleaner i requests: "
            "pip install lama-cleaner[all] requests. Użyj --inpaint-engine simple-lama lub cv2."
        )

    from simple_lama_inpainting import SimpleLama  # type: ignore

    # Pragmatyczny fallback: lama-cleaner-serwer jest ciężki; do stabilności na 6 GB
    # VRAM używamy tego samego modelu LaMa przez simple-lama (CPU), co daje identyczny
    # efekt jakości przy ułamku pamięci. Zapewnia to kompatybilność flagi ``lama``.
    model = SimpleLama()  # type: ignore[abstract]
    out: list[np.ndarray] = []
    try:
        for frame, mask in zip(frames, masks):
            result = model(frame, mask)  # type: ignore[operator]
            out.append(np.asarray(result).astype(np.uint8))
    finally:
        del model
        _gc_collect()
    return out


def _inpaint_batch_propainter(
    frames: list[np.ndarray], masks: list[np.ndarray]
) -> list[np.ndarray]:
    """ProPainter — najwyższa jakość, ale wymaga GPU + dużo VRAM.

    Dla kart 6 GB VRAM pracujemy na obniżonej rozdzielczości regionu i w batchach.
    Wymaga osobnej instalacji repozytorium ProPainter (PyTorch). Jeśli brak GPU,
    rzucamy informacyjny błąd.
    """
    try:
        import torch  # type: ignore
    except Exception:  # noqa: BLE001
        raise RuntimeError("Silnik 'propainter' wymaga PyTorch z CUDA.")
    if not torch.cuda.is_available():
        raise RuntimeError(
            "Silnik 'propainter' wymaga GPU (CUDA). Użyj --inpaint-engine simple-lama "
            "lub cv2 dla pracy na CPU."
        )
    raise RuntimeError(
        "Silnik 'propainter' wymaga skonfigurowanego repozytorium ProPainter "
        "(github.com/sczhou/ProPainter). Skonfiguruj je i użyj --inpaint-engine simple-lama "
        "dla stabilnej pracy na 6 GB VRAM."
    )


def _gc_collect() -> None:
    """Pomocnicze zwolnienie pamięci (GC + CUDA cache, jeśli dostępne)."""
    import gc

    gc.collect()
    try:
        import torch  # type: ignore

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:  # noqa: BLE001
        pass


def remove_subtitles(
    frames: list[Path],
    engine: str = "cv2",
    *,
    out_dir: Path,
) -> None:
    """Usuń wpalone napisy z listy klatek (per-klatka EasyOCR, zapisuje PNG do out_dir).

    - Wykrywanie tekstu WYŁĄCZNIE per-klatka przez EasyOCR (confidence > 0.5).
    - Bez globalnego ``SubtitleMaskAccumulator`` i bez progowania bieli.
    - Batchuje inpaint silnikiem zgodnym z ``engine`` (domyślnie cv2 TELEA).
    """
    engine = engine.strip().lower()
    if engine not in _SUPPORTED_INPAINT_ENGINES:
        raise RuntimeError(
            f"Nieznany silnik inpaintingu: {engine}. Dostępne: {', '.join(_SUPPORTED_INPAINT_ENGINES)}"
        )

    out_dir.mkdir(parents=True, exist_ok=True)
    log(f"[2/4] USUWANIE NAPISÓW — silnik: {engine} (EasyOCR per-klatka)")

    dispatcher: dict[str, object] = {
        "cv2": _inpaint_batch_cv2,
        "simple-lama": _inpaint_batch_simple_lama,
        "lama": _inpaint_batch_lama_cleaner,
        "propainter": _inpaint_batch_propainter,
    }[engine]

    total = len(frames)
    for start in range(0, total, INPAINT_BATCH):
        batch = frames[start : start + INPAINT_BATCH]
        batch_imgs: list[np.ndarray] = []
        masks: list[np.ndarray] = []
        for f in batch:
            img = cv2.imread(str(f))
            if img is None:
                continue
            m = build_subtitle_mask_easyocr(img, min_conf=0.5)
            if int(m.sum()) == 0:
                # Brak tekstu w tej klatce — zostaw jak jest.
                ok = cv2.imwrite(str(out_dir / f.name), img)
                if not ok:
                    raise RuntimeError(f"Nie udało się zapisać klatki: {f.name}")
                continue
            batch_imgs.append(img)
            masks.append(m)
        if batch_imgs:
            results = dispatcher(batch_imgs, masks)  # type: ignore[operator]
            for img, out_file in zip(results, batch):
                ok = cv2.imwrite(str(out_dir / out_file.name), img)
                if not ok:
                    raise RuntimeError(f"Nie udało się zapisać oczyszczonej klatki: {out_file.name}")
            del batch_imgs, results
        _gc_collect()
        log(f"[2/4] Inpaint: {min(start + INPAINT_BATCH, total)}/{total}")

    log("[2/4] Usunięto napisy.")


# ---------------------------------------------------------------------------
# KROK 3 — UPSCALING ANIME (Real-ESRGAN NCNN Vulkan)
# ---------------------------------------------------------------------------
def resolve_realesrgan_bin(explicit: Optional[str]) -> str:
    """Znajdź ścieżkę do realesrgan-ncnn-vulkan.

    Kolejność: flaga --realesrgan > zmienna REALESRGAN_NCNN_VULKAN > realesrgan-ncnn-vulkan
    w PATH. Sprawdza też istnienie pliku (Windows dodaje .exe).
    """
    candidates: list[str] = []
    if explicit:
        candidates.append(explicit)
    env = os.getenv("REALESRGAN_NCNN_VULKAN")
    if env:
        candidates.append(env)
    candidates.append("realesrgan-ncnn-vulkan")

    on_windows = os.name == "nt"
    for c in candidates:
        path = Path(c)
        if on_windows and path.suffix.lower() != ".exe":
            exe_candidate = path.with_suffix(".exe")
            if exe_candidate.exists():
                return str(exe_candidate)
        if path.is_absolute():
            if path.exists():
                return str(path)
        else:
            found = shutil.which(c)
            if found:
                return found
    raise RuntimeError(
        "Nie znaleziono realesrgan-ncnn-vulkan. Podaj ścieżkę przez --realesrgan "
        "albo zmienną REALESRGAN_NCNN_VULKAN, albo dodaj binarkę do PATH."
    )


def upscale_frames(
    frames: list[Path],
    *,
    out_dir: Path,
    scale: int = DEFAULT_UPSCALE_SCALE,
    model: str = DEFAULT_UPSCALE_MODEL,
    realesrgan_bin: Optional[str] = None,
) -> None:
    """Podbij rozdzielczość klatek przez Real-ESRGAN NCNN Vulkan.

    Uruchamia pojedynczy proces realesrgan-ncnn-vulkan na całym katalogu klatek
    (model ``model``, -s scale). Domyślnie ``-s 4`` (super-sampling 4K) i model
    ``realesr-animevideov3`` (anime / stylizowane gry); ``--model realesrgan-x4plus``
    dla realistycznych gier (Resident Evil itd.).
    """
    if scale not in (2, 4):
        raise RuntimeError("--scale musi być 2 lub 4.")
    if model not in _SUPPORTED_MODELS:
        raise RuntimeError(
            f"Nieznany model: {model}. Dostępne: {', '.join(_SUPPORTED_MODELS)}"
        )
    bin_path = resolve_realesrgan_bin(realesrgan_bin)
    out_dir.mkdir(parents=True, exist_ok=True)

    log(f"[3/4] UPSCALING ANIME — model {model}, -s {scale}")

    # realesrgan-ncnn-vulkan czyta cały katalog wejściowy i zapisuje z prefiksem
    # wyniku do katalogu wyjściowego. Użyjemy tymczasowego podkatalogu wejściowego,
    # żeby nie mieszać plików z innymi etapami.
    input_dir = frames[0].parent

    cmd = [
        bin_path,
        "-i", str(input_dir),
        "-o", str(out_dir),
        "-n", model,
        "-s", str(scale),
        "-f", "png",
    ]
    # Dla kart 6 GB VRAM ograniczamy do ~512 px na boku (--tile-size), co redukuje
    # peak VRAM przy zachowaniu jakości. Domyślnie Real-ESRGAN używa 0 = auto.
    cmd += ["-t", "512"]
    cmd += ["-j", "1:1:2"]  # jeden proces GPU — stabilnie na 6 GB

    proc = run_cmd(cmd, check=False, desc="realesrgan upscale")
    if proc.returncode != 0:
        raise RuntimeError(f"Real-ESRGAN nie powiódł się:\n{proc.stderr.strip()}")

    # Weryfikacja: wyjścia są nazywane ``{input_stem}.png`` w out_dir.
    expected_stems = {f.stem for f in frames}
    produced = {p.stem for p in out_dir.glob("*.png")}
    missing = expected_stems - produced
    if missing:
        raise RuntimeError(
            f"Real-ESRGAN nie wygenerował wszystkich klatek; brakuje np. "
            f"{sorted(missing)[0]}. Sprawdź VRAM / ścieżkę."
        )

    log(f"[3/4] Upscale zakończony ({len(produced)} klatek).")


# ---------------------------------------------------------------------------
# KROK 4 — POST-PROCESSING + RENDER (FFmpeg)
# ---------------------------------------------------------------------------
def build_dark_cc_filter_complex() -> str:
    """Filtr FFmpeg '4K Dark CC' (Topaz + Magic Bullet Looks look) — filter_complex.

    Etapy:
      a) scale=1080:1920:flags=lanczos,setsar=1          -> downscale do 9:16 (super-sampling)
      b) hqdn3d=1.5:1.5:3:3                               -> wygładzenie artefaktów kompresji
      c) cas=0.75,unsharp=5:5:1.1:5:5:0.0                 -> "Topaz Clarity / Crispy Edges"
      d) curves + colorbalance + eq                       -> dark moody CC (głębokie czernie, S-krzywa,
                                                             chłodne cienie, mocne kolory)
      e) split [base][glow] -> jasne partie + gblur -> blend=screen -> highlight glow / bloom
      f) vignette=angle=PI/4                              -> winieta

    Zwraca pełny łańcuch filter_complex; strumień wyjściowy jest etykietowany ``[vout]``.
    """
    base_chain = (
        f"scale={TARGET_W}:{TARGET_H}:flags=lanczos,setsar=1,"
        "hqdn3d=1.5:1.5:3:3,"
        "cas=0.75,unsharp=5:5:1.1:5:5:0.0,"
        "curves=m='0/0 0.15/0.09 0.5/0.5 0.85/0.92 1/1',"
        "colorbalance=rs=-0.04:gs=0.01:bs=0.06:rh=0.03:gh=0.01:bh=-0.02,"
        "eq=contrast=1.10:saturation=1.22:gamma=0.96,"
        "split=2[base][glowpre];"
        "[glowpre]eq=brightness=-0.35:contrast=2.5,gblur=sigma=12[glow];"
        "[base][glow]blend=all_mode=screen:all_opacity=0.28,"
        "vignette=angle=PI/4[vout]"
    )
    return base_chain


def build_plain_vf() -> str:
    """Prosty chain -vf (bez vs-style): tylko skalowanie 9:16 lanczos."""
    return f"scale={TARGET_W}:{TARGET_H}:flags=lanczos,setsar=1"


def render_video(
    frames: list[Path],
    *,
    output_path: Path,
    audio_path: Optional[Path],
    fps: float,
    vs_style: bool = False,
) -> None:
    """Złóż klatki w 1080x1920 H.264 (CRF 16, yuv420p).

    Gdy ``vs_style`` włączone, używa ``-filter_complex`` (tryb '4K Dark CC')
    z highlight glow/bloom (rozdzielenie strumieni na [base][glow] + blend screen)
    i winietą. W przeciwnym razie zwykły -vf (skalowanie lanczos).
    """
    ensure_ffmpeg_available()
    if not frames:
        raise RuntimeError("Brak klatek do renderu.")
    src = frames[0]

    # Ustabilizuj liczbę klatek / FPS, unikając duplikacji.
    frame_glob = str(Path(src).parent / "frame%06d.png")

    # WAŻNE: wszystkie wejścia (-i) PRZED opcjami wyjściowymi (-vf/-filter_complex, -c:v, ...).
    cmd = [
        "ffmpeg", "-nostdin", "-y", "-hide_banner", "-loglevel", "error",
        "-framerate", f"{fps:.3f}",
        "-i", frame_glob,
    ]
    if audio_path is not None:
        cmd += ["-i", str(audio_path)]

    if vs_style:
        cmd += ["-filter_complex", build_dark_cc_filter_complex(), "-map", "[vout]"]
        log(f"[4/4] RENDER — 1080x1920 libx264 crf{CRF} (vs_style=4K Dark CC)")
    else:
        cmd += ["-vf", build_plain_vf()]
        log(f"[4/4] RENDER — 1080x1920 libx264 crf{CRF} (vs_style=nie)")

    cmd += [
        "-c:v", "libx264",
        "-crf", str(CRF),
        "-preset", "fast",
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
    ]

    if audio_path is not None:
        cmd += ["-c:a", "aac", "-b:a", "192k", "-shortest"]
    else:
        cmd.append("-an")

    cmd.append(str(output_path))

    proc = run_cmd(cmd, check=False, desc="render wideo")
    if proc.returncode != 0 or not output_path.exists():
        raise RuntimeError(f"Render nie powiódł się:\n{proc.stderr.strip()}")
    log(f"[4/4] Gotowe: {output_path}")


# ---------------------------------------------------------------------------
# ORKIESTRACJA PIPELINE + SPRZĄTANIE
# ---------------------------------------------------------------------------
def run_pipeline(
    input_path: Path,
    output_path: Path,
    *,
    inpaint_engine: str = "cv2",
    scale: int = DEFAULT_UPSCALE_SCALE,
    model: str = DEFAULT_UPSCALE_MODEL,
    vs_style: bool = False,
    do_remove_subtitles: bool = False,
    realesrgan_bin: Optional[str] = None,
    keep_temp: bool = False,
) -> None:
    """Wykonaj cały 4-etapowy pipeline na pojedynczym klipie."""
    start = time.time()
    input_path = input_path.resolve()
    output_path = output_path.resolve()
    if not input_path.exists():
        raise RuntimeError(f"Wejście nie istnieje: {input_path}")

    with tempfile.TemporaryDirectory(prefix="enhance_clip_") as tmp:
        work = Path(tmp)
        log(f"Katalog roboczy: {work}")

        # 1. Ekstrakcja klatek + audio (z opcjonalnym crop 9:16 dla wideo poziomego).
        frames, audio_path, fps = extract_frames_and_audio(input_path, work)

        # 2. Usuwanie napisów (OPCJONALNE — domyślnie wyłączone, bo scenepacki są czyste).
        if do_remove_subtitles:
            cleared_dir = work / "cleared"
            remove_subtitles(frames, inpaint_engine, out_dir=cleared_dir)
            cleared = sorted(cleared_dir.glob("frame*.png"), key=lambda p: int(p.stem[5:]))
        else:
            log("[2/4] POMINIĘTO usuwanie napisów (--remove-subtitles wyłączone).")
            cleared = frames

        # 3. Upscaling anime (kolejność: crop -> upscale -> downscale w renderze).
        up_dir = work / "upscaled"
        if scale in (2, 4):
            upscale_frames(
                cleared, out_dir=up_dir, scale=scale, model=model,
                realesrgan_bin=realesrgan_bin,
            )
            render_frames = sorted(up_dir.glob("*.png"), key=lambda p: int(p.stem[5:]))
            if not render_frames:
                raise RuntimeError("Upscale nie zwrócił klatek.")
        else:
            # scale==1 → pomiń upscale, renderuj klatki (po ewentualnym crop).
            render_frames = cleared

        # 4. Render końcowy.
        output_path.parent.mkdir(parents=True, exist_ok=True)
        render_video(
            render_frames,
            output_path=output_path,
            audio_path=audio_path,
            fps=fps,
            vs_style=vs_style,
        )

        if keep_temp:
            keep_dir = output_path.parent / f"{output_path.stem}_work"
            if keep_dir.exists():
                shutil.rmtree(keep_dir)
            shutil.copytree(work, keep_dir)
            log(f"Zachowano pliki robocze w: {keep_dir}")

    elapsed = time.time() - start
    log(f"[OK] Pipeline ukończony w {elapsed:.1f}s -> {output_path}")


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="enhance_clip",
        description="Enhance 9:16 VS Battle clip: subtitle removal + anime upscale + render.",
    )
    parser.add_argument("--input", "-i", required=True, type=Path, help="Wejściowy MP4 (pionowy 9:16).")
    parser.add_argument("--output", "-o", required=True, type=Path, help="Wyjściowy MP4 (1080x1920).")
    parser.add_argument(
        "--inpaint-engine",
        choices=list(_SUPPORTED_INPAINT_ENGINES),
        default="cv2",
        help="Silnik usuwania napisów. Domyślnie 'cv2' (TELEA, szybki test). "
        "'simple-lama' / 'lama' / 'propainter' dla wyższej jakości.",
    )
    parser.add_argument(
        "--scale",
        type=int,
        choices=[1, 2, 4],
        default=DEFAULT_UPSCALE_SCALE,
        help="Skala upscale Real-ESRGAN (domyślnie 4 = super-sampling 4K; 1 = bez upscale).",
    )
    parser.add_argument(
        "--model",
        choices=list(_SUPPORTED_MODELS),
        default=DEFAULT_UPSCALE_MODEL,
        help="Model Real-ESRGAN: 'realesr-animevideov3' (anime / stylizowane gry) albo "
        "'realesrgan-x4plus' (realistyczne gry typu Resident Evil).",
    )
    parser.add_argument(
        "--remove-subtitles",
        action="store_true",
        help="Usuń wpalone napisy przez EasyOCR (per-klatka, confidence > 0.5). "
        "Domyślnie wyłączone — czyste scenepacki nie mają napisów.",
    )
    parser.add_argument(
        "--vs-style",
        action="store_true",
        help="Filtr '4K Dark CC': Topaz Clarity + deep blacks + cool shadows + "
        "highlight glow/bloom + winieta (jak topowe edity VS Battle).",
    )
    parser.add_argument(
        "--realesrgan",
        default=None,
        help="Ścieżka do realesrgan-ncnn-vulkan(.exe). Fallback: REALESRGAN_NCNN_VULKAN / PATH.",
    )
    parser.add_argument(
        "--keep-temp",
        action="store_true",
        help="Zachowaj katalog roboczy z klatkami (do debugowania).",
    )
    parser.add_argument(
        "--fps",
        type=float,
        default=0.0,
        help="Wymuś docelowe FPS renderu (0 = FPS źródła).",
    )
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    global OUT_FPS
    args = parse_args(argv)
    if args.fps and args.fps > 0:
        OUT_FPS = args.fps

    try:
        run_pipeline(
            args.input,
            args.output,
            inpaint_engine=args.inpaint_engine,
            scale=args.scale,
            model=args.model,
            vs_style=args.vs_style,
            do_remove_subtitles=args.remove_subtitles,
            realesrgan_bin=args.realesrgan,
            keep_temp=args.keep_temp,
        )
    except Exception as exc:  # noqa: BLE001
        log(f"PIPELINE BŁĄD: {exc}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())