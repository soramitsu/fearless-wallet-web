import { type ResponseNftTransfer } from '@extension-base/background/types/types';
import type {
  AvailableNftPayload,
  AvailableNftResponse,
  ChainNftState,
  CheckNftResponse,
  NftSendTx,
  NftTx,
  NftSettings,
  RequestSettingsChangePayload,
} from '@extension-base/services/nft-service/types';
import { sendMessage } from '@/extension/messaging';

export function getNftSubscribe(cb: (data: ChainNftState) => void): Promise<ChainNftState> {
  return sendMessage('pri(nft.subscribe)', null, cb);
}

export function fetchNfts(address: string): Promise<void> {
  return sendMessage('pri(nft.fetch)', address);
}

export function sendNft(tx: NftSendTx): Promise<ResponseNftTransfer> {
  return sendMessage('pri(nft.send)', tx);
}

export function fetchAvailableNftsForContract(payload: AvailableNftPayload): Promise<AvailableNftResponse> {
  return sendMessage('pri(nft.fetchNftsForContract)', payload);
}

export function checkNft(tx: NftTx): Promise<CheckNftResponse> {
  return sendMessage('pri(nft.checkSend)', tx);
}

export function getNftSettings(address: string): Promise<NftSettings> {
  return sendMessage('pri(nft.settings.get)', address);
}

export function changeNftSettings(data: RequestSettingsChangePayload): Promise<void> {
  return sendMessage('pri(nft.settings)', data);
}
