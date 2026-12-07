/**
 * Ladowanie ffmpeg.wasm (single-threaded @ffmpeg/core 0.12.10).
 *
 * Rdzen `/ffmpeg-core/*` serwuje nasz backend (ten sam origin), a worker to
 * WLASNA, KLASYCZNA implementacja protokolu (`/ffmpeg-worker.js`, patrz
 * src/video/ffmpegWorkerSource.ts i public/ffmpeg-worker.js).
 *
 * DLACZEGO WLASNY KLIENT, A NIE `FFmpeg` z @ffmpeg/ffmpeg (przyczyna braku MP4):
 * `FFmpeg.load()` tworzy worker jako `new Worker(url, { type: 'module' })`,
 * a modulowe workery NIE MAJA `importScripts()` — rdzen UMD nigdy sie nie
 * ladowal ("Module scripts don't support importScripts()"), load() rzucal blad,
 * a eksport nie mial czego pobrac. Tutaj worker jest KLASYCZNY (bez `type`)
 * i mowi tym samym protokolem (LOAD/EXEC/WRITE_FILE/...).
 */

const LOCAL_CORE_PATH = '/ffmpeg-core/ffmpeg-core.js';
const LOCAL_WASM_PATH = '/ffmpeg-core/ffmpeg-core.wasm';
/** Klasyczny worker udostepniany przez server.ts (plik z public/, bez bundlera). */
const LOCAL_WORKER_PATH = '/ffmpeg-worker.js';

let ffmpegPromise: Promise<FfmpegClient | null> | null = null;
let loaded = false;
let current: FfmpegClient | null = null;
let dead = false;

/**
 * Rodzaj komunikatu z @ffmpeg/ffmpeg (FFMessageType). Musi byc identyczny
 * z protokolem workera (`/ffmpeg-worker.js`).
 */
const M = {
  LOAD: 'LOAD',
  EXEC: 'EXEC',
  FFPROBE: 'FFPROBE',
  WRITE_FILE: 'WRITE_FILE',
  READ_FILE: 'READ_FILE',
  DELETE_FILE: 'DELETE_FILE',
  RENAME: 'RENAME',
  CREATE_DIR: 'CREATE_DIR',
  LIST_DIR: 'LIST_DIR',
  DELETE_DIR: 'DELETE_DIR',
  ERROR: 'ERROR',
  PROGRESS: 'PROGRESS',
  LOG: 'LOG',
  MOUNT: 'MOUNT',
  UNMOUNT: 'UNMOUNT',
} as const;

interface PendingMessage {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

/**
 * Minimalny klient protokolu ffmpeg.wasm.
 *
 * Dlaczego nie `FFmpeg` z @ffmpeg/ffmpeg: biblioteka tworzy worker jako
 * `new Worker(url, { type: 'module' })`, a modulowe workery NIE MAJA
 * `importScripts()` — rdzen UMD sie nie laduje ("Module scripts don't support
 * importScripts()"), a co za tym idzie eksport MP4 nie mial czego pobrac.
 * Tu worker jest KLASYCZNY (bez `type`), wiec importScripts() dziala.
 */
class FfmpegClient {
  private worker: Worker | null = null;
  private readonly pending = new Map<number, PendingMessage>();
  private readonly logListeners: Array<(msg: string) => void> = [];
  private readonly progressListeners: Array<(p: { progress: number; time: number }) => void> = [];
  private nextId = 1;
  private loadPromise: Promise<void> | null = null;

  constructor(private readonly workerUrl: string) {}

