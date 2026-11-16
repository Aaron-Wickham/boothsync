/** Loading layout for Import: the master panel and two camera cards, in their final shape. */
export default function ImportSkeleton() {
  return (
    <div className="stack-lg" aria-hidden="true">
      <span className="skeleton sk-bar" />
      <div className="panel panel-body stack">
        <span className="skeleton sk-head" />
        <span className="skeleton sk-block" />
      </div>
      {[0, 1].map((i) => (
        <div key={i} className="panel panel-body stack">
          <span className="skeleton sk-head" />
          <span className="skeleton sk-block" />
          <span className="skeleton sk-block" />
        </div>
      ))}
    </div>
  );
}
