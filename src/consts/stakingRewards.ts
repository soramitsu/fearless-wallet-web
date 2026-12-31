/** Why the rewards of a recovery-only wallet cannot be claimed as asked. The claim form shows these texts, and no other error's. */
export const STAKING_CLAIM_ADVICE = {
  accountChanged: 'The staking account changed. Select the wallet and review the request again.',
  noDestination: 'This staking account has no payable reward destination. Refresh staking details and check whether rewards remain claimable.',
  selectController: 'Select the staking controller wallet to claim rewards without restaking.',
} as const;
