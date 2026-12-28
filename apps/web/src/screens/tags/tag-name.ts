// Advisory client mirror of the server's tag-name normalization: trimmed, NFC-normalized.
// The server still normalizes and validates authoritatively.
export function normalizeTagName(raw: string): string {
  return raw.normalize('NFC').trim();
}
