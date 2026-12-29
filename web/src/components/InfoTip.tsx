import { useState } from "react";

// A small ⓘ next to an item with a note: hover (or tap) to read it.
export function InfoTip({ text }: { text: string | null | undefined }) {
  const [open, setOpen] = useState(false);
  if (!text?.trim()) return null;
  return (
    <span className={`info-tip${open ? " open" : ""}`} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        className="info-tip-btn"
        aria-label={`Note: ${text}`}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        i
      </button>
      <span className="info-tip-text" role="tooltip">
        {text}
      </span>
    </span>
  );
}
