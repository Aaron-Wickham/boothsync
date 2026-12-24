/** Loading layout for Import: the header, the music and two camera rows, in their final shape. */
export default function ImportSkeleton() {
  return (
    <div aria-hidden="true">
      <div className="page-header">
        <span className="skeleton sk-head" />
      </div>
      <div className="stack">
        <div className="panel panel-body">
          <span className="skeleton sk-block" />
        </div>
        {[0, 1].map((i) => (
          <div key={i} className="panel cam-card">
            <span className="skeleton sk-tile" />
            <span className="skeleton sk-head" />
          </div>
        ))}
      </div>
    </div>
  );
}
