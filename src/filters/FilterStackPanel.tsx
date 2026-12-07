import React from 'react';
import { Plus, X, ArrowUp, ArrowDown, Trash2, Layers, Eye } from 'lucide-react';
import {
  FILTER_CATALOG,
  FILTER_BY_ID,
  stackFilters,
  singleFilterCss,
  catalogPreview,
  type FilterLayer,
  type FilterPreview,
} from '../filters/filterCatalog';

interface FilterStackPanelProps {
  layers: FilterLayer[];
  setLayers: (layers: FilterLayer[]) => void;
  disabled?: boolean;
  /**
   * Podglad efektu "na zywo" — wywolywany przy najechaniu (hover) i przy
   * focusie klawiatury na filtr w katalogu; `null` gdy kursor opuszcza filtr.
   * Dzieki temu obraz w odtwarzaczu pokazuje efekt ZANIM go dodasz.
   */
  onPreviewEffect?: (preview: FilterPreview | null) => void;
}

/**
 * Panel "Filtry (nakladane)": lista 60 filtrow + stos nakladanych warstw.
 * Kazda warstwa ma intensywnosc 0..100, kolejnosc (gora/dol) i usun.
 * Wynikowy CSS filter jest liczony przez stackFilters() i pokazany na zywo.
 *
 * Najechanie na filtr w katalogu wywoluje onPreviewEffect(preview) i pokazuje,
 * jak bedzie wygladal obraz z tym efektem; klik dodaje filtr do stosu.
 */
