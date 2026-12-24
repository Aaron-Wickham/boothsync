import { useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon";
import { Popover } from "./Popover";

export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={ref} type="button" className="info-tip" aria-label={`About ${label}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="info" />
      </button>
      <Popover anchorRef={ref} open={open} onClose={() => setOpen(false)} label={label}>
        <div className="info-tip-body">{children}</div>
      </Popover>
    </>
  );
}
