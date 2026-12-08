import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';

/**
 * Binding for the `stream` Soroban contract (streampay-contracts).
 *
 * Only `batch_create` is exercised by the API: it turns a chunk of CSV rows into a
 * single unsigned transaction that the employer's wallet signs. Single-stream
 * `create_stream`, `withdraw` and `cancel` are called by the web app directly.
 *
 * The argument encoding lives here and nowhere else, so it is the one place to touch
 * when the contract's interface changes.
 */
export const STREAM_CONTRACT_METHODS = {
  batchCreate: 'batch_create',
} as const;

/** One entry of the `Vec<StreamParams>` argument of `batch_create`. */
export interface StreamParamsInput {
  /** Payee address (G...). */
  receiver: string;
  /** Stellar Asset Contract id of the asset being streamed (C...). */
  token: string;
  /** Amount in token base units. */
  amount: string;
  /** Vesting window, unix seconds. */
  start: number;
  cliff: number;
  end: number;
}

function mapEntry(key: string, value: xdr.ScVal): xdr.ScMapEntry {
  return new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: value });
}

function addressScVal(address: string): xdr.ScVal {
  return new Address(address).toScVal();
}

function u64ScVal(value: number): xdr.ScVal {
  return nativeToScVal(BigInt(value), { type: 'u64' });
}

/** Encodes one `StreamParams` struct as an ScVal map. */
export function streamParamsToScVal(params: StreamParamsInput): xdr.ScVal {
  return xdr.ScVal.scvMap([
    mapEntry('receiver', addressScVal(params.receiver)),
    mapEntry('token', addressScVal(params.token)),
    mapEntry('amount', nativeToScVal(BigInt(params.amount), { type: 'i128' })),
    mapEntry('start', u64ScVal(params.start)),
    mapEntry('cliff', u64ScVal(params.cliff)),
    mapEntry('end', u64ScVal(params.end)),
  ]);
}
