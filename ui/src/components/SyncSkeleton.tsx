/** Loading layout for Sync review: the bar, five table rows and the inspector (frame and waveform boxes), in their final shape. */
export default function SyncSkeleton() {
  return (
    <div aria-hidden="true">
      <span className="skeleton sk-bar" />
      <div className="sync-split sk-split">
        <div className="panel panel-body stack">
          {[0, 1, 2, 3, 4].map((i) => (
            <span key={i} className="skeleton sk-block" />
          ))}
        </div>
        <span />
        <div className="panel panel-body stack">
          <span className="skeleton sk-head" />
          <span className="skeleton sk-frame" />
          <span className="skeleton sk-wave" />
        </div>
      </div>
    </div>
  );
}
