"""Smoke check: importer paczek Pythona uzywanych przez pipeline (src.main itd.).

Uruchomienie z katalogu glownego repo:
    python tests/_py_import_check.py
Kod wyjscia 0 = wszystkie moduly importuja sie poprawnie.
"""
from __future__ import annotations

import importlib
import sys
import traceback
from pathlib import Path

# Uruchamiane jako `python tests/_py_import_check.py` -> katalog repo musi byc na sys.path.
ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

MODULES = [
    "src.clip_exporter",
    "src.enhance_clip",
    "src.scene_detector",
    "src.schemas",
    "src.vlm_analyzer",
    "src.main",
]


def main() -> int:
    failures = 0
    for name in MODULES:
        try:
            importlib.import_module(name)
        except Exception:  # noqa: BLE001 - raportujemy pelny traceback
            failures += 1
            print(f"FAIL import {name}")
            traceback.print_exc(file=sys.stdout)
        else:
            print(f"OK   import {name}")
    print(f"{'PASS' if failures == 0 else 'FAIL'} {len(MODULES) - failures}/{len(MODULES)}")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
