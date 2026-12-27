// Only for disposable profiles created by the browser smoke tests. A keyring
// created via messaging can still have a first-run screen in front of approvals.
export async function prepareTonConnectProfile(send, password) {
  if ((await send('pri(keyring.changePassword)', { newPassword: password, oldPassword: '' })) !== true) {
    throw new Error('Could not initialize the test wallet');
  }
  await send('pri(onboarding.setComplete)');
  if ((await send('pri(onboarding.isRequired)')) !== false) {
    throw new Error('Finish wallet onboarding before requesting a TON connection');
  }
}

export async function unlockTonConnectProfile(send, password) {
  if ((await send('pri(keyring.keyringIsLocked)')) === true) {
    // An unlock can also return a recovery status. Only a successful unlock
    // allows the test to continue. No signing action is repeated here.
    if ((await send('pri(keyring.unlock)', { password })) !== true) {
      throw new Error('Test wallet unlock failed');
    }
  }
  if ((await send('pri(keyring.keyringIsLocked)')) !== false || (await send('pri(onboarding.isRequired)')) !== false) {
    throw new Error('Test wallet is not ready for TON Connect');
  }
}
