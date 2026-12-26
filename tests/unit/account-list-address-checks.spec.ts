import { describe, expect, it, vi } from 'vitest';

const checks = vi.hoisted(() => ({ calls: 0 }));

vi.mock('@polkadot/util-crypto', async (importOriginal) => {
  const original = await importOriginal<typeof import('@polkadot/util-crypto')>();

  return {
    ...original,
    isEthereumAddress: (address?: string) => {
      checks.calls += 1;
      return original.isEthereumAddress(address);
    },
  };
});
vi.mock('@subwallet/ui-keyring', () => ({ keyring: {} }));
vi.mock('@subwallet/ui-keyring/observable/accounts', () => ({ accounts: {} }));
vi.mock('@subwallet/ui-keyring/observable/addresses', () => ({ addresses: {} }));
vi.mock('@extension-base/stores/CurrentAccountStore', () => ({ default: class {} }));
vi.mock('@extension-base/stores/Accounts', () => ({ default: class {} }));
vi.mock('@extension-base/stores/KeyringStore', () => ({ default: class {} }));
vi.mock('@extension-base/stores/KeyringStoreWeb', () => ({ default: class {} }));
vi.mock('@extension-base/services/keyring-service/TonKeyring', () => ({ TonKeyringService: class {} }));

const { isEthereumAddress } = await import('@polkadot/util-crypto');
const { isEthereumAddressRemembered } = await import('@extension-base/services/keyring-service/EthereumAddressCheck');
const { KeyringService } = await import('@extension-base/services/keyring-service');
const { WalletEcosystem } = await import('@/interfaces');

const LINKED = ['0x9858EfFD232B4033E47d90003D41EC34EcaEda94', '0x6Fac4D18c912343BF86fa7049364Dd4E424Ab9C0'];
const INDEPENDENT = '0xb6716976A3ebe8D39aCEB04372f22Ff8e6802D7A';
const SUBSTRATE = ['5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY', '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty'];

function walletWithAccounts() {
  const accounts = [
    { address: SUBSTRATE[0], meta: { ethereumAddress: LINKED[0], walletEcosystem: WalletEcosystem.Substrate } },
    { address: LINKED[0], meta: {} },
    { address: SUBSTRATE[1], meta: { ethereumAddress: LINKED[1], walletEcosystem: WalletEcosystem.Substrate } },
    { address: LINKED[1], meta: {} },
    { address: INDEPENDENT, meta: {} },
  ];

  return Object.setPrototypeOf(
    {
      getAccounts: () => accounts.map((account) => ({ ...account, meta: { ...account.meta } })),
      getAddresses: () => [],
      tonKeyring: { getAccounts: () => [] },
    },
    KeyringService.prototype
  ) as InstanceType<typeof KeyringService>;
}

describe('the address checks behind the account lists', () => {
  it('answers as isEthereumAddress does', () => {
    const inputs = [
      ...LINKED,
      INDEPENDENT,
      INDEPENDENT.toLowerCase(),
      `0x${INDEPENDENT.slice(2).toUpperCase()}`,
      // One letter's case changed: the checksum no longer holds.
      INDEPENDENT.replace('b6716976A3', 'b6716976a3'),
      INDEPENDENT.slice(0, 41),
      ...SUBSTRATE,
      '',
      undefined,
    ];

    for (const input of [...inputs, ...inputs]) expect(isEthereumAddressRemembered(input), String(input)).toBe(isEthereumAddress(input));
  });

  it('lists the same accounts and hashes each address once, not on every balance update', () => {
    const service = walletWithAccounts();

    expect(service.getAllMainAccounts().map(({ address, meta }) => [address, meta.walletEcosystem])).toEqual([
      [SUBSTRATE[0], WalletEcosystem.Substrate],
      [SUBSTRATE[1], WalletEcosystem.Substrate],
      [INDEPENDENT, WalletEcosystem.Evm],
    ]);
    expect(service.getAllSubstrateAccounts().map(({ address }) => address)).toEqual(SUBSTRATE);
    expect(service.getAllEthereumAccounts().map(({ address }) => address)).toEqual([...LINKED, INDEPENDENT]);
    expect(service.getSubstrateAddress(LINKED[1])).toBe(SUBSTRATE[1]);
    expect(service.getSubstrateAddress(SUBSTRATE[0])).toBe(SUBSTRATE[0]);

    checks.calls = 0;
    // BalanceService.setBalanceItem asks for the main accounts once per balance; a worker start sets ~1,640 of them.
    for (let update = 0; update < 100; update += 1) service.getAllMainAccounts();

    // Before, each call ran 13 checks for these five accounts (1,300 here), the checksummed ones each hashing.
    expect(checks.calls).toBe(0);
  });
});
