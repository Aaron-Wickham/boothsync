import { useState } from "react";

/** The picture on a look's tile; an empty box when there is none to show. */
export function LookPicture({ src }: { src: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  return broken === src ? <span className="look-none">No picture</span> : <img src={src} alt="" decoding="async" onError={() => setBroken(src)} />;
}
