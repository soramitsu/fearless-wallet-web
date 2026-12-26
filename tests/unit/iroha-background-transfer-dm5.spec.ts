// Taira as it will be on data model 5, as the ledger of 22 December 2026 was: every background transfer test again.
vi.mock('@/consts/universalWallet', async (importOriginal) =>
  (await import('../helpers/irohaDataModel5')).onDataModel5(await importOriginal(), 'taira'));

await import('./iroha-background-transfer.spec');

it('ran with Taira on data model 5', async () => {
  const { UNIVERSAL_WALLET_IROHA_NETWORKS } = await import('@/consts/universalWallet');

  expect(UNIVERSAL_WALLET_IROHA_NETWORKS.taira.transactionWire.dataModelVersion).toBe(5);
});
