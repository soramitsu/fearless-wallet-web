import { Address, beginCell, type Cell, internal, type Slice, storeMessageRelaxed, storeStateInit } from '@ton/core';
import { computeExternalMessageFees, computeFwdFees, computeGasPrices } from '@ton/ton/dist/utils/fees';
import { TON_CONNECT_TESTNET, type TonConnectNetwork } from './device';
import type { TonConnectMessage, TonConnectTransaction } from './protocol';
import { TONSWAP_TESTNET_ORIGIN } from '@/util/tonSwap';

// TONSWAP testnet-taira-20261211-0a3606f3a124. Never take token identity or precision from the site.
const T3 = '0:a367e687b753ff3e1a4f054a938a0763a54c72d7ffab0aced194ca50a90b6665';
const STABLES = {
  USDT: '0:25cb9e3b149ca03419bcaaf0a8ea08483cb08bc716b4fb0c03b996ee025348ef',
  USDC: '0:3f5f249602b0a8bd05d6b3a670a22d9a8d5ed46f04847b79fec347dc3941896a',
};
const POOLS = new Map<string, keyof typeof STABLES>([
  ['0:a6f1c2111a9f76bb037ad07714f19e765ad153226c93c6bd4f08bb8e141abd36', 'USDT'],
  ['0:6da8ff7bd4dcc6f29a95343edf7ba65b84b1035daf5451dccdb9c2cf3d5e71d6', 'USDC'],
]);
const FAUCET = '0:de02809cc9d75205dfaa8ff82fa1e734fa0f45803d8de4d19d945bda83c02945';
const TOKEN_CODE = { T3: 2, USDT: 3, USDC: 4 };
type Token = keyof typeof TOKEN_CODE;

export type TonSwapReview = { queryId: string; fee: string } & (
  | { kind: 'claim'; asset: 'T3' }
  | { kind: 'swap'; input: Token; output: Token; minimum: string; pool: string }
);

// Only the level-zero code hash and depth are needed to derive the sender's jetton wallet.
// Use a pruned branch in StateInit so this also works before the first deposit has been indexed.
function walletHash(hash: string, depth: number, data: Cell): Buffer {
  const code = beginCell().storeUint(1, 8).storeUint(1, 8).storeUint(BigInt('0x' + hash), 256)
    .storeUint(depth, 16).endCell({ exotic: true });
  return beginCell().store(storeStateInit({ code, data })).endCell().hash(0);
}

function jettonWallet(owner: Address, asset: Token): Address {
  if (asset === 'T3') {
    // t3_wallet_initial_state: config (owner, hub, recovery proof), zero balance, ID and credit sets.
    const config = beginCell().storeAddress(owner).storeAddress(Address.parseRaw(T3))
      .storeUint(0xbc9a1c5d649aba6b2bfd3e517e7c6c083a64df5afb6a9ab63b274eed7ccbfb3en, 256).endCell();
    const data = beginCell().storeRef(config).storeCoins(0n).storeUint(0, 65 + 256 + 256).endCell();
    return new Address(0, walletHash('0a802744ee6ce5b65470f5072e03015675ac6071b1132403d7ca3cf73f7113c6', 19, data));
  }
  const data = beginCell().storeUint(0, 4).storeCoins(0n).storeAddress(owner).storeAddress(Address.parseRaw(STABLES[asset])).endCell();
  return new Address(0, walletHash('8f452d7a4dfd74066b682365177259ed05734435be76b5fd4bd5d8af2b7c3d68', 5, data));
}

