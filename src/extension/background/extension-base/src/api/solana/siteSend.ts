import { withLocalTransferLock } from '@extension-base/api/localTransferLock';
import {
  getDefaultSolanaPendingSendStore,
  requireSettledSolanaSends,
  type SolanaPendingSend,
  type SolanaPendingSendClient,
  type SolanaPendingSendStore,
} from '@extension-base/api/solana/pendingSends';
import { SolanaBroadcastError, type SolanaRpcClient, type SolanaRpcNetwork } from '@extension-base/services/solana-rpc-service';
import { forgetOnceShown, type Shown } from '@extension-base/utils/onceShown';
import type { BasicTxResponse } from '@extension-base/background/types/types';
import { getSolanaTransactionId, parseSolanaSerializedTransaction } from '@/util/solanaTransaction';

const SYSTEM_PROGRAM_ADDRESS = '11111111111111111111111111111111';
const ADVANCE_NONCE_ACCOUNT = [4, 0, 0, 0];

/**
 * A website's blockhash is older than the newest one the wallet's node knows, so it expires earlier, unless that node is
 * behind the website's. Nodes stop answering when they are 128 slots behind.
 */
const NODE_LAG_BLOCKS = 150;

/** Whether the transaction carries a durable nonce, which does not expire, in place of a recent blockhash. */
function hasDurableNonce(transactionBase64: string): boolean {
  const { accountKeys, instructions } = parseSolanaSerializedTransaction(transactionBase64);
  const first = instructions[0];

  return first !== undefined && accountKeys[first.programIdIndex] === SYSTEM_PROGRAM_ADDRESS &&
    first.data.length >= 4 && ADVANCE_NONCE_ACCOUNT.every((byte, index) => first.data[index] === byte);
}

/** Records a signed transaction and sends it. `beforeSend` runs right before it leaves; what it throws sends nothing. */
export type SendRecordedSolana = (
  transactionBase64: string,
  beforeSend: () => void,
  send: () => Promise<string>
) => Promise<string>;

/**
 * Runs the approval of a transaction that a website asked the wallet to sign and send. The account keeps one journal for
 * these and for the wallet's own sends: an earlier one that may still land, or that landed without the user knowing,
 * stops this one before it is signed, with a `PreviousSendError`. `report` names who tells the user: of an earlier send,
 * the approval window; of this one, once a node took it, the website, once it has the answer.
 */
export async function withSiteSolanaSend<T>(
  {
    client,
    network,
    accountAddress,
    senderAddress,
    assertCurrent,
    report,
    pendingStore = getDefaultSolanaPendingSendStore(),
    now = Date.now,
  }: {
    client: SolanaPendingSendClient & Pick<SolanaRpcClient, 'getLatestBlockhash'>;
    network: SolanaRpcNetwork;
    accountAddress: string;
    senderAddress: string;
    assertCurrent: () => void;
    report: (previous?: BasicTxResponse) => Shown;
    pendingStore?: SolanaPendingSendStore;
    now?: () => number;
  },
  approve: (sendRecorded: SendRecordedSolana) => Promise<T>
): Promise<T> {
  return withLocalTransferLock(`solana:${network}:${senderAddress}`, 'solana_previous_send_pending', async () => {
    await requireSettledSolanaSends({ store: pendingStore, network, sender: senderAddress, client, assertCurrent, report, now });
    assertCurrent();
    const { lastValidBlockHeight } = (await client.getLatestBlockhash()).value;
    assertCurrent();

    return approve(async (transactionBase64, beforeSend, send) => {
      const signature = getSolanaTransactionId(transactionBase64);

      // The fee payer has not signed: no node takes it, and nobody else can add that signature.
      if (signature === undefined) {
        beforeSend();
        return send();
      }
      const record: SolanaPendingSend = {
        accountAddress,
        senderAddress,
        createdAt: now(),
        lastValidBlockHeight: lastValidBlockHeight + NODE_LAG_BLOCKS,
        ...(hasDurableNonce(transactionBase64) ? { durable: true as const } : {}),
        network,
        signature,
        transactionBase64,
      };
      // A record left behind is resolved and removed again by the next send.
      const forget = () => pendingStore.remove([signature], network).catch(() => undefined);

      await pendingStore.save(record);
      try {
        beforeSend();
      } catch (error) {
        await forget();
        throw error;
      }
      let answered: string;
      try {
        answered = await send();
      } catch (error) {
        if (error instanceof SolanaBroadcastError && !error.ambiguous)
          await (error.neverTaken ? forget() : pendingStore.refuse(signature, network).catch(() => undefined));
        throw error;
      }
      // A node that answers with another signature is broken: whether it relayed this one is unknown.
      if (answered === signature) await forgetOnceShown(report(), forget);

      return signature;
    });
  });
}
