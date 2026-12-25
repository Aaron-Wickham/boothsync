/** Loading layout for Import: the header, the music and three camera rows, in their final shape. */
export default function ImportSkeleton() {
  return (
    <div aria-hidden="true">
      <div className="page-header">
        <span className="skeleton sk-head" />
      </div>
      <div className="stack">
        <div className="panel master-line">
          <span className="skeleton master-pic" />
          <span className="skeleton sk-head" />
        </div>
        <div className="cam-grid">
          {[0, 1, 2].map((i) => (
            <div key={i} className="panel cam-card">
              <span className="skeleton cam-pic" />
              <div className="cam-main">
                <span className="skeleton sk-head" />
                <span className="skeleton sk-block" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