export default function FilterStackPanel({
  layers,
  setLayers,
  disabled,
  onPreviewEffect,
}: FilterStackPanelProps) {
  const addFilter = (id: string) => {
    if (disabled) return;
    onPreviewEffect?.(null);
    setLayers([...layers, { id, intensity: 100 }]);
  };

  const removeLayer = (index: number) => {
    setLayers(layers.filter((_, i) => i !== index));
  };

  const setIntensity = (index: number, intensity: number) => {
    setLayers(layers.map((l, i) => (i === index ? { ...l, intensity } : l)));
  };

  const move = (index: number, dir: -1 | 1) => {
    const next = index + dir;
    if (next < 0 || next >= layers.length) return;
    const copy = [...layers];
    const [item] = copy.splice(index, 1);
    copy.splice(next, 0, item);
    setLayers(copy);
  };

  const clearAll = () => setLayers([]);

  // Grupowanie katalogu po group.
  const groups = Array.from(new Set(FILTER_CATALOG.map((f) => f.group)));

  return (
    <div className="space-y-5">
      {/* Stos (nakladane filtry) */}
      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            <Layers className="h-3.5 w-3.5" /> Stos ({layers.length})
          </h3>
          {layers.length > 0 && (
            <button
              type="button"
              onClick={clearAll}
              className="flex items-center gap-1 text-[10px] text-slate-400 hover:text-red-300"
            >
              <Trash2 className="h-3 w-3" /> Wyczysc
            </button>
          )}
        </div>

        {layers.length === 0 ? (
          <p className="rounded-lg border border-dashed border-white/10 px-3 py-4 text-center text-[11px] text-slate-500">
            Stos jest pusty. Dodaj filtry z listy nizej — nalozysz ich wiele naraz.
          </p>
        ) : (
          <div className="space-y-1.5">
            {layers.map((layer, i) => {
              const def = FILTER_BY_ID[layer.id];
              if (!def) return null;
              return (
                <div key={`${layer.id}-${i}`} className="rounded-lg border border-white/10 bg-black/25 p-2">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-[11px] font-medium text-slate-200">
                      <span className="flex h-4 w-4 items-center justify-center rounded bg-sky-500/20 font-mono text-[9px] text-sky-300">
                        {i + 1}
                      </span>
                      {def.label}
                    </span>
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => move(i, -1)}
                        disabled={i === 0}
                        className="rounded p-0.5 text-slate-400 hover:bg-white/10 disabled:opacity-30"
                        title="W gore"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => move(i, 1)}
                        disabled={i === layers.length - 1}
                        className="rounded p-0.5 text-slate-400 hover:bg-white/10 disabled:opacity-30"
                        title="W dol"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeLayer(i)}
                        className="rounded p-0.5 text-slate-400 hover:bg-red-500/20 hover:text-red-300"
                        title="Usun"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={layer.intensity}
                    onChange={(e) => setIntensity(i, Number(e.target.value))}
                    className="w-full accent-sky-400"
                  />
                  <div className="text-right font-mono text-[9px] text-slate-500">{layer.intensity}%</div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Katalog filtrow */}
      <CatalogList onAdd={addFilter} disabled={disabled} groups={groups} onPreviewEffect={onPreviewEffect} />
    </div>
  );
}

/** Lista filtrow z katalogu (pogrupowana), klik dodaje do stosu, hover = podglad. */
function CatalogList({
  onAdd,
  disabled,
  groups,
  onPreviewEffect,
}: {
  onAdd: (id: string) => void;
  disabled?: boolean;
  groups: string[];
  onPreviewEffect?: (preview: FilterPreview | null) => void;
}) {
  const [openGroup, setOpenGroup] = React.useState<string | null>(groups[0] ?? null);

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
          Katalog ({FILTER_CATALOG.length} filtrow)
        </h3>
        <span className="flex items-center gap-1 text-[9px] text-slate-500">
          <Eye className="h-2.5 w-2.5" /> najedz = podglad
        </span>
      </div>
      {groups.map((g) => {
        const items = FILTER_CATALOG.filter((f) => f.group === g);
        const open = openGroup === g;
        return (
          <div key={g} className="overflow-hidden rounded-lg border border-white/10">
            <button
              type="button"
              onClick={() => setOpenGroup(open ? null : g)}
              className="flex w-full items-center justify-between bg-white/5 px-3 py-1.5 text-[11px] font-semibold text-slate-300 hover:bg-white/10"
            >
              <span>{g}</span>
              <span className="text-[10px] text-slate-500">{items.length}</span>
            </button>
            {open && (
              <div className="grid grid-cols-3 gap-1 p-1.5">
                {items.map((f) => (
                  <FilterTile
                    key={f.id}
                    id={f.id}
                    label={f.label}
                    disabled={disabled}
                    onAdd={onAdd}
                    onPreviewEffect={onPreviewEffect}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

/**
 * Kafelek jednego filtra. Najechanie/fokus natychmiast pokazuje efekt na
 * odtwarzaczu (onPreview), a jego wlasna miniatura tez jest przyciemniana
 * tym samym CSS-em, wiec widac roznice jeszcze w katalogu.
 */
function FilterTile({
  id,
  label,
  disabled,
  onAdd,
  onPreviewEffect,
}: {
  id: string;
  label: string;
  disabled?: boolean;
  onAdd: (id: string) => void;
  onPreviewEffect?: (preview: FilterPreview | null) => void;
}) {
  const [hover, setHover] = React.useState(false);
  const previewCss = singleFilterCss(id);
  const hasEffect = previewCss !== 'none';
  const start = () => {
    setHover(true);
    onPreviewEffect?.(catalogPreview(id));
  };
  const clear = () => {
    setHover(false);
    onPreviewEffect?.(null);
  };

  return (
    <button
      type="button"
      onClick={() => onAdd(id)}
      disabled={disabled}
      onMouseEnter={start}
      onMouseLeave={clear}
      onFocus={start}
      onBlur={clear}
      title={hasEffect ? `Podglad: ${label}` : label}
      className={`group flex flex-col items-stretch overflow-hidden rounded border text-[10px] transition-colors disabled:opacity-40 ${
        hover
          ? 'border-sky-400 bg-sky-500/10 text-sky-200'
          : 'border-white/10 text-slate-300 hover:border-sky-400 hover:bg-sky-500/10 hover:text-sky-200'
      }`}
    >
      {/* Miniatura: gradient referencyjny pokryty CSS-em tego filtra. */}
      <span className="relative block h-7 w-full overflow-hidden">
        <span
          className="absolute inset-0 block"
          style={{
            background:
              'linear-gradient(135deg,#38bdf8 0%,#f59e0b 38%,#f472b6 62%,#1e293b 100%)',
            filter: previewCss,
          }}
        />
        {hover && (
          <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-[9px] font-semibold text-sky-100">
            <Eye className="mr-0.5 h-2.5 w-2.5" /> podglad
          </span>
        )}
      </span>
      <span className="flex items-center justify-center gap-1 px-1 py-1">
        <Plus className="h-2.5 w-2.5" />
        <span className="truncate">{label}</span>
      </span>
    </button>
  );
}

export { stackFilters };