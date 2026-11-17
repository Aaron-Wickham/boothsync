export function Skeleton({ width, height }: { width?: number | string; height?: number | string }) {
  return <span className="skeleton" aria-hidden="true" style={{ width, height: height ?? "1em" }} />;
}
