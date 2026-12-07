import React from 'react';
import { Scissors, Sparkles, Settings, Lock, Unlock, RotateCcw, Loader2, Download } from 'lucide-react';
import {
  ASPECT_PRESETS, QUALITY_PRESETS, RESOLUTION_PRESETS, FILTER_PRESETS,
  DEFAULT_FILTERS,
  type CropRect, type FilterValues, type ExportSettings,
  type AspectPresetId, type QualityId, type ResolutionId, type FitMode,
  type SourceInfo, type ImageSourceInfo,
} from '../video/types';
import { FILTER_SLIDERS } from '../video/effects';
import FilterStackPanel from '../filters/FilterStackPanel';
import type { FilterLayer } from '../filters/filterCatalog';
import type { FilterPreview } from '../filters/filterCatalog';
import { buildFilterCss } from '../video/effects';
import { formatBytes, formatBitrate, computeOutputBitrate } from '../video/estimation';
import type { ExportProgress } from '../video/recorder';

type Tab = 'crop' | 'effects' | 'export';
type Mode = 'idle' | 'video' | 'image';

export interface SidebarProps {
  activeTab: Tab;
  setActiveTab: (t: Tab) => void;
  aspectId: AspectPresetId;
  onAspect: (id: AspectPresetId) => void;
  crop: CropRect;
  setCrop: (c: CropRect) => void;
  filters: FilterValues;
  setFilters: (f: FilterValues) => void;
  filterPreset: string;
  onFilterPreset: (id: string) => void;
  onResetFilters: () => void;
  filterLayers: FilterLayer[];
  setFilterLayers: (layers: FilterLayer[]) => void;
  /** Podglad efektu przy hoverze (null = zjazd kursora / podglad zakonczony). */
  onPreview?: (preview: FilterPreview | null) => void;
  settings: ExportSettings;
  setSettings: (s: ExportSettings) => void;
  source: SourceInfo | null;
  imgSource: ImageSourceInfo | null;
  mode: Mode;
  outSize: { width: number; height: number };
  estBytes: number;
  exporting: boolean;
  exportProgress: ExportProgress | null;
  exportUrl: string | null;
  onExport: () => void;
  onCancelExport: () => void;
  onDownloadAgain: () => void;
}

const TABS: Array<{ id: Tab; label: string; icon: React.ReactNode }> = [
  { id: 'crop', label: 'Kadrowanie', icon: <Scissors className="h-4 w-4" /> },
  { id: 'effects', label: 'Efekty', icon: <Sparkles className="h-4 w-4" /> },
  { id: 'export', label: 'Jakość i Eksport', icon: <Settings className="h-4 w-4" /> },
];

