// Taira as it will be on data model 5, as the ledger of 22 December 2026 was: every test of unseen sends again.
vi.mock('@/consts/universalWallet', async (importOriginal) =>
  (await import('../helpers/irohaDataModel5')).onDataModel5(await importOriginal(), 'taira'));

await import('./iroha-send-in-doubt.spec');

it('ran with Taira on data model 5', async () => {
  const { irohaDataModel } = await import('@/util/iroha');

  expect(irohaDataModel('taira')).toBe(5);
});
