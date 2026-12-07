import React, { useEffect, useRef, useState } from 'react';
import type { CropRect } from '../video/types';

interface Pt {
  x: number;
  y: number;
}

interface CropOverlayProps {
  crop: CropRect;
  aspectRatio: { w: number; h: number } | null;
  onCrop: (next: CropRect) => void;
  disabled?: boolean;
}

/**
 * Interaktywna ramka kadrowania z 8 uchwytami.
 * Wszystkie wartosci w przestrzeni unormowanej 0..1 (x,y lewy-gorny rog).
 */
export default function CropOverlay({
  crop,
  aspectRatio,
  onCrop,
  disabled = false,
}: CropOverlayProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ handle: string | null; start: Pt; origin: CropRect } | null>(
    null
  );

  const container = ref.current;

  useEffect(() => {
    if (!drag || !container || disabled) return;
    const onMove = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      const px = clamp((e.clientX - rect.left) / rect.width, 0, 1);
      const py = clamp((e.clientY - rect.top) / rect.height, 0, 1);
      const dx = px - drag.start.x;
      const dy = py - drag.start.y;
      onCrop(clampRect(applyHandle(drag.handle, drag.origin, dx, dy, aspectRatio)));
    };
    const onUp = () => setDrag(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [drag, container, aspectRatio, onCrop, disabled]);

  const onDown = (handle: string | null) => (e: React.PointerEvent) => {
    if (disabled || !container) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = container.getBoundingClientRect();
    setDrag({
      handle,
      start: { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height },
      origin: { ...crop },
    });
  };

  const boxStyle = {
    left: `${crop.x * 100}%`,
    top: `${crop.y * 100}%`,
    width: `${crop.width * 100}%`,
    height: `${crop.height * 100}%`,
  };

  const handles: Array<{ id: string; cls: string }> = [
    { id: 'nw', cls: 'left-0 top-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize' },
    { id: 'n', cls: 'left-1/2 top-0 -translate-x-1/2 -translate-y-1/2 cursor-ns-resize' },
    { id: 'ne', cls: 'right-0 top-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize' },
    { id: 'e', cls: 'right-0 top-1/2 translate-x-1/2 -translate-y-1/2 cursor-ew-resize' },
    { id: 'se', cls: 'right-0 bottom-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize' },
    { id: 's', cls: 'left-1/2 bottom-0 -translate-x-1/2 translate-y-1/2 cursor-ns-resize' },
    { id: 'sw', cls: 'left-0 bottom-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize' },
    { id: 'w', cls: 'left-0 top-1/2 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize' },
  ];

  return (
    <div ref={ref} className="absolute inset-0 z-10 touch-none">
      <div
        className="absolute border-2 border-sky-400 shadow-[0_0_0_9999px_rgba(0,0,0,0.5)]"
        style={boxStyle}
        onPointerDown={onDown('move')}
      >
        <div className="absolute left-1/3 top-0 bottom-0 w-px bg-white/30" />
        <div className="absolute left-2/3 top-0 bottom-0 w-px bg-white/30" />
        <div className="absolute top-1/3 left-0 right-0 h-px bg-white/30" />
        <div className="absolute top-2/3 left-0 right-0 h-px bg-white/30" />
        <div className="absolute -bottom-7 left-1/2 -translate-x-1/2 rounded bg-black/70 px-2 py-0.5 text-[10px] font-mono text-sky-200 pointer-events-none">
          {Math.round(crop.width * 1000) / 10}% x {Math.round(crop.height * 1000) / 10}%
        </div>
      </div>
      {handles.map((h) => (
        <div
          key={h.id}
          onPointerDown={onDown(h.id)}
          className={`absolute h-3 w-3 rounded-sm border border-white bg-sky-500 shadow ${h.cls}`}
        />
      ))}
    </div>
  );
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function clampRect(r: CropRect): CropRect {
  const w = Math.min(1, Math.max(0.02, r.width));
  const h = Math.min(1, Math.max(0.02, r.height));
  const x = Math.min(1 - w, Math.max(0, r.x));
  const y = Math.min(1 - h, Math.max(0, r.y));
  return { x, y, width: w, height: h };
}

/** Aplikuje ruch uchwytu, zachowujac proporcje gdy aspectRatio != null. */
function applyHandle(
  handle: string | null,
  orig: CropRect,
  dx: number,
  dy: number,
  aspect: { w: number; h: number } | null
): CropRect {
  let x = orig.x;
  let y = orig.y;
  let w = orig.width;
  let h = orig.height     ;
  const ratio = aspect ? aspect.w / aspect.h : null;

  if (handle === 'move') {
    return { x: x + dx, y: y + dy, width: w, height: h };
  }

  if (handle && handle.includes('w')) {
    w = Math.max(0.02, w - dx);
    x = orig.x + (orig.width - w);
    if (ratio !== null) {
      h = w / ratio;
      y = orig.y + (orig.height - h) / 2;
    }
  } else if (handle && handle.includes('e')) {
    w = Math.max(0.02, w + dx);
    if (ratio !== null) {
      h = w / ratio;
      y = orig.y + (orig.height - h) / 2;
    }
  }
  if (handle && handle.includes('n')) {
    h = Math.max(0.02, h - dy);
    y = orig.y + (orig.height - h);
    if (ratio !== null) {
      w = h * ratio;
      x = orig.x + (orig.width - w) / 2;
    }
  } else if (handle && handle.includes('s')) {
    h = Math.max(0.02, h + dy);
    if (ratio !== null) {
      w = h * ratio;
      x = orig.x + (orig.width - w) / 2;
    }
  }
  return { x, y, width: w, height: h };
}