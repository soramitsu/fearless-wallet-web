import type {
  HashiDirection,
  RequestHashiContinue,
  RequestHashiQuote,
  RequestHashiTransfer,
  ResponseHashiAssets,
  ResponseHashiContinueQuote,
  ResponseHashiQuote,
  ResponseHashiTransfer,
  RequestHashiTransfers,
  ResponseHashiTransfers,
} from '@/hashi/types';
import { sendMessage } from '@/extension/messaging/index';

/** HASHI assets the selected wallet holds on the origin network of `direction`. */
export function getHashiAssets(direction: HashiDirection): Promise<ResponseHashiAssets> {
  return sendMessage('pri(hashi.assets)', { direction });
}

export function quoteHashiTransfer(request: RequestHashiQuote): Promise<ResponseHashiQuote> {
  return sendMessage('pri(hashi.quote)', request);
}

export function sendHashiTransfer(request: RequestHashiTransfer): Promise<ResponseHashiTransfer> {
  return sendMessage('pri(hashi.send)', request);
}

/** The Ethereum fee of a transfer's next step: its claim, or its deposit after an approval. */
export function quoteHashiContinue(id: string): Promise<ResponseHashiContinueQuote> {
  return sendMessage('pri(hashi.continueQuote)', { id });
}

export function continueHashiTransfer(request: RequestHashiContinue): Promise<ResponseHashiTransfer> {
  return sendMessage('pri(hashi.continue)', request);
}

/** The selected wallet's HASHI transfers, after the background asked the chains about the open ones. */
export function getHashiTransfers(refresh: RequestHashiTransfers['refresh'] = true): Promise<ResponseHashiTransfers> {
  return sendMessage('pri(hashi.transfers)', { refresh });
}
