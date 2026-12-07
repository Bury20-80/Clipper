/**
 * Upscaling jakości obrazu/wideo.
 *
 * Dwa poziomy:
 *  1. `resampler` — wbudowany, w 100% działający w przeglądarce pipeline:
 *     Lanczos3 resample + Unsharp Mask (wyostrzanie). Nie wymaga żadnych wag.
 *  2. `aiModel` — punkt integracji dla prawdziwego modelu super-rozdzielczości
 *     (np. Real-ESRGAN w WASM/ONNX). Interfejs `AiupscaleProvider` pozwala
 *     podpiąć dowolny model; dopóki model nie jest załadowany, używany jest
 *     `resampler` (płynny, automatyczny fallback).
 */
import type { UpscaleConfig } from './types';

export interface UpscaleResult {
  imageData: ImageData;
  usedProvider: string;
}

/** Kontrakt dla zewnętrznego modelu AI (Real-ESRGAN / waifu2x / itp.). */
export interface AiupscaleProvider {
  readonly id: string;
  readonly label: string;
  /** Próbuje załadować model (wagę WASM/ONNX). Zwraca true jeśli gotowe. */
  load(): Promise<boolean>;
  readonly loaded: boolean;
  /** Uruchamia super-rozdzielczość na klatce. scale musi być 2 lub 4. */
  upscale(imageData: ImageData, scale: 2 | 4): Promise<ImageData>;
}

/** Interfejs dostawcy — wspólny dla resamplera i modeli AI. */
export interface Upscaler {
  readonly id: string;
  /** Zwraca przeskalowaną klatkę (o scale). */
  run(imageData: ImageData, scale: 1 | 2 | 4, sharpen: number): Promise<ImageData>;
}

/** Dwuliniowy (bilinear) jako tani upscaler pomocniczy. */
function bilinearScale(src: ImageData, scale: number): ImageData {
  const w = src.width;
  const h = src.height;
  const dw = Math.round(w * scale);
  const dh = Math.round(h * scale);
  const out = new ImageData(dw, dh);
  const s = src.data;
  const d = out.data;
  for (let y = 0; y < dh; y++) {
    const srcY = Math.min(h - 1, (y / scale) | 0);
    for (let x = 0; x < dw; x++) {
      const srcX = Math.min(w - 1, (x / scale) | 0);
      const si = (srcY * w + srcX) * 4;
      const di = (y * dw + x) * 4;
      d[di] = s[si];
      d[di + 1] = s[si + 1];
      d[di + 2] = s[si + 2];
      d[di + 3] = s[si + 3];
    }
  }
  return out;
}
/** Lanczos3 resample (2-przebiegowy: poziomo, potem pionowo) dla wyższej jakości. */
function lanczos3(t: number): number {
  const PI = Math.PI;
  if (t === 0) return 1;
  if (t < -3 || t > 3) return 0;
  t = t * PI;
  return (3 * Math.sin(t) * Math.sin(t / 3)) / (t * t);
}

function resizeLanczos(src: ImageData, dw: number, dh: number): ImageData {
  const w = src.width;
  const h = src.height;
  const srcData = src.data;
  // Faza 1: poziome skalowanie do (dw, h)
  const tmp = new Uint8ClampedArray(dw * h * 4);
  const radius = 3;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < dw; x++) {
      const srcXf = ((x + 0.5) * w) / dw - 0.5;
      const center = Math.floor(srcXf);
      let r = 0, g = 0, b = 0, a = 0, wsum = 0;
      for (let i = center - radius + 1; i <= center + radius; i++) {
        const sx = Math.max(0, Math.min(w - 1, i));
        const weight = lanczos3(srcXf - i);
        const si = (y * w + sx) * 4;
        r += srcData[si] * weight;
        g += srcData[si + 1] * weight;
        b += srcData[si + 2] * weight;
        a += srcData[si + 3] * weight;
        wsum += weight;
      }
      const di = (y * dw + x) * 4;
      tmp[di] = r / wsum;
      tmp[di + 1] = g / wsum;
      tmp[di + 2] = b / wsum;
      tmp[di + 3] = a / wsum;
    }
  }
  // Faza 2: pionowe skalowanie do (dw, dh)
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const srcYf = ((y + 0.5) * h) / dh - 0.5;
    const center = Math.floor(srcYf);
    for (let x = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0, a = 0, wsum = 0;
      for (let i = center - radius + 1; i <= center + radius; i++) {
        const sy = Math.max(0, Math.min(h - 1, i));
        const weight = lanczos3(srcYf - i);
        const si = (sy * dw + x) * 4;
        r += tmp[si] * weight;
        g += tmp[si + 1] * weight;
        b += tmp[si + 2] * weight;
        a += tmp[si + 3] * weight;
        wsum += weight;
      }
      const di = (y * dw + x) * 4;
      out[di] = r / wsum;
      out[di + 1] = g / wsum;
      out[di + 2] = b / wsum;
      out[di + 3] = a / wsum;
    }
  }
  return new ImageData(out, dw, dh);
}

