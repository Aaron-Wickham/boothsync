/** The folder (or ordinal) that tells a repeated file name apart; read as "from Card A". */
export default function RecSuffix({ suffix }: { suffix: string | null }) {
  if (!suffix) return null;
  return (
    <span className="muted rec-suffix">
      <span aria-hidden="true">· </span>
      <span className="sr-only">from </span>
      {suffix}
    </span>
  );
}
