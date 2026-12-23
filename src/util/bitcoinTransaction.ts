import { ripemd160 } from '@noble/hashes/legacy';
import { sha256 } from '@noble/hashes/sha2';
import * as ecc from 'tiny-secp256k1';

import {
  bitcoinAddressKey,
  decodeBitcoinRecipient,
  isBip49Path,
  getBitcoinDustThresholdSat,
  isBitcoinAddress,
  type BitcoinRecipientType,
} from '@/util/bitcoin';
import { deriveBitcoinKey, type BitcoinDerivationNetwork } from '@/util/bitcoinKeyring';

// Every input signals BIP125 replaceability. A retry after an ambiguous
// broadcast deliberately spends the same coins, and opt-in RBF lets that
// conflicting transaction replace the original on nodes without full-RBF, so
// at most one of the two can ever confirm. The wallet does not bump fees.
const RBF_SEQUENCE = 0xfffffffd;
const SIGHASH_ALL = 0x01;
const P2WPKH_INPUT_VBYTES = 68;
const P2WPKH_OUTPUT_VBYTES = 31;
const OUTPUT_VALUE_AND_LENGTH_BYTES = 9;
const TX_LOCKTIME = 0;
const TX_OVERHEAD_VBYTES = 11;
const TX_VERSION = 2;

// The wallet's own change is P2WPKH; 330 sat stays above Core's 294-sat P2WPKH
// dust threshold so change is never non-standard.
export const BITCOIN_P2WPKH_DUST_SAT = 330;
export const BITCOIN_P2WPKH_INPUT_VBYTES = P2WPKH_INPUT_VBYTES;
export const BITCOIN_RBF_SEQUENCE = RBF_SEQUENCE;

/** Never below the wallet's 330-sat floor, and never below Core's dust threshold for the type. */
export const getBitcoinMinimumOutputSat = (type: BitcoinRecipientType): number =>
  Math.max(BITCOIN_P2WPKH_DUST_SAT, getBitcoinDustThresholdSat(type));

const OUTPUT_SCRIPT_BYTES: Readonly<Record<BitcoinRecipientType, number>> = Object.freeze({
  p2pkh: 25,
  p2sh: 23,
  p2wpkh: 22,
  p2wsh: 34,
  p2tr: 34,
});

export type BitcoinUtxo = {
  address?: string;
  derivationPath?: string;
  scriptPubKey?: string;
  txid: string;
  value: number;
  vout: number;
};

export type BitcoinPaymentOutput = {
  address: string;
  value: number;
};

export type BuildBitcoinTransactionParams = {
  changeAddress?: string;
  feeRateSatPerVbyte?: number;
  feeSat?: number;
  inputs: BitcoinUtxo[];
  mnemonicOrSeed: string;
  network?: BitcoinDerivationNetwork;
  outputs: BitcoinPaymentOutput[];
  /** BIP39 passphrase (the wallet password); '' for accounts derived from the words alone. */
  passphrase?: string;
};

export type BuildBitcoinTransactionResult = {
  change: number;
  fee: number;
  inputTotal: number;
  outputTotal: number;
  txHex: string;
  txid: string;
  vsize: number;
};

type SigningInput = BitcoinUtxo & {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
  scriptCode: Uint8Array;
  scriptSig: Uint8Array;
};

type SerializedOutput = {
  script: Uint8Array;
  value: number;
};

export class BitcoinTransactionError extends Error {
  constructor(
    readonly code: string,
    message: string = code,
    readonly details?: unknown
  ) {
    super(message);
    this.name = 'BitcoinTransactionError';
  }
}

export const estimateP2wpkhTransactionVSize = (inputCount: number, outputCount: number): number => {
  if (!Number.isInteger(inputCount) || inputCount <= 0) throw new BitcoinTransactionError('invalid_input_count');
  if (!Number.isInteger(outputCount) || outputCount <= 0) throw new BitcoinTransactionError('invalid_output_count');

  return TX_OVERHEAD_VBYTES + inputCount * P2WPKH_INPUT_VBYTES + outputCount * P2WPKH_OUTPUT_VBYTES;
};

// A single push of the 22-byte version-0 witness program adds 23 non-witness bytes.
export const bitcoinInputVBytes = (input: Pick<BitcoinUtxo, 'derivationPath'>): number =>
  P2WPKH_INPUT_VBYTES + (isBip49Path(input.derivationPath) ? 23 : 0);