  /** Laduje rdzen (jednorazowo). Kolejne wywolania zwracaja ten sam Promise. */
  load(coreURL: string, wasmURL: string, { signal }: { signal?: AbortSignal } = {}): Promise<void> {
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      if (!this.worker) {
        this.worker = new Worker(this.workerUrl, { name: 'ffmpeg' });
        this.attachHandlers(this.worker);
      }
      await this.send(M.LOAD, { coreURL, wasmURL }, undefined, signal);
    })().catch((err) => {
      this.loadPromise = null; // pozwol ponowic pozniej
      throw err;
    });
    return this.loadPromise;
  }

  exec(args: string[], timeout = -1, { signal }: { signal?: AbortSignal } = {}): Promise<number> {
    return this.send(M.EXEC, { args, timeout }, undefined, signal) as Promise<number>;
  }

  writeFile(path: string, data: Uint8Array, { signal }: { signal?: AbortSignal } = {}): Promise<void> {
    return this.send(M.WRITE_FILE, { path, data }, [data.buffer as ArrayBuffer], signal).then(() => undefined);
  }

  readFile(path: string, encoding: 'binary' | 'utf8' = 'binary'): Promise<Uint8Array | string> {
    return this.send(M.READ_FILE, { path, encoding }) as Promise<Uint8Array | string>;
  }

  deleteFile(path: string): Promise<void> {
    return this.send(M.DELETE_FILE, { path }).then(() => undefined);
  }

  on(event: 'log' | 'progress', cb: ((msg: string) => void) | ((p: { progress: number; time: number }) => void)): void {
    if (event === 'log') this.logListeners.push(cb as (msg: string) => void);
    else this.progressListeners.push(cb as (p: { progress: number; time: number }) => void);
  }

  terminate(): void {
    for (const { reject } of this.pending.values()) reject(new Error('ffmpeg terminated'));
    this.pending.clear();
    try {
      this.worker?.terminate();
    } catch {
      /* ignore */
    }
    this.worker = null;
    this.loadPromise = null;
  }

  private attachHandlers(worker: Worker): void {
    worker.onmessage = (event: MessageEvent) => {
      const { id, type, data } = event.data || {};
      if (type === M.LOG) {
        this.logListeners.forEach((f) => f(String(data)));
        return;
      }
      if (type === M.PROGRESS) {
        this.progressListeners.forEach((f) => f(data as { progress: number; time: number }));
        return;
      }
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (type === M.ERROR) p.reject(new Error(String(data)));
      else p.resolve(data);
    };
    worker.onerror = (ev) => {
      const err = new Error(ev?.message || 'Blad workera ffmpeg.');
      this.loadPromise = null;
      for (const { reject } of this.pending.values()) reject(err);
      this.pending.clear();
    };
  }

  /** Wysyla komunikat do workera i czeka na odpowiedz (ERROR -> reject). */
  private send(
    type: string,
    data: unknown,
    transfer: ArrayBuffer[] = [],
    signal?: AbortSignal
  ): Promise<unknown> {
    if (!this.worker) return Promise.reject(new Error('ffmpeg is not loaded, call load() first'));
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      if (signal) {
        signal.addEventListener(
          'abort',
          () => {
            this.pending.delete(id);
            reject(new DOMException(`Message # ${id} was aborted`, 'AbortError'));
          },
          { once: true }
        );
      }
      worker.postMessage({ id, type, data }, transfer);
    });
  }
}

function appOrigin(): string {
  return typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
}

/**
 * Laduje (raz) rdzen i zwraca klienta ffmpeg.wasm albo null, gdy sie nie da.
 *
 * Zwraca `null` (zamiast rzucac), zeby caly eksport konczyl sie czytelnym
 * bledem w panelu, a nie zerwanym Promise.
 */
export async function loadFfmpeg(): Promise<FfmpegClient | null> {
  if (dead) return null; // worker padl (np. brak pamieci) — nie ma sensu probowac w kolko
  if (ffmpegPromise) return ffmpegPromise;
  ffmpegPromise = (async () => {
    if (typeof Worker === 'undefined') {
      console.warn('[ffmpeg.wasm] brak Web Workerow w tej przegladarce.');
      return null;
    }
    const origin = appOrigin();
    const ff = new FfmpegClient(`${origin}${LOCAL_WORKER_PATH}`);
    try {
      await ff.load(`${origin}${LOCAL_CORE_PATH}`, `${origin}${LOCAL_WASM_PATH}`);
      ff.on('log', (msg: unknown) => {
        // Worker wysyla obiekty { type, message } — logujemy sam tekst.
        const entry = msg as { type?: string; message?: string } | string;
        const text = typeof entry === 'string' ? entry : `${entry?.type ?? 'info'}: ${entry?.message ?? ''}`;
        console.info('[ffmpeg]', text);
        // Diagnostyka (e2e): jesli strona zbiera logi, dopisz je (ostatnie 60 linii).
        const bag = (globalThis as unknown as { __E2E_FFLOG__?: string[] }).__E2E_FFLOG__;
        if (Array.isArray(bag)) {
          bag.push(text);
          if (bag.length > 60) bag.shift();
        }
      });
      loaded = true;
      current = ff;
      return ff;
    } catch (err) {
      console.warn('[ffmpeg.wasm] nie udalo sie zaladowac rdzenia:', err);
      ff.terminate();
      loaded = false;
      ffmpegPromise = null; // pozwol ponowic pozniej
      return null;
    }
  })();
  return ffmpegPromise;
}

/** Instancja, ktora juz dziala (null przed pierwszym udanym load()). */
export function currentFfmpeg(): FfmpegClient | null {
  return current;
}

/**
 * Zamyka padniety worker (po bledzie transkodowania) i zwalnia pamiec WASM.
 * Nastepne loadFfmpeg() utworzy czysty worker — to naprawia najczestsza
 * przyczyne braku MP4 przy powtornym eksporcie.
 */
export function resetFfmpeg(): void {
  try {
    current?.terminate();
  } catch {
    /* ignore */
  }
  current = null;
  loaded = false;
  dead = false;
  ffmpegPromise = null;
}

export function isFfmpegLoaded(): boolean {
  return loaded;
}

/** Czy przegladarka w ogole ma WebAssembly (warunek konieczny). */
export function hasWasmSupport(): boolean {
  return typeof WebAssembly !== 'undefined' && typeof WebAssembly.instantiate === 'function';
}

export type { FfmpegClient };

