import { sendMessage, subscribeMessage } from '.';
import type {
  RequestConnectWalletConnect,
  WalletConnectSessionRequest,
  WalletConnectSessions,
  RequestApproveConnectWalletSession,
  RequestRejectConnectWalletSession,
  WalletConnectNotSupportRequest,
  // RequestApproveWalletConnectNotSupport,
  RequestRejectWalletConnectNotSupport,
  WalletConnectTransactionRequest,
  PairingSubjectType,
} from '@extension-base/services/wallet-connect-service/types';
import type { BasicTxResponse, NotificationResponse } from '@extension-base/background/types/types';

export function newConnection(request: RequestConnectWalletConnect): Promise<Record<string, string> | boolean> {
  return sendMessage('pri(walletConnect.connect)', request);
}

export function walletConnectRequestSubscribe(
  callback: (data: WalletConnectSessionRequest[]) => void
): Promise<WalletConnectSessionRequest[]> {
  return sendMessage('pri(walletConnect.requests.connect.subscribe)', null, callback);
}

export function walletConnectSessionsSubscribe(
  callback: (data: WalletConnectSessions) => void
): Promise<WalletConnectSessions> {
  return sendMessage('pri(walletConnect.session.subscribe)', null, callback);
}

export function approveWalletConnectSession(
  request: RequestApproveConnectWalletSession
): Promise<NotificationResponse> {
  return sendMessage('pri(walletConnect.session.approve)', request);
}

export function rejectWalletConnectSession(request: RequestRejectConnectWalletSession): Promise<boolean> {
  return sendMessage('pri(walletConnect.session.reject)', request);
}

export function disconnectWalletConnectConnection(topic: string): Promise<boolean> {
  return sendMessage('pri(walletConnect.session.disconnect)', { topic });
}

export function subscribeWalletNotSupportedConnectRequest(
  cb: (data: WalletConnectNotSupportRequest[]) => void
): Promise<WalletConnectNotSupportRequest[]> {
  return sendMessage('pri(walletConnect.requests.notSupport.subscribe)', null, cb);
}

// export function approveWalletConnectNotSupport(request: RequestApproveWalletConnectNotSupport): Promise<boolean> {
//   return sendMessage('pri(walletConnect.notSupport.approve)', request);
// }

export function rejectWalletConnectNotSupport(request: RequestRejectWalletConnectNotSupport): Promise<boolean> {
  return sendMessage('pri(walletConnect.notSupport.reject)', request);
}

export function subscribeWalletConnectRequest(
  cb: (data: WalletConnectTransactionRequest[]) => void
): Promise<WalletConnectTransactionRequest[]> {
  return sendMessage('pri(walletConnect.signing.requests.subscribe)', null, cb);
}

export function walletConnectRequestApprove(address: string, approvalId: string): Promise<boolean | BasicTxResponse> {
  return sendMessage('pri(walletConnect.request.approve)', { address, approvalId });
}

export function walletConnectRequestReject(approvalId: string): Promise<boolean> {
  return sendMessage('pri(walletConnect.request.reject)', { approvalId });
}

export function walletConnectDappSubscribeSession(uri: string, callback: (data: PairingSubjectType) => void) {
  return subscribeMessage('pri(walletConnect.app.subscribePairing)', uri, callback);
}

export function walletConnectDappInitSession(attemptId: string): Promise<string> {
  return sendMessage('pri(walletConnect.app.pairing)', attemptId);
}

export function walletConnectDappCancelSession(attemptId: string): Promise<boolean> {
  return sendMessage('pri(walletConnect.app.cancelPairing)', attemptId);
}