/** Virtual size of a transaction spending native and wrapped P2WPKH inputs to outputs of the given types. */
export const estimateBitcoinTransactionVSize = (inputs: number | readonly BitcoinUtxo[], outputTypes: BitcoinRecipientType[]): number => {
  const inputCount = typeof inputs === 'number' ? inputs : inputs.length;
  if (!Number.isInteger(inputCount) || inputCount <= 0) throw new BitcoinTransactionError('invalid_input_count');
  if (!Array.isArray(outputTypes) || outputTypes.length === 0) throw new BitcoinTransactionError('invalid_output_count');

  return (
    TX_OVERHEAD_VBYTES +
    (typeof inputs === 'number' ? inputs * P2WPKH_INPUT_VBYTES : inputs.reduce((sum, input) => sum + bitcoinInputVBytes(input), 0)) +
    outputTypes.reduce((total, type) => total + OUTPUT_VALUE_AND_LENGTH_BYTES + OUTPUT_SCRIPT_BYTES[type], 0)
  );
};

export const buildBitcoinP2wpkhTransaction = ({
  changeAddress,
  feeRateSatPerVbyte,
  feeSat,
  inputs,
  mnemonicOrSeed,
  network = 'mainnet',
  outputs,
  passphrase,
}: BuildBitcoinTransactionParams): BuildBitcoinTransactionResult => {
  const normalizedInputs = normalizeInputs(inputs);
  const normalizedOutputs = normalizeOutputs(outputs, network);
  const inputTotal = sumValues(normalizedInputs);
  const paymentOutputTotal = sumValues(normalizedOutputs);
  const fee = normalizeFee({
    feeRateSatPerVbyte,
    feeSat,
    inputs: normalizedInputs,
    outputTypes: [...normalizedOutputs.map(({ type }) => type), ...(changeAddress ? (['p2wpkh'] as const) : [])],
  });
  const change = inputTotal - paymentOutputTotal - fee;

  if (change < 0) throw new BitcoinTransactionError('insufficient_funds');

  const finalOutputs = [...normalizedOutputs];
  if (change > 0) {
    if (!changeAddress) throw new BitcoinTransactionError('change_address_required');
    if (change < BITCOIN_P2WPKH_DUST_SAT) throw new BitcoinTransactionError('change_below_dust');
    finalOutputs.push(normalizeChangeOutput({ address: changeAddress, value: change }, network));
  }

  // Track each key immediately. A later input can throw before map returns.
  const signingKeys: Uint8Array[] = [];
  try {
    const signingInputs = normalizedInputs.map<SigningInput>((input) => {
      const key = deriveBitcoinKey({
        mnemonicOrSeed,
        network,
        passphrase,
        path: input.derivationPath,
      });
      signingKeys.push(key.privateKey);
      const witnessScript = getP2wpkhOutputScript(key.publicKey);

      const wrapped = isBip49Path(input.derivationPath, network);
      const expectedScript = wrapped
        ? concatBytes([Uint8Array.of(0xa9, 20), ripemd160(sha256(witnessScript)), Uint8Array.of(0x87)])
        : witnessScript;
      if ((wrapped && !input.address && !input.scriptPubKey) ||
          (input.address && bitcoinAddressKey(input.address) !== key.address)) {
        throw new BitcoinTransactionError('utxo_address_mismatch');
      }
      if (input.scriptPubKey && input.scriptPubKey.toLowerCase() !== bytesToHex(expectedScript)) {
        throw new BitcoinTransactionError('utxo_script_mismatch');
      }

      return {
        ...input,
        privateKey: key.privateKey,
        publicKey: key.publicKey,
        scriptCode: getP2wpkhScriptCode(key.publicKey),
        scriptSig: wrapped ? varSlice(witnessScript) : new Uint8Array(),
      };
    });
    const serializedOutputs = finalOutputs.map<SerializedOutput>((output) => ({
      script: output.script,
      value: output.value,
    }));
    const witnesses = signingInputs.map((input) => signP2wpkhInput(signingInputs, serializedOutputs, input));
    const baseTx = serializeTransaction(signingInputs, serializedOutputs);
    const witnessTx = serializeTransaction(signingInputs, serializedOutputs, witnesses);

    return {
      change,
      fee,
      inputTotal,
      outputTotal: paymentOutputTotal,
      txHex: bytesToHex(witnessTx),
      txid: bytesToHex(reverseBytes(doubleSha256(baseTx))),
      vsize: Math.ceil((baseTx.length * 3 + witnessTx.length) / 4),
    };
  } finally {
    for (const key of signingKeys) key.fill(0);
  }
};

