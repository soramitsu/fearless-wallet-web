/** The JSON-RPC error object ethers keeps on the error it raises for a node's answer. A request without an answer has none. */
export function carriedNodeError(error: unknown): { code?: unknown; message: string; data?: unknown } | undefined {
  if (!error || typeof error !== 'object') return;

  const { error: answer, info } = error as { error?: unknown; info?: { error?: unknown; info?: { error?: unknown } } };

  return [answer, info?.error, info?.info?.error].find(
    (value): value is { code?: unknown; message: string } =>
      !!value && typeof value === 'object' && typeof (value as { message?: unknown }).message === 'string'
  );
}
