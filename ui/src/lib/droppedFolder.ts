/**
 * A drop where one folder is wanted: that folder, or what to say instead. Null for a drop of nothing (text, a link).
 * What each thing is comes from the drop itself; without that (an odd source) one alone is taken as the folder.
 */
export function droppedFolder(dt: DataTransfer): { file: File } | { error: string } | null {
  const files = [...dt.files];
  if (!files.length) return null;
  const entries = [...(dt.items ?? [])].filter((i) => i.kind === "file").map((i) => i.webkitGetAsEntry?.() ?? null);
  if (entries.some((x) => x && !x.isDirectory)) return { error: files.length === 1 ? "That's a file. Drop the folder it's in." : "Those are files. Drop the folder they're in." };
  if (files.length > 1) return { error: "Drop one folder at a time." };
  return { file: files[0] };
}
