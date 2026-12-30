const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

export type DocumentIdKind = "n" | "e" | "d";

/**
 * Compact document id: one type letter + 10 base36 characters (~52 bits).
 * One third the length of a UUID, so node/edge ids cost far fewer tokens in
 * Agent tool arguments, snapshots and history. Existing UUID ids stay valid.
 */
export function createDocumentId(kind: DocumentIdKind = "n"): string {
  const hex = crypto.randomUUID().replace(/-/g, "");
  // 13 hex digits = 52 bits, exact in IEEE-754 integer range.
  let value = parseInt(hex.slice(0, 13), 16);
  let suffix = "";
  for (let i = 0; i < 10; i++) {
    suffix = ALPHABET[value % 36] + suffix;
    value = Math.floor(value / 36);
  }
  return kind + suffix;
}
