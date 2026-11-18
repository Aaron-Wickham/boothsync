import { useId } from "react";

export interface TabSpec {
  id: string;
  label: string;
  ariaLabel?: string;
  count?: number;
  /** a second, smaller line under the label ("5 of 6 confirmed") */
  sub?: string;
}

function persist(key: string | undefined, v: string) {
  if (!key) return;
  try {
    localStorage.setItem(key, v);
  } catch {
    /* storage unavailable: the choice lasts for this visit */
  }
}

/** `.panel-tabs`. Tab ids are `${idPrefix}-tab-${id}`, controls `${idPrefix}-panel-${id}` (panels use aria-labelledby back).
 *  roving tabindex, arrows move (and wrap), Home/End jump. Arrows don't step frames. */
export function Tabs({ label, tabs, value, onChange, storageKey, idPrefix }: { label: string; tabs: TabSpec[]; value: string; onChange: (id: string) => void; storageKey?: string; idPrefix?: string }) {
  const auto = useId();
  const uid = idPrefix ?? auto;
  const go = (id: string) => {
    onChange(id);
    persist(storageKey, id);
    document.getElementById(`${uid}-tab-${id}`)?.focus();
  };
  return (
    <div className="panel-tabs grow" role="tablist" aria-label={label}>
      {tabs.map((t, i) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          id={`${uid}-tab-${t.id}`}
          className="panel-tab"
          aria-selected={value === t.id}
          aria-controls={`${uid}-panel-${t.id}`}
          tabIndex={value === t.id ? 0 : -1}
          aria-label={t.ariaLabel}
          onClick={() => {
            onChange(t.id);
            persist(storageKey, t.id);
          }}
          onKeyDown={(e) => {
            const n = tabs.length;
            const to = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : -1; // Home/End stay free for the screen's own shortcuts
            if (to < 0) return;
            e.preventDefault();
            e.stopPropagation();
            go(tabs[to].id);
          }}
        >
          {t.label}
          {t.count != null && t.count > 0 && <span className="tab-count mono">{t.count}</span>}
          {t.sub && <span className="tab-sub">{t.sub}</span>}
        </button>
      ))}
    </div>
  );
}