export default function Sidebar(props: SidebarProps) {
  const {
    activeTab, setActiveTab, aspectId, onAspect, crop, setCrop, filters, setFilters,
    filterPreset, onFilterPreset, onResetFilters, settings, setSettings, source, imgSource,
    mode, outSize, estBytes, exporting, exportProgress, exportUrl, onExport, onCancelExport,
    onDownloadAgain,
  } = props;

  return (
    <aside className="flex w-[300px] shrink-0 flex-col border-l border-white/[0.06] bg-[#12161F]">
      <nav className="flex border-b border-white/[0.06]">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`flex flex-1 flex-col items-center gap-1 px-2 py-2.5 text-[10px] font-medium transition-colors ${
              activeTab === t.id
                ? 'border-b-2 border-sky-400 text-sky-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
      </nav>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {activeTab === 'crop' && <CropPanel {...props} />}
        {activeTab === 'effects' && <EffectsPanel {...props} />}
        {activeTab === 'export' && <ExportPanel {...props} />}
      </div>
    </aside>
  );
}

/** Panel: Kadrowanie. */
function CropPanel(props: SidebarProps) {
  const { aspectId, onAspect, crop, setCrop, settings, setSettings, mode } = props;
  return (
    <div className="space-y-5">
      <Section title="Proporcje">
        <div className="grid grid-cols-3 gap-1.5">
          {ASPECT_PRESETS.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => onAspect(a.id)}
              className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                aspectId === a.id
                  ? 'border-sky-400 bg-sky-500/15 text-sky-200'
                  : 'border-white/10 text-slate-300 hover:bg-white/5'
              }`}
            >
              {a.label}
              <span className="block text-[9px] text-slate-500">{a.hint}</span>
            </button>
          ))}
        </div>
        {mode === 'video' && (
          <p className="text-[10px] text-slate-500">
            Wybierz np. 9:16, aby przygotowac wideo pod TikTok / Reels / Shorts.
          </p>
        )}
      </Section>

      {mode === 'video' && (
        <Section title="Kadr (% przestrzeni obrazu)">
          <NumberField label="X" value={Math.round(crop.x * 1000) / 10} onChange={(v) => setCrop(clampRectC({ ...crop, x: v / 100 }))} suffix="%" />
          <NumberField label="Y" value={Math.round(crop.y * 1000) / 10} onChange={(v) => setCrop(clampRectC({ ...crop, y: v / 100 }))} suffix="%" />
          <NumberField label="Szerokosc" value={Math.round(crop.width * 1000) / 10} onChange={(v) => setCrop(clampRectC({ ...crop, width: v / 100 }))} suffix="%" />
          <NumberField label="Wysokosc" value={Math.round(crop.height * 1000) / 10} onChange={(v) => setCrop(clampRectC({ ...crop, height: v / 100 }))} suffix="%" />
        </Section>
      )}

      <Section title="Rozmiar wyjsciowy">
        <NumberField label="Szerokosc" value={Math.round(outSizeOf(props).width)} onChange={(v) => setSettings({ ...settings, customWidth: v })} />
        <NumberField label="Wysokosc" value={Math.round(outSizeOf(props).height)} onChange={(v) => setSettings({ ...settings, customHeight: v })} />
        <button
          type="button"
          onClick={() => setSettings({ ...settings, keepAspect: !settings.keepAspect })}
          className="mt-1 flex w-full items-center justify-between rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-300 hover:bg-white/5"
        >
          <span>Zachowaj proporcje</span>
          {settings.keepAspect ? (
            <Lock className="h-3.5 w-3.5 text-sky-400" />
          ) : (
            <Unlock className="h-3.5 w-3.5 text-slate-500" />
          )}
        </button>
      </Section>

      <Section title="Dopasowanie">
        <div className="grid grid-cols-2 gap-1.5">
          <FitButton active={settings.fitMode === 'crop'} onClick={() => setSettings({ ...settings, fitMode: 'crop' })} label="Przytnij (Crop)" />
          <FitButton active={settings.fitMode === 'fit'} onClick={() => setSettings({ ...settings, fitMode: 'fit' })} label="Dopasuj (Fit)" />
        </div>
        {settings.fitMode === 'fit' && (
          <input
            type="color"
            value={settings.bgColor}
            onChange={(e) => setSettings({ ...settings, bgColor: e.target.value })}
            className="mt-2 h-8 w-full cursor-pointer rounded border border-white/10 bg-black/30"
            aria-label="Kolor tla"
          />
        )}
      </Section>
    </div>
  );
}

function outSizeOf(props: SidebarProps): { width: number; height: number } {
  return props.outSize;
}

function clampRectC(r: CropRect): CropRect {
  const w = Math.min(1, Math.max(0.05, r.width));
  const h = Math.min(1, Math.max(0.05, r.height));
  return {
    x: Math.min(1 - w, Math.max(0, r.x)),
    y: Math.min(1 - h, Math.max(0, r.y)),
    width: w,
    height: h,
  };
}

