import { type Draft, toTag } from "./types";

// Parses a stored new-note draft. localStorage can hold anything (corrupt
// JSON, older formats, hand-edited values), so fall back to safe defaults.
export function parseDraft(raw: string | null): Draft | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Partial<Draft>;
    if (typeof d.title !== "string" || typeof d.body !== "string") return null;
    return {
      title:  d.title,
      body:   d.body,
      tag:    toTag(d.tag),
      pinned: d.pinned === true,
    };
  } catch { return null; }
}

// Parses the stored list of rejected saves, skipping unusable entries.
export function parseDrafts(raw: string | null): Draft[] {
  if (!raw) return [];
  try {
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list)
      ? list.map((d) => parseDraft(JSON.stringify(d))).filter((d) => d !== null)
      : [];
  } catch { return []; }
}

// The fields of `now` that differ from `before`.
export function changedFields(before: Draft, now: Draft): (keyof Draft)[] {
  return (["title", "body", "tag", "pinned"] as const).filter((k) => before[k] !== now[k]);
}

// True when the edit dialog's fields differ from the note as it was opened.
export function isDraftChanged(before: Draft, now: Draft): boolean {
  return changedFields(before, now).length > 0;
}
