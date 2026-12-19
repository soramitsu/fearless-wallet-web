/** Provisional network updates. Only the submission result establishes the outcome. */
export type SoraSubmissionProgress = 'queued' | 'broadcast' | 'inBlock' | 'retracted';

export function soraTransactionHash(value: unknown): string | undefined {
  return typeof value === 'string' && /^(?:0x)?[a-f\d]{64}$/i.test(value)
    ? value.replace(/^0x/i, '').toLowerCase()
    : undefined;
}

/** An explicit failed dispatch in a finalized block. The network may have charged a fee. */
export class SoraDispatchError extends Error {
  readonly transactionHash?: string;

  constructor(message: string, hash?: string) {
    super(message);
    this.name = 'SoraDispatchError';
    this.transactionHash = soraTransactionHash(hash);
  }
}

/** A send may have reached the chain even when its confirmation was lost. */
export class SoraSubmissionUnknownError extends Error {
  readonly outcome = 'unknown';
  readonly transactionHash?: string;

  constructor(transactionHash?: unknown) {
    super('SORA transaction confirmation is unavailable; check its status before retrying');
    this.name = 'SoraSubmissionUnknownError';
    this.transactionHash = soraTransactionHash(transactionHash);
  }
}

/** Keep uncertainty across messaging boundaries without exposing provider errors. */
export function soraSubmissionUnknownResponse(error: unknown) {
  if (!(error instanceof SoraSubmissionUnknownError)) return null;
  return {
    status: false as const,
    outcome: 'unknown' as const,
    ...(error.transactionHash ? { transactionHash: error.transactionHash } : {}),
    errors: [{ message: 'sora_broadcast_ambiguous' }],
  };
}