/** Panel: Efekty. */
function EffectsPanel(props: SidebarProps) {
  const { filters, setFilters, filterPreset, onFilterPreset, onResetFilters, onPreview } = props;

  /**
   * Podglad presetu przy hoverze: liczymy finalny CSS presetu (suwaki ustawiane
   * presetem) i pokazujemy go na odtwarzaczu, zanim preset zostanie zastosowany.
   */
  const previewPreset = (key: keyof typeof FILTER_PRESETS | null) => {
    if (!onPreview) return;
    if (!key) {
      onPreview(null);
      return;
    }
    const p = FILTER_PRESETS[key];
    const css = buildFilterCss({ ...DEFAULT_FILTERS, ...(p?.value ?? {}) });
    onPreview({ label: p?.label ?? key, css });
  };

  return (
    <div className="space-y-5">
      <Section title="Presety">
        <div className="grid grid-cols-2 gap-1.5">
          {(Object.keys(FILTER_PRESETS) as Array<keyof typeof FILTER_PRESETS>).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => onFilterPreset(k)}
              onMouseEnter={() => previewPreset(k)}
              onMouseLeave={() => previewPreset(null)}
              onFocus={() => previewPreset(k)}
              onBlur={() => previewPreset(null)}
              className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                filterPreset === k
                  ? 'border-violet-400 bg-violet-500/15 text-violet-200'
                  : 'border-white/10 text-slate-300 hover:bg-white/5'
              }`}
            >
              {FILTER_PRESETS[k].label}
            </button>
          ))}
        </div>
        <p className="text-[10px] text-slate-500">
          Najedz na preset, aby zobaczyc efekt na wideo. Klik = zastosuj.
        </p>
      </Section>

      <Section title="Regulacja">
        {FILTER_SLIDERS.map((s) => (
          <label key={s.key} className="block">
            <div className="mb-0.5 flex items-center justify-between text-xs">
              <span className="text-slate-400">{s.label}</span>
              <span className="font-mono text-violet-300 tabular-nums">
                {filters[s.key]}
                {s.unit}
              </span>
            </div>
            <input
              type="range"
              min={s.min}
              max={s.max}
              step={s.step}
              value={filters[s.key]}
              onChange={(e) => setFilters({ ...filters, [s.key]: Number(e.target.value) })}
              className="w-full accent-violet-400"
            />
          </label>
        ))}
      </Section>

      <FilterStackPanel
        layers={props.filterLayers}
        setLayers={props.setFilterLayers}
        onPreviewEffect={props.onPreview}
      />

      {/* Eksport z efektami — dostepny od razu tam, gdzie dodaje sie efekty. */}
      <Section title="Pobierz z efektami">
        {props.exporting ? (
          <div className="space-y-1.5">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-violet-400 transition-all"
                style={{ width: `${props.exportProgress?.percent ?? 0}%` }}
              />
            </div>
            <p className="text-center text-[10px] text-slate-400">
              {props.exportProgress?.message ?? 'Eksport...'} {props.exportProgress?.percent ?? 0}%
            </p>
            <button
              type="button"
              onClick={props.onCancelExport}
              className="w-full rounded-lg border border-white/10 px-3 py-2 text-xs text-slate-300 hover:bg-white/5"
            >
              Anuluj
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={props.onExport}
            disabled={props.mode === 'idle'}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-violet-500 px-3 py-2.5 text-sm font-semibold text-slate-950 hover:bg-violet-400 disabled:opacity-40"
          >
            <Download className="h-4 w-4" />
            Pobierz MP4 z efektami ({props.filterLayers.length} w stosie)
          </button>
        )}
        {!props.exporting && props.exportProgress?.phase === 'error' && (
          <p className="text-[10px] leading-snug text-red-300">
            {props.exportProgress.message}
          </p>
        )}
        {!props.exporting && props.exportUrl && (
          <button
            type="button"
            onClick={props.onDownloadAgain}
            className="w-full rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/20"
          >
            ✓ {props.exportProgress?.message ?? 'MP4 gotowe'} — zapisz ponownie
          </button>
        )}
      </Section>

      <button
        type="button"
        onClick={onResetFilters}
        className="flex w-full items-center justify-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-white/5"
      >
        <RotateCcw className="h-3.5 w-3.5" /> Resetuj suwaki efektow
      </button>
    </div>
  );
}

/** Panel: Jakosc i Eksport. */
function ExportPanel(props: SidebarProps) {
  const {
    settings, setSettings, source, mode, outSize, estBytes,
    exporting, exportProgress, exportUrl, onExport, onCancelExport, onDownloadAgain,
  } = props;
  const up = settings.upscale;

  return (
    <div className="space-y-5">
      <Section title="Format wyjsciowy">
        <div className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2">
          <span className="text-xs font-semibold text-sky-200">MP4 (H.264 + AAC)</span>
          <p className="mt-0.5 text-[10px] leading-snug text-slate-400">
            Jedyny format zapisu — pliki <code className="font-mono text-sky-300">.mp4</code> dzialaja
            w TikTok, Reels, Shorts, na Windows i telefonach. Konwersja odbywa sie lokalnie
            (ffmpeg.wasm), plik nie opuszcza przegladarki.
          </p>
        </div>
      </Section>

      <Section title="Jakosc">
        {QUALITY_PRESETS.map((q) => (
          <label
            key={q.id}
            className={`flex cursor-pointer items-center justify-between rounded-lg border px-3 py-2 text-xs ${
              settings.quality === q.id
                ? 'border-sky-400 bg-sky-500/15 text-sky-200'
                : 'border-white/10 text-slate-300 hover:bg-white/5'
            }`}
          >
            <div>
              <span className="font-medium">{q.label}</span>
              <span className="block text-[10px] text-slate-500">{q.hint}</span>
            </div>
            <input
              type="radio"
              name="quality"
              checked={settings.quality === q.id}
              onChange={() => setSettings({ ...settings, quality: q.id })}
              className="accent-sky-400"
            />
          </label>
        ))}
      </Section>

      <Section title="Rozdzielczosc">
        <div className="grid grid-cols-2 gap-1.5">
          {RESOLUTION_PRESETS.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setSettings({ ...settings, resolution: r.id })}
              className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                settings.resolution === r.id
                  ? 'border-sky-400 bg-sky-500/15 text-sky-200'
                  : 'border-white/10 text-slate-300 hover:bg-white/5'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
        <p className="text-[10px] text-slate-500">
          Docelowo: {outSize.width}×{outSize.height}
        </p>
      </Section>

      <Section title="Upscale AI">
        <label className="flex items-center justify-between rounded-lg border border-white/10 px-3 py-2">
          <span className="text-xs font-medium text-slate-200">Wlacz upscale</span>
          <input
            type="checkbox"
            checked={up.enabled}
            onChange={(e) => setSettings({ ...settings, upscale: { ...up, enabled: e.target.checked } })}
            className="h-4 w-4 accent-sky-400"
          />
        </label>
        <div className={`grid grid-cols-3 gap-1.5 ${up.enabled ? '' : 'pointer-events-none opacity-40'}`}>
          {([1, 2, 4] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSettings({ ...settings, upscale: { ...up, scale: s } })}
              className={`rounded-md border px-2 py-1.5 text-[11px] font-medium ${
                up.scale === s ? 'border-sky-400 bg-sky-500/15 text-sky-200' : 'border-white/10 text-slate-300'
              }`}
            >
              {s}x
            </button>
          ))}
        </div>
        <label className="block">
          <div className="mb-0.5 flex justify-between text-xs">
            <span className="text-slate-400">Wyostrzanie</span>
            <span className="font-mono text-sky-300">{up.sharpen}</span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={up.sharpen}
            onChange={(e) => setSettings({ ...settings, upscale: { ...up, sharpen: Number(e.target.value) } })}
            className="w-full accent-sky-400"
          />
        </label>
        <p className="text-[10px] text-slate-500">
          Wbudowany silnik: Lanczos3 + wyostrzanie. Mozna podpiac model AI (Real-ESRGAN) — zob. src/video/upscale.ts.
        </p>
      </Section>

      <Section title="Estymacja">
        <div className="rounded-lg bg-black/25 p-3 text-[11px] text-slate-400">
          <div className="flex justify-between">
            <span>Bitrate wideo</span>
            <span className="font-mono text-sky-300">{formatBitrate(computeBitrateFor(settings, source))}</span>
          </div>
          <div className="mt-1 flex justify-between">
            <span>Szac. rozmiar</span>
            <span className="font-mono text-sky-300">{formatBytes(estBytes)}</span>
          </div>
          <div className="mt-1 flex justify-between">
            <span>Czas trwania</span>
            <span className="font-mono text-slate-300">
              {mode === 'video' ? `${source?.durationSec ?? 0} s` : '5 s'}
            </span>
          </div>
        </div>
      </Section>

      <Section title="Eksport">
        {exportProgress?.phase === 'error' && !exporting && (
          <div className="space-y-1 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2">
            <p className="text-xs font-semibold text-red-200">Eksport nie powiodl sie</p>
            <p className="text-[10px] leading-snug text-red-200/80">{exportProgress.message}</p>
            {exportProgress.notice && (
              <p className="text-[10px] leading-snug text-red-200/60">{exportProgress.notice}</p>
            )}
          </div>
        )}
        {exporting ? (
          <div className="space-y-2">
            <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-sky-400 transition-all"
                style={{ width: `${exportProgress?.percent ?? 0}%` }}
              />
            </div>
            <p className="text-center text-[11px] text-slate-400">
              {exportProgress?.message ?? 'Praca...'} {exportProgress?.percent ?? 0}%
            </p>
            {exportProgress?.notice && (
              <p className="text-center text-[10px] leading-snug text-amber-300/90">
                {exportProgress.notice}
              </p>
            )}
            <button
              type="button"
              onClick={onCancelExport}
              className="w-full rounded-lg border border-white/10 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-white/5"
            >
              Anuluj
            </button>
          </div>
        ) : exportUrl ? (
          <div className="space-y-2">
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
              Gotowe! Pobieranie...
            </div>
            <button
              type="button"
              onClick={onDownloadAgain}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
            >
              <Download className="h-3.5 w-3.5" /> Pobierz ponownie
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onExport}
            disabled={mode === 'idle'}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-500 px-3 py-2.5 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
          >
            {exporting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            Eksportuj wideo
          </button>
        )}
      </Section>
    </div>
  );
}

function computeBitrateFor(settings: ExportSettings, source: SourceInfo | null): number {
  const s = source ? { sizeBytes: source.sizeBytes, durationSec: source.durationSec } : null;
  return computeOutputBitrate(settings, s);
}

/** Naglowek sekcji panelu. */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{title}</h3>
      {children}
    </section>
  );
}

function FormatButton({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
        active ? 'border-sky-400 bg-sky-500/15 text-sky-200' : 'border-white/10 text-slate-300 hover:bg-white/5'
      }`}
    >
      {label}
    </button>
  );
}

function FitButton({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
        active ? 'border-sky-400 bg-sky-500/15 text-sky-200' : 'border-white/10 text-slate-300 hover:bg-white/5'
      }`}
    >
      {label}
    </button>
  );
}

function NumberField({
  label,
  value,
  onChange,
  suffix,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  suffix?: string;
}) {
  return (
    <label className="flex items-center justify-between gap-2 text-xs text-slate-400">
      <span className="w-24 shrink-0">{label}</span>
      <div className="flex flex-1 items-center gap-1">
        <input
          type="number"
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="w-full rounded-md border border-white/10 bg-black/30 px-2 py-1 text-right font-mono text-slate-100"
        />
        {suffix && <span className="text-[10px]">{suffix}</span>}
      </div>
    </label>
  );
}