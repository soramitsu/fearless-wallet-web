import { BitcoinEsploraClient } from '@extension-base/services/bitcoin-indexer-service';
import { SolanaRpcClient } from '@extension-base/services/solana-rpc-service';

const endpoints = ['https://first.example', 'https://second.example'];
const requestTimeoutMs = 100;

// Headers and a partial body arrive, then the server stops writing. Ignore
// cancellation in the mock to exercise the deadline even for a stuck reader.
function stalledResponse() {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{'));
    },
  }));
}

describe.each(['Bitcoin', 'Solana'] as const)('%s response deadline', chain => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('abandons a stalled response body and reads from the next endpoint', async () => {
    const fetchFn = vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (String(url).startsWith(endpoints[0])) return stalledResponse();
      return Response.json(chain === 'Bitcoin' ? { 2: 3 } : {
        id: JSON.parse(String(init?.body)).id, jsonrpc: '2.0', result: 3,
      });
    });
    const result = chain === 'Bitcoin'
      ? new BitcoinEsploraClient({ baseUrls: endpoints, fetchFn, requestTimeoutMs }).getFeeEstimates()
      : new SolanaRpcClient({ rpcUrls: endpoints, fetchFn, requestTimeoutMs }).getMinimumBalanceForRentExemption(165);

    await vi.advanceTimersByTimeAsync(requestTimeoutMs);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await expect(result).resolves.toEqual(chain === 'Bitcoin' ? { 2: 3 } : 3);
  });

  it('keeps a broadcast with a stalled reply ambiguous after a later refusal', async () => {
    const fetchFn = vi.fn(async (url: string | URL, _init?: RequestInit) =>
      String(url).startsWith(endpoints[0]) ? stalledResponse() : new Response('rejected', { status: 400 })
    );
    const result = chain === 'Bitcoin'
      ? new BitcoinEsploraClient({ baseUrls: endpoints, fetchFn, requestTimeoutMs }).broadcastTransaction('00aa')
      : new SolanaRpcClient({ rpcUrls: endpoints, fetchFn, requestTimeoutMs }).sendRawTransaction('AQIDBA==');
    const outcome = result.catch(error => error);

    await vi.advanceTimersByTimeAsync(requestTimeoutMs);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(await outcome).toMatchObject({ ambiguous: true });
  });
});