const normalizeInputs = (inputs: BitcoinUtxo[]): BitcoinUtxo[] => {
  if (!Array.isArray(inputs) || inputs.length === 0) throw new BitcoinTransactionError('inputs_required');

  const outpoints = new Set<string>();

  return inputs.map((input) => {
    if (!/^[0-9a-f]{64}$/iu.test(input.txid)) throw new BitcoinTransactionError('invalid_txid');
    if (!Number.isInteger(input.vout) || input.vout < 0 || input.vout > 0xffffffff) {
      throw new BitcoinTransactionError('invalid_vout');
    }
    if (!isSafeSatoshi(input.value) || input.value <= 0) throw new BitcoinTransactionError('invalid_utxo_value');
    if (input.scriptPubKey !== undefined && !/^(?:[0-9a-f]{2})+$/iu.test(input.scriptPubKey)) {
      throw new BitcoinTransactionError('invalid_script_pubkey');
    }
    if (input.derivationPath !== undefined && !/^m(?:\/\d+'?)+$/u.test(input.derivationPath)) {
      throw new BitcoinTransactionError('invalid_derivation_path');
    }

    const outpoint = `${input.txid.toLowerCase()}:${input.vout}`;
    if (outpoints.has(outpoint)) throw new BitcoinTransactionError('duplicate_utxo');
    outpoints.add(outpoint);

    return input;
  });
};

type NormalizedOutput = BitcoinPaymentOutput & {
  script: Uint8Array;
  type: BitcoinRecipientType;
};

const normalizeOutputs = (outputs: BitcoinPaymentOutput[], network: BitcoinDerivationNetwork): NormalizedOutput[] => {
  if (!Array.isArray(outputs) || outputs.length === 0) throw new BitcoinTransactionError('outputs_required');

  return outputs.map((output) => normalizePaymentOutput(output, network));
};

const normalizePaymentOutput = (output: BitcoinPaymentOutput, network: BitcoinDerivationNetwork): NormalizedOutput => {
  const recipient = decodeBitcoinRecipient(output.address, network);

  if (!recipient) throw new BitcoinTransactionError('invalid_output_address');
  if (!isSafeSatoshi(output.value) || output.value < getBitcoinMinimumOutputSat(recipient.type)) {
    throw new BitcoinTransactionError('invalid_output_value');
  }

  return { ...output, script: recipient.scriptPubKey, type: recipient.type };
};

const normalizeChangeOutput = (output: BitcoinPaymentOutput, network: BitcoinDerivationNetwork): NormalizedOutput => {
  if (!isBitcoinAddress(output.address, network)) throw new BitcoinTransactionError('invalid_output_address');
  if (!isSafeSatoshi(output.value) || output.value < BITCOIN_P2WPKH_DUST_SAT) {
    throw new BitcoinTransactionError('invalid_output_value');
  }

  return normalizePaymentOutput(output, network);
};

const normalizeFee = ({
  feeRateSatPerVbyte,
  feeSat,
  inputs,
  outputTypes,
}: {
  feeRateSatPerVbyte?: number;
  feeSat?: number;
  inputs: BitcoinUtxo[];
  outputTypes: BitcoinRecipientType[];
}): number => {
  if (feeSat !== undefined) {
    if (!isSafeSatoshi(feeSat) || feeSat <= 0) throw new BitcoinTransactionError('invalid_fee');

    return feeSat;
  }

  if (feeRateSatPerVbyte === undefined) throw new BitcoinTransactionError('fee_required');
  if (
    typeof feeRateSatPerVbyte !== 'number' ||
    !Number.isFinite(feeRateSatPerVbyte) ||
    feeRateSatPerVbyte <= 0 ||
    feeRateSatPerVbyte > 10_000
  ) {
    throw new BitcoinTransactionError('invalid_fee_rate');
  }

  return Math.ceil(estimateBitcoinTransactionVSize(inputs, outputTypes) * feeRateSatPerVbyte);
};

const signP2wpkhInput = (
  inputs: SigningInput[],
  outputs: SerializedOutput[],
  input: SigningInput
): Uint8Array[] => {
  const sighash = getBip143SignatureHash(inputs, outputs, input);
  const signature = concatBytes([encodeDERSignature(ecc.sign(sighash, input.privateKey)), Uint8Array.of(SIGHASH_ALL)]);

  return [signature, input.publicKey];
};

const getBip143SignatureHash = (
  inputs: SigningInput[],
  outputs: SerializedOutput[],
  input: SigningInput
): Uint8Array =>
  doubleSha256(
    concatBytes([
      uint32LE(TX_VERSION),
      doubleSha256(concatBytes(inputs.map(serializeOutpoint))),
      doubleSha256(concatBytes(inputs.map(() => uint32LE(RBF_SEQUENCE)))),
      serializeOutpoint(input),
      varSlice(input.scriptCode),
      uint64LE(input.value),
      uint32LE(RBF_SEQUENCE),
      doubleSha256(concatBytes(outputs.map(serializeOutput))),
      uint32LE(TX_LOCKTIME),
      uint32LE(SIGHASH_ALL),
    ])
  );

const serializeTransaction = (
  inputs: SigningInput[],
  outputs: SerializedOutput[],
  witnesses?: Uint8Array[][]
): Uint8Array =>
  concatBytes([
    uint32LE(TX_VERSION),
    ...(witnesses ? [Uint8Array.of(0x00, 0x01)] : []),
    varInt(inputs.length),
    ...inputs.map(serializeInput),
    varInt(outputs.length),
    ...outputs.map(serializeOutput),
    ...(witnesses ?? []).map(serializeWitness),
    uint32LE(TX_LOCKTIME),
  ]);

const serializeInput = (input: SigningInput): Uint8Array =>
  concatBytes([serializeOutpoint(input), varSlice(input.scriptSig), uint32LE(RBF_SEQUENCE)]);

const serializeOutpoint = ({ txid, vout }: Pick<BitcoinUtxo, 'txid' | 'vout'>): Uint8Array =>
  concatBytes([reverseBytes(hexToBytes(txid)), uint32LE(vout)]);

const serializeOutput = ({ script, value }: SerializedOutput): Uint8Array => concatBytes([uint64LE(value), varSlice(script)]);

const serializeWitness = (witness: Uint8Array[]): Uint8Array =>
  concatBytes([varInt(witness.length), ...witness.map(varSlice)]);

const getP2wpkhOutputScript = (publicKey: Uint8Array): Uint8Array =>
  concatBytes([Uint8Array.of(0x00, 0x14), ripemd160(sha256(publicKey))]);

const getP2wpkhScriptCode = (publicKey: Uint8Array): Uint8Array =>
  concatBytes([Uint8Array.of(0x76, 0xa9, 0x14), ripemd160(sha256(publicKey)), Uint8Array.of(0x88, 0xac)]);

const encodeDERSignature = (signature: Uint8Array): Uint8Array => {
  if (signature.length !== 64) throw new BitcoinTransactionError('invalid_signature');

  const r = encodeDERInteger(signature.slice(0, 32));
  const s = encodeDERInteger(signature.slice(32, 64));

  return concatBytes([Uint8Array.of(0x30, r.length + s.length), r, s]);
};

const encodeDERInteger = (bytes: Uint8Array): Uint8Array => {
  let offset = 0;

  while (offset < bytes.length - 1 && bytes[offset] === 0) offset += 1;

  const normalized = bytes.slice(offset);

  return normalized[0] & 0x80
    ? concatBytes([Uint8Array.of(0x02, normalized.length + 1, 0x00), normalized])
    : concatBytes([Uint8Array.of(0x02, normalized.length), normalized]);
};

const doubleSha256 = (value: Uint8Array): Uint8Array => sha256(sha256(value));

const varSlice = (value: Uint8Array): Uint8Array => concatBytes([varInt(value.length), value]);

const varInt = (value: number): Uint8Array => {
  if (!Number.isSafeInteger(value) || value < 0) throw new BitcoinTransactionError('invalid_varint');
  if (value < 0xfd) return Uint8Array.of(value);
  if (value <= 0xffff) return concatBytes([Uint8Array.of(0xfd), uint16LE(value)]);
  if (value <= 0xffffffff) return concatBytes([Uint8Array.of(0xfe), uint32LE(value)]);

  return concatBytes([Uint8Array.of(0xff), uint64LE(value)]);
};

const uint16LE = (value: number): Uint8Array => Uint8Array.of(value & 0xff, (value >>> 8) & 0xff);

const uint32LE = (value: number): Uint8Array =>
  Uint8Array.of(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);

const uint64LE = (value: number): Uint8Array => {
  let remaining = BigInt(value);
  const out = new Uint8Array(8);

  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }

  return out;
};

const concatBytes = (chunks: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;

  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }

  return out;
};

const reverseBytes = (value: Uint8Array): Uint8Array => Uint8Array.from(value).reverse();

const hexToBytes = (value: string): Uint8Array => {
  const bytes = new Uint8Array(value.length / 2);

  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }

  return bytes;
};

const bytesToHex = (value: Uint8Array): string =>
  Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('');

const sumValues = (items: Array<{ value: number }>): number => items.reduce((total, { value }) => total + value, 0);

const isSafeSatoshi = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2_100_000_000_000_000;
