<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Semantic Video Clipper — VS Battle 9:16

Narzędzie wyspecjalizowane **wyłącznie** w przerabianiu plików MP4 (cutscenki z gier,
anime, filmy) na gotowe, frame-accurate klipy w formacie **9:16 (1080×1920)**
zoptymalizowane pod edity typu VS Battle (TikTok / Reels / Shorts).

## Workflow

`Upload MP4` → `Shot Detection (PySceneDetect)` → `VLM Scoring pod VS Battle (Gemini)`
→ `Smart 9:16 Crop & Export (FFmpeg)` → `Podgląd i pobranie klipów / paczki ZIP`

### Kategorie VS Battle

| Kategoria         | Opis                                        |
|-------------------|---------------------------------------------|
| `INTRO_AURA`      | wejście postaci, zbliżenie twarzy/oczu      |
| `ACTION_SPEED`    | szybki ruch, dash, unik, zamach bronią      |
| `IMPACT_STRENGTH` | uderzenie, eksplozja, impact frames         |
| `HAX_ABILITY`     | moc, magia, efekty specjalne, ultimate      |
| `FLEX_VICTORY`    | uśmiech, stanie nad przeciwnikiem           |

Każde ujęcie dostaje `vs_score` (0–100) oraz `focal_x` (0.0–1.0) — pozycję głównej
postaci używaną przez smart 9:16 crop.

### Nazewnictwo plików

`{rank:02d}_{category}_score{vs_score}_{start_ms}ms.mp4`
(np. `01_IMPACT_STRENGTH_score96_14200ms.mp4`)

## Uruchomienie lokalne

1. `npm install`
2. Ustaw `GEMINI_API_KEY` w `.env` (wymagany do scoringu Gemini)
3. `npm run dev` — aplikacja w trybie deweloperskim z Vite
4. Python: `pip install -r requirements.txt` (PySceneDetect, OpenCV, pydantic, google-genai)

## Wymagania systemowe

- Node.js + FFmpeg (na PATH, dla eksportu klipów i probingów `ffprobe`)
- Python 3.11+ z zależnościami z `requirements.txt`
