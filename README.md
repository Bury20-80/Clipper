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

### Podgląd efektu przed dodaniem (hover preview)

1. Wgraj swoje MP4 (przycisk „Otwórz wideo” lub przeciągnij plik na ekran startowy).
2. Przejdź do zakładki **Efekty** w prawym panelu.
3. **Najedź** kursorem na dowolny filtr w katalogu albo na preset — odtwarzacz od razu
   pokazuje, jak będzie wyglądał obraz z tym efektem (dolna plakietka: „Podgląd efektu: <nazwa>”).
4. **Klik** dodaje filtr do stosu (wtedy efekt staje się częścią projektu i trafia do eksportu).
5. Zjazd kursora z filtra przywraca obraz do aktualnego stanu stosu.

Podgląd działa też z klawiatury (Tab przewija po kafelkach), a każdy kafelek ma własną
miniaturę-gradient pokrytą tym samym CSS-em filtra. Logika: `catalogPreview()`,
`singleFilterCss()` i `appendFilterCss()` w `src/filters/filterCatalog.ts`.

## Eksport: zawsze MP4

Aplikacja zapisuje **wyłącznie pliki `.mp4`** (H.264 + AAC, `yuv420p`, `+faststart`),
gotowe pod TikTok / Reels / Shorts oraz Windows i telefony. Nie ma już wyboru WebM
ani cichego fallbacku do WebM.

Jak to działa:
1. Obraz/klip jest nagrywany przez `MediaRecorder` (WebM — jedyny niezawodny kontener przeglądarek).
2. `ffmpeg.wasm` konwertuje nagranie do prawdziwego MP4 **lokalnie w przeglądarce**.
3. Rdzeń `/ffmpeg-core/*` serwuje `server.ts`; worker `/ffmpeg-worker.js` to własna,
   **klasyczna** (nie-modułowa) implementacja protokołu — patrz `src/video/ffmpegWorkerSource.ts`
   (ten sam kod w `public/ffmpeg-worker.js`).
4. Klienta protokołu **nie** bierzemy z `@ffmpeg/ffmpeg`: jego `load()` tworzy worker
   jako `new Worker(url, { type: 'module' })`, a modułowe workery nie mają
   `importScripts()` — rdzeń UMD się nie ładował ("Module scripts don't support
   importScripts()"), `load()` rzucał błąd i eksport nie miał czego pobrać
   (`Nie udalo sie zaladowac silnika MP4`). Dlatego `src/video/ffmpeg.ts` ma własny,
   minimalny klient (`FfmpegClient`) na tym samym protokole, a worker jest tworzony
   bez `type` (klasyczny).
5. Transkod sprawdza **kod wyjścia** `exec()` (biblioteka nie rzuca — zwraca kod),
   ma własny limit czasu (10 min zamiast domyślnych 30 s) i waliduje nagłówek MP4
   (`ftyp` + `avc1`), więc nie da się zapisać WebM-a pod nazwą `.mp4`.
6. Jeśli MP4 nie da się utworzyć w przeglądarce, eksport **automatycznie konwertuje
   plik na serwerze** natywnym FFmpeg (`POST /api/convert/webm-to-mp4` →
   `GET /api/convert/:id/mp4`) i pobiera gotowy `.mp4`. Dzięki temu pobieranie MP4
   działa zawsze — także gdy ffmpeg.wasm nie wystartuje albo zabraknie mu pamięci
   (długie klipy 1080×1920). Wymagany jest `ffmpeg` na PATH (jest w wymaganiach).
7. Po błędzie worker WASM jest zamykany i tworzony od nowa, więc kolejny eksport
   nie utknie.

## Diagnostyka (szybkie testy)

```bash
# 1. Typy + build produkcyjny
npx tsc --noEmit
bun run build

# 2. Importy modułów Pythona (scene_detector, vlm_analyzer, main, ...)
python tests/_py_import_check.py

# 3. Smoke test HTTP działającego serwera (dev lub prod)
node tests/_http_smoke.mjs            # sprawdza SPA, /api, /ffmpeg-core, blokadę SSRF
node tests/_wait_port.mjs 3000 25     # czeka, aż port zacznie nasłuchiwać

# 4. Kontrakt eksportu MP4 (statyczne asercje: nazwa .mp4, brak fallbacku WebM,
#    H.264/AAC, klasyczny worker ffmpeg, /ffmpeg-worker.js)
node tests/_mp4_contract.mjs
```

Test w przeglądarce (wymaga Chrome): `node tests/_run_mp4_in_chrome.mjs`
uruchamia headless Chrome przez DevTools Protocol i sprawdza, że z WebM powstaje
prawdziwy plik MP4 (`ftyp` + `avc1`).

Smoke test czyta `PORT` ze zmiennych środowiskowych (domyślnie 3000) albo przyjmuje
`baseUrl` jako argument. Serwer przy zajętym porcie kończy się czytelnym komunikatem
(można ustawić inny port: `PORT=3001 npm run dev`).

