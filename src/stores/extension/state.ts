import type { EvmRequests, SolanaRequests, TonRequests } from '@extension-base/services/request-service/types';
import type { TonConnectApprovalRequest, TonConnectSessionView } from '@extension-base/services/ton-connect-service';
import type {
  ActiveTabAuthorizeStatus,
  AuthorizeRequest,
  AuthUrls,
  MetadataRequest,
  SigningRequest,
} from '@extension-base/background/types/types';
import type { Features } from '@/stores/extension/types';
import type {
  WalletConnectNotSupportRequest,
  WalletConnectSessionRequest,
  WalletConnectSessions,
  WalletConnectTransactionRequest,
} from '@extension-base/services/wallet-connect-service/types';

export type State = {
  authRequests: AuthorizeRequest[];
  signRequests: SigningRequest[];
  metaRequests: MetadataRequest[];
  wcConnectRequests: WalletConnectSessionRequest[];
  wcNotSupportedRequests: WalletConnectNotSupportRequest[];
  wcRequests: WalletConnectTransactionRequest[];
  wcSessions: WalletConnectSessions;
  signEvmRequests: EvmRequests;
  signSolanaRequests: SolanaRequests;
  signTonRequests: TonRequests;
  tonConnectRequests: TonConnectApprovalRequest[];
  tonConnectSessions: TonConnectSessionView[];
  authList: AuthUrls;
  tabStatus: ActiveTabAuthorizeStatus | null;
  features: Nullable<Features>;
  /** Verified ISO country for Buy only. No current source. Never infer from locale or the global feature cache. */
  trustedBuyCountryCode: string | null;
  onboarding: boolean;
};

export const state = (): State => {
  return {
    authRequests: [],
    signRequests: [],
    metaRequests: [],
    wcConnectRequests: [],
    wcNotSupportedRequests: [],
    wcRequests: [],
    wcSessions: [],
    signEvmRequests: {},
    signSolanaRequests: {},
    signTonRequests: {},
    tonConnectRequests: [],
    tonConnectSessions: [],
    authList: {},
    tabStatus: null,
    features: null,
    trustedBuyCountryCode: null,
    onboarding: false,
  };
};