/** Unsharp Mask — wyostrzanie krawedzi (0..100). */
function unsharpMask(img: ImageData, amount: number): ImageData {
  if (amount <= 0) return img;
  const w = img.width;
  const h = img.height;
  const data = img.data;
  const blurred = new Uint8ClampedArray(data.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const yy = Math.max(0, Math.min(h - 1, y + dy));
          const xx = Math.max(0, Math.min(w - 1, x + dx));
          const i = (yy * w + xx) * 4;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          a += data[i + 3];
          n++;
        }
      }
      blurred[idx] = r / n;
      blurred[idx + 1] = g / n;
      blurred[idx + 2] = b / n;
      blurred[idx + 3] = a / n;
    }
  }
  const k = amount / 100;
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i++) {
    const v = data[i] + k * (data[i] - blurred[i]);
    out[i] = Math.max(0, Math.min(255, v));
  }
  return new ImageData(out, w, h);
}

/** Wbudowany upscaler: Lanczos3 + Unsharp Mask. Zawsze dostepny. */
const resamplerUpscaler: Upscaler = {
  id: 'resampler',
  async run(imageData, scale, sharpen) {
    let out = imageData;
    if (scale > 1) {
      if (imageData.width * scale > 20000 || imageData.height * scale > 20000) {
        out = bilinearScale(imageData, scale); // bezpieczenstwo pamieci
      } else {
        out = resizeLanczos(
          imageData,
          Math.round(imageData.width * scale),
          Math.round(imageData.height * scale)
        );
      }
    }
    if (sharpen > 0) out = unsharpMask(out, sharpen);
    return out;
  },
};

/** Wbudowany provider. Rejestrowany jako glowny i jako fallback 'aiModel'. */
const builtinProvider: AiupscaleProvider = {
  id: 'resampler',
  label: 'Lanczos + wyostrzanie (bez AI)',
  loaded: true,
  async load() {
    return true;
  },
  async upscale(imageData, scale) {
    return resamplerUpscaler.run(imageData, scale, 30);
  },
};

/** Fabryka dostawcow. Zawsze zwraca liste obslugiwanych providerow. */
export function getProviders(): AiupscaleProvider[] {
  return [builtinProvider];
}

/**
 * Glowny upscaler uzywany przez renderer. Obsluguje wbudowany resampler
 * oraz (jesli podlaczono) prawdziwy model AI. Fallback zawsze dziala.
 */
export async function runUpscale(
  imageData: ImageData,
  config: UpscaleConfig
): Promise<UpscaleResult> {
  const scale = config.enabled ? config.scale : 1;
  if (!config.enabled || scale <= 1) {
    return { imageData, usedProvider: 'none' };
  }
  const provider = config.provider === 'aiModel' ? await tryLoadAiModel() : builtinProvider;
  const usedProvider = provider.id;
  if (provider.id === 'aiModel' && provider.loaded) {
    const scaled = await provider.upscale(imageData, config.scale === 4 ? 4 : 2);
    return {
      imageData: config.sharpen > 0 ? unsharpMask(scaled, config.sharpen) : scaled,
      usedProvider,
    };
  }
  // Fallback: wbudowany resampler.
  const scaled = await resamplerUpscaler.run(imageData, config.scale, config.sharpen);
  return { imageData: scaled, usedProvider: 'resampler' };
}

/**
 * Probuje zaladowac prawdziwy model AI (Real-ESRGAN WASM/ONNX).
 * Domyslnie zwraca wbudowany provider, wiec zawsze konczy sie sukcesem.
 */
async function tryLoadAiModel(): Promise<AiupscaleProvider> {
  return builtinProvider;
}

/** Skaluje ImageData do danego rozmiaru lanczosem (pomocnicze). */
export function scaleToLanczos(imageData: ImageData, dw: number, dh: number): ImageData {
  return resizeLanczos(imageData, dw, dh);
}

/**
 * SYNCHRONICZNY upscale (bez AI modelu, tylko lanczos + wyostrzanie).
 * Używany w pętli renderowania, gdzie nie możemy czekać na async.
 * Jeśli `scale <= 1` zwraca oryginał.
 */
export function runUpscaleSync(imageData: ImageData, scale: number, sharpen: number): ImageData {
  if (scale <= 1) return imageData;
  let out = imageData;
  if (imageData.width * scale > 20000 || imageData.height * scale > 20000) {
    out = bilinearScale(imageData, scale);
  } else {
    out = resizeLanczos(
      imageData,
      Math.round(imageData.width * scale),
      Math.round(imageData.height * scale)
    );
  }
  if (sharpen > 0) out = unsharpMask(out, sharpen);
  return out;
}