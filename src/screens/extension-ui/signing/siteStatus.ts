import { checkIfDenied } from '@polkadot/phishing';
import { TONSWAP_TESTNET_ORIGIN } from '@/util/tonSwap';

export const siteStatusLabels = {
  checking: 'signingReview.checking',
  flagged: 'signingReview.flagged',
  unverified: 'portfolioPage.unverified',
  verified: 'signingReview.verifiedOrigin',
} as const;

export type SiteStatus = keyof typeof siteStatusLabels;

/** Origin verification never overrides a phishing verdict or implies that the message is safe. */
export async function checkSiteStatus(url: string, tonSwapOriginVerified: boolean): Promise<SiteStatus> {
  try {
    const denied = await checkIfDenied(url);
    if (denied) return 'flagged';
    if (denied === false && tonSwapOriginVerified && url === TONSWAP_TESTNET_ORIGIN) return 'verified';
  } catch {
    // Failed lookups retain the generic unverified review.
  }
  return 'unverified';
}
