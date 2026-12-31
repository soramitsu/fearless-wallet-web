/**
 * The text comment of a TON payment. Exchanges credit a deposit by it, so it is sent exactly as reviewed. One cell holds
 * 123 bytes after the comment's opcode, which every wallet and exchange reads whole.
 */
export const TON_MEMO_MAX_BYTES = 123;

/** What the user typed or pasted, without the spaces and line breaks a copy picks up at either end. */
export const tonMemoText = (value: string): string => value.trim();

export function isTonMemo(value: unknown): value is string {
  return typeof value === 'string' && tonMemoText(value) === value && new TextEncoder().encode(value).length <= TON_MEMO_MAX_BYTES;
}
