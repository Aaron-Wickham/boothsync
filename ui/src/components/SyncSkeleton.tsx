/** Loading layout for Sync: the verdict, the big picture and the cameras, in their final shape. */
export default function SyncSkeleton() {
  return (
    <div aria-hidden="true">
      <div className="page-header sync-strip">
        <span className="skeleton sk-head" />
      </div>
      <div className="sync-split">
        <div className="panel panel-body sync-sk-stage">
          <span className="skeleton sk-pic" />
          <span className="skeleton sk-head" />
        </div>
        <div className="panel panel-body stack sync-pane">
          {[0, 1, 2].map((i) => (
            <span key={i} className="skeleton sk-block" />
          ))}
        </div>
      </div>
    </div>
  );
}
