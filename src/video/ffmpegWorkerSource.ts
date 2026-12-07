/**
 * Wlasny, klasyczny worker ffmpeg.wasm (bez zaleznosci, bez bundlera).
 *
 * Dlaczego nie worker z @ffmpeg/ffmpeg: build ESM wymusza worker MODULOWY
 * (bez `importScripts`, ktorego wymaga rdzen UMD), a klasyczny nie przyjmie
 * ESM `import` — w obu przypadkach rdzen sie nie laczyl, przez co eksport
 * konczyl sie plikiem WebM. Ten worker pisze sam siebie: ładuje rdzen UMD
 * przez importScripts i udostepnia ten sam protokol (LOAD/EXEC/...).
 *
 * Ten sam kod jest w `public/ffmpeg-worker.js` (plik serwowany bezposrednio,
 * z pominieciem bundlera — patrz loadFfmpeg() w ffmpeg.ts). Trzymaj oba w zgodzie.
 *
 * Kody typow musza byc identyczne z FFMessageType z @ffmpeg/ffmpeg.
 */
export const FFMPEG_WORKER_SOURCE = String.raw`
const M = {
  LOAD: 'LOAD', EXEC: 'EXEC', FFPROBE: 'FFPROBE',
  WRITE_FILE: 'WRITE_FILE', READ_FILE: 'READ_FILE', DELETE_FILE: 'DELETE_FILE',
  RENAME: 'RENAME', CREATE_DIR: 'CREATE_DIR', LIST_DIR: 'LIST_DIR',
  DELETE_DIR: 'DELETE_DIR', ERROR: 'ERROR', DOWNLOAD: 'DOWNLOAD',
  PROGRESS: 'PROGRESS', LOG: 'LOG', MOUNT: 'MOUNT', UNMOUNT: 'UNMOUNT',
};
let ffmpeg;

/** Bezpieczne klonowanie danych przed postMessage (gdy struktura jest niezbywalna). */
const clone = (value) => {
  try {
    return structuredClone(value);
  } catch (e) {
    return value;
  }
};

const load = async ({ coreURL, wasmURL }) => {
  const first = !ffmpeg;
  // Rdzen UMD wymaga importScripts -> dlatego ten worker jest KLASYCZNY.
  importScripts(coreURL);
  const factory = self.createFFmpegCore;
  if (!factory) throw new Error('failed to import ffmpeg-core.js');
  ffmpeg = await factory({ mainScriptUrlOrBlob: coreURL + '#' + btoa(JSON.stringify({ wasmURL: wasmURL || coreURL.replace(/\.js$/, '.wasm') })) });
  ffmpeg.setLogger((d) => self.postMessage({ type: M.LOG, data: d }));
  ffmpeg.setProgress((d) => self.postMessage({ type: M.PROGRESS, data: d }));
  return first;
};
const exec = ({ args, timeout = -1 }) => {
  ffmpeg.setTimeout(timeout);
  ffmpeg.exec(...args);
  const ret = ffmpeg.ret;
  ffmpeg.reset();
  return ret;
};
const ffprobe = ({ args, timeout = -1 }) => {
  ffmpeg.setTimeout(timeout);
  ffmpeg.ffprobe(...args);
  const ret = ffmpeg.ret;
  ffmpeg.reset();
  return ret;
};
const writeFile = ({ path, data }) => { ffmpeg.FS.writeFile(path, data); return true; };
const readFile = ({ path, encoding }) => ffmpeg.FS.readFile(path, { encoding });
const deleteFile = ({ path }) => { ffmpeg.FS.unlink(path); return true; };
const rename = ({ oldPath, newPath }) => { ffmpeg.FS.rename(oldPath, newPath); return true; };
const createDir = ({ path }) => { ffmpeg.FS.mkdir(path); return true; };
const listDir = ({ path }) =>
  ffmpeg.FS.readdir(path).map((name) => ({
    name,
    isDir: ffmpeg.FS.isDir(ffmpeg.FS.stat(path + '/' + name).mode),
  }));
const deleteDir = ({ path }) => { ffmpeg.FS.rmdir(path); return true; };
const mount = ({ fsType, options, mountPoint }) => {
  const fs = ffmpeg.FS.filesystems[fsType];
  if (!fs) return false;
  ffmpeg.FS.mount(fs, options, mountPoint);
  return true;
};
const unmount = ({ mountPoint }) => { ffmpeg.FS.unmount(mountPoint); return true; };

const handlers = {
  LOAD: load, EXEC: exec, FFPROBE: ffprobe,
  WRITE_FILE: writeFile, READ_FILE: readFile, DELETE_FILE: deleteFile,
  RENAME: rename, CREATE_DIR: createDir, LIST_DIR: listDir,
  DELETE_DIR: deleteDir, MOUNT: mount, UNMOUNT: unmount,
};

self.onmessage = async ({ data: { id, type, data } }) => {
  const trans = [];
  let out;
  try {
    if (type !== M.LOAD && !ffmpeg) throw new Error('ffmpeg is not loaded, call \`await ffmpeg.load()\` first');
    const fn = handlers[type];
    if (!fn) throw new Error('unknown message type');
    out = await fn(data || {});
  } catch (e) {
    // Biblioteka rozpoznaje bledy po prefiksie "Error:" — String(Error) go daje.
    const text = e instanceof Error ? String(e) : 'Error: ' + String(e);
    self.postMessage({ id, type: M.ERROR, data: text });
    return;
  }
  if (out instanceof Uint8Array) trans.push(out.buffer);
  self.postMessage({ id, type, data: clone(out) }, trans);
};
`;
