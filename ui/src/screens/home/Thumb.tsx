import { useEffect, useState, type ReactNode } from "react";
import type { ProjectSummary } from "../../api/types";
import { thumbUrl } from "../../lib/projectFacts";
import { Icon } from "../../ui/Icon";

/** A project's picture on the Projects home; `children` go over it. */
export default function Thumb({ p, children }: { p: ProjectSummary; children?: ReactNode }) {
  const url = thumbUrl(p);
  const [broken, setBroken] = useState(false);
  // the picture can take a few seconds the first time: a soft shimmer until it arrives
  const [loaded, setLoaded] = useState<string | null>(null);
  useEffect(() => setBroken(false), [url]);
  const none = !url || broken;
  return (
    <span className={`ui-tile-picture${none ? " none" : loaded !== url ? " pic-loading" : ""}`}>
      {none ? <Icon name="film" size={20} /> : <img src={url} alt="" loading="lazy" decoding="async" onLoad={() => setLoaded(url)} onError={() => setBroken(true)} />}
      {children}
    </span>
  );
}
