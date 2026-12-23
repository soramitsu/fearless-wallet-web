import type {
  PoolsParamsResponse,
  PoolsParamsRequest,
  MakePoolsRequest,
  GetShareOfPoolRequest,
  DefaultParams,
  DemeterMutationRequest,
  DemeterPoolsResponse,
} from '@extension-base/services/pools-service/types';
import type { BasicTxResponse } from '@extension-base/background/types/types';
import { type AccountLiquidity } from '@/sora/types';
import { BackgroundDisconnectedError, sendMessage } from '@/extension/messaging/index';
import { SoraSubmissionUnknownError, soraSubmissionUnknownResponse } from '@/sora/submission';

// A lost reply after posting an action does not tell us whether it reached the chain.
function handleLostConfirmation(error: unknown): BasicTxResponse {
  if (error instanceof BackgroundDisconnectedError) return soraSubmissionUnknownResponse(new SoraSubmissionUnknownError());
  throw error;
}

export function getPoolsParams(request: PoolsParamsRequest): Promise<PoolsParamsResponse> {
  return sendMessage('pri(pools.poolsParams)', request);
}

export function makePool(request: MakePoolsRequest): Promise<BasicTxResponse> {
  return sendMessage('pri(pools.makePool)', request).catch(handleLostConfirmation);
}

export function getShareOfPool(request: GetShareOfPoolRequest): Promise<string> {
  return sendMessage('pri(pools.shareOfPool)', request);
}

export function unsubscribePools(): Promise<void> {
  return sendMessage('pri(pools.unsubscribePools)');
}

export async function subscribeAccountLiquidity(cb: (accountLiquidity: AccountLiquidity[]) => void): Promise<boolean> {
  return sendMessage('pri(pools.accountLiquidity)', null, cb);
}

export async function getAmountPoolValue(request: DefaultParams): Promise<string> {
  return sendMessage('pri(pools.getAmountValue)', request);
}

export function getDemeterPools(): Promise<DemeterPoolsResponse> {
  return sendMessage('pri(pools.demeter.get)');
}

export function mutateDemeter(request: DemeterMutationRequest): Promise<BasicTxResponse> {
  return sendMessage('pri(pools.demeter.mutate)', request).catch(handleLostConfirmation);
}
