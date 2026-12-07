import { useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "./Icons";

export type PaletteItem = {
  id: string;
  label: string;
  hint?: string;
  group: string;
  icon: IconName;
  run: () => void;
};

export function CommandPalette({
  open,
  items,
  onClose
}: {
  open: boolean;
  items: PaletteItem[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIndex(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  if (!open) return null;

  const normalized = query.trim().toLowerCase();
  const filtered = items.filter((item) =>
    !normalized ||
    item.label.toLowerCase().includes(normalized) ||
    item.group.toLowerCase().includes(normalized) ||
    (item.hint?.toLowerCase().includes(normalized) ?? false)
  );

  const clampedIndex = Math.min(selectedIndex, Math.max(0, filtered.length - 1));

  const execute = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  return (
    <div className="palette-backdrop" role="presentation" onClick={onClose}>
      <section
        className="palette-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Paleta de comandos"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setSelectedIndex((prev) => Math.min(filtered.length - 1, prev + 1));
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setSelectedIndex((prev) => Math.max(0, prev - 1));
          }
          if (event.key === "Enter") {
            event.preventDefault();
            execute(filtered[clampedIndex]);
          }
        }}
      >
        <div className="palette-search">
          <Icon name="search" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedIndex(0);
            }}
            placeholder="Buscar comando, tienda o plantilla…"
            aria-label="Buscar comando"
          />
          <kbd>ESC</kbd>
        </div>

        <ul className="palette-list">
          {filtered.length ? (
            filtered.map((item, index) => (
              <li key={item.id}>
                <button
                  className={index === clampedIndex ? "is-highlighted" : ""}
                  onMouseEnter={() => setSelectedIndex(index)}
                  onClick={() => execute(item)}
                >
                  <Icon name={item.icon} />
                  <span className="palette-item__label">
                    <strong>{item.label}</strong>
                    {item.hint && <small>{item.hint}</small>}
                  </span>
                  <span className="palette-item__group">{item.group}</span>
                </button>
              </li>
            ))
          ) : (
            <li className="palette-empty">Sin comandos coincidentes.</li>
          )}
        </ul>
      </section>
    </div>
  );
}
