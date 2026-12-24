/** Loading layout for Sync: the header, the recordings and the inspector (picture and waveform), in their final shape. */
export default function SyncSkeleton() {
  return (
    <div aria-hidden="true">
      <div className="page-header sync-strip">
        <span className="skeleton sk-head" />
      </div>
      <div className="sync-split">
        <div className="panel panel-body stack sync-pane">
          {[0, 1, 2, 3].map((i) => (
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
