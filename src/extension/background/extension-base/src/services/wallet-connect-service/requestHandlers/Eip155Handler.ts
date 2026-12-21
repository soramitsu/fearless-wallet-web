import { formatJsonRpcError, formatJsonRpcResult } from '@extension-base/utils/jsonRpc';
import { siteError } from '@extension-base/utils/siteErrors';
import { captureWalletConnectSigningContext } from '../signingContext';
import { EIP155_SIGNING_METHODS } from '../types';
import type { WcSessionRequestEvent } from '@extension-base/services/wallet-connect-service/protocol/types';
import type { WalletConnectService } from '@extension-base/services/wallet-connect-service';
import type State from '@extension-base/background/handlers/State';

export class Eip155RequestHandler {
  constructor(
    public state: State,
    public walletConnectService: WalletConnectService
  ) {}

  private handleError({ topic, id, params }: WcSessionRequestEvent, error: unknown) {
    this.walletConnectService
      .responseRequest({ topic, response: formatJsonRpcError(id, siteError(error, this.state, params)) })
      .catch(() => console.error('Could not answer a WalletConnect request'));
  }

  public handleRequest(requestEvent: WcSessionRequestEvent) {
    const snapshot = structuredClone(requestEvent);
    const context = captureWalletConnectSigningContext(this.state, snapshot);
    const { topic, id } = snapshot;
    const createRequest = () => {
      const current = captureWalletConnectSigningContext(this.state, snapshot);
      if (JSON.stringify(current) !== JSON.stringify(context))
        throw new Error('WalletConnect context changed before review');
      return this.state.requestService.evmRequestHandler
        .onWCSign(snapshot, context)
        .then(({ payload }) => {
          // A sent transaction's hash goes back to the session that asked, whatever changed after the broadcast:
          // told the request failed, the dApp could send the amount again with a fresh nonce. A signature has not
          // been used yet, so it is released only while the reviewed context still holds.
          if (snapshot.params.request.method !== EIP155_SIGNING_METHODS.ETH_SEND_TRANSACTION) {
            const current = captureWalletConnectSigningContext(this.state, snapshot);
            if (JSON.stringify(current) !== JSON.stringify(context))
              throw new Error('WalletConnect context changed before response');
          }
          return this.walletConnectService.responseRequest({ topic, response: formatJsonRpcResult(id, payload) });
        })
        .catch((error) => this.handleError(snapshot, error));
    };
    const network = this.state.networkService.networkMap[context.network.name];
    if (snapshot.params.request.method === 'eth_sendTransaction' && !network.active) {
      this.state
        .activateDappNetwork(context.network.name)
        .then(createRequest)
        .catch((error) => this.handleError(snapshot, error));
    } else {
      void createRequest();
    }
  }
}