// Basechain config 21/25 on TON Testnet, 2026-12-27. One v4R2 transfer used 3308 gas.
// Include import and outbound forwarding, separately from TON attached to the contract.
// Allow for first use on a faucet claim (v4R2 code + data). Storage and later refunds vary.
function estimateWalletFee(message: TonConnectMessage, claim: boolean): string {
  const prices = {
    lumpPrice: 66667n, bitPrice: 4369067n, cellPrice: 436906667n,
    ihrPriceFactor: 98304, firstFrac: 21845, nextFrac: 21845,
  };
  const outgoing = beginCell().store(storeMessageRelaxed(internal({
    to: message.destination, value: message.amount, bounce: message.bounce, body: message.payload,
  }))).endCell();
  // The signed wallet body references the outgoing message. Its root is charged on import only.
  const forwarding = computeExternalMessageFees(prices, outgoing);
  const rootBits = BigInt(outgoing.bits.length);
  const importRoot = computeFwdFees(prices, 1n + (claim ? 21n : 0n), rootBits + (claim ? 5582n : 0n));
  const importFee = importRoot + (forwarding - prices.lumpPrice);
  const gas = computeGasPrices(3308n, { flatLimit: 100n, flatPrice: 6667n, price: 4369067n });
  const estimate = gas + forwarding + importFee;
  return (((estimate + 9999n) / 10000n) * 10000n).toString();
}

function positiveCoins(slice: Slice): bigint {
  const bytes = slice.loadUint(4);
  if (!bytes || !slice.preloadUint(8)) throw new Error('Non-canonical amount');
  return slice.loadUintBig(8 * bytes);
}

function basechainAddress(slice: Slice): Address {
  // addr_std, no anycast, workchain zero. loadAddress alone can rewrite an anycast prefix.
  if (slice.preloadUint(11) !== 0x400) throw new Error('Expected basechain address');
  return slice.loadAddress();
}

/** Match the complete signed message. Any other contract call keeps the generic review and warning. */
export function decodeTonSwap(
  origin: string, network: TonConnectNetwork | undefined, owner: Address, tx: TonConnectTransaction
): TonSwapReview | undefined {
  if (origin !== TONSWAP_TESTNET_ORIGIN || network !== TON_CONNECT_TESTNET || tx.network !== network ||
      !tx.from || !tx.validUntil || owner.workChain !== 0 || tx.messages.length !== 1) return;
  const [message] = tx.messages;
  if (!message.bounce || message.stateInit || message.stateInitCell || !message.payload || message.payload.isExotic) return;
  try {
    if (!Address.parse(tx.from).equals(owner)) return;
    const body = message.payload.beginParse();
    const opcode = body.loadUint(32);
    const query = body.loadUintBig(64);
    const queryId = query.toString();
    if (opcode === 0x46434c4d && message.destination.toRawString() === FAUCET && message.amount > 0n) {
      if (body.loadUint(8) !== 0) return;
      body.endParse();
      return { kind: 'claim', asset: 'T3', queryId, fee: estimateWalletFee(message, true) };
    }
    if (opcode !== 0x0f8a7ea5) return;
    positiveCoins(body);
    const pool = basechainAddress(body);
    const stable = POOLS.get(pool.toRawString());
    if (!stable || !basechainAddress(body).equals(owner) || body.loadBit()) return;
    if (positiveCoins(body) >= message.amount || !body.loadBit()) return;
    const payload = body.loadRef();
    body.endParse();
    if (payload.isExotic) return;
    const swap = payload.beginParse();
    if (swap.loadUint(32) !== 0x53575033) return;
    const minimum = positiveCoins(swap);
    if (swap.loadUint(32) !== tx.validUntil || !basechainAddress(swap).equals(owner) ||
        !basechainAddress(swap).equals(owner)) return;
    // No notification, additional forwarding/refund amounts or follow-on payload.
    if (swap.loadUint(1 + 4 + 4 + 1) !== 0) return;
    swap.endParse();

    const paysT3 = message.destination.equals(jettonWallet(owner, 'T3'));
    if (!paysT3 && !message.destination.equals(jettonWallet(owner, stable))) return;
    const input = paysT3 ? 'T3' : stable;
    const output = paysT3 ? stable : 'T3';
    // The market-swap tag must agree with the independently derived token pair.
    if (query >> 32n !== BigInt(0xd2000000 + TOKEN_CODE[input] * 64 + TOKEN_CODE[output])) return;
    return {
      kind: 'swap', input, output, minimum: minimum.toString(), queryId,
      pool: pool.toString({ testOnly: true }), fee: estimateWalletFee(message, false),
    };
  } catch {
    return undefined;
  }
}
