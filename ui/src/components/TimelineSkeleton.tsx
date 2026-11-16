/** Loading layout for the Timeline: tile boxes, the transport bar and lane bars, in their final shape. */
export default function TimelineSkeleton() {
  return (
    <div className="tl-skeleton" aria-hidden="true">
      <div className="video-grid" style={{ ["--cols" as string]: 3, ["--rows" as string]: 1 }}>
        {[1, 3, 5].map((c) => (
          <span key={c} className="skeleton sk-tile" style={{ gridColumn: `${c} / span 2` }} />
        ))}
      </div>
      <span className="skeleton sk-transport" />
      <div className="stack">
        <span className="skeleton sk-master" />
        {[0, 1, 2].map((i) => (
          <span key={i} className="skeleton sk-lane" />
        ))}
      </div>
    </div>
  );
}
