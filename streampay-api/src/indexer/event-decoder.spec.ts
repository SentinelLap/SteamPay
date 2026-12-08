/// <reference types="vitest/globals" />
import { Address, Keypair, nativeToScVal, StrKey, xdr } from '@stellar/stellar-sdk';
import type { RpcContractEvent } from '../stellar/rpc.service';
import { decodeEventTopics, decodeStreamEvent } from './event-decoder';

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32));
const EMPLOYER = Keypair.random().publicKey();
const RECEIVER = Keypair.random().publicKey();

function symbol(value: string): xdr.ScVal {
  return xdr.ScVal.scvSymbol(value);
}

function address(value: string): xdr.ScVal {
  return new Address(value).toScVal();
}

function dataMap(entries: Array<[string, xdr.ScVal]>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    entries.map(([key, val]) => new xdr.ScMapEntry({ key: symbol(key), val })),
  );
}

function fakeEvent(overrides: {
  topics: xdr.ScVal[];
  value: xdr.ScVal;
  inSuccessfulContractCall?: boolean;
  id?: string;
  ledger?: number;
  ledgerClosedAt?: string;
  transactionIndex?: number;
  operationIndex?: number;
}): RpcContractEvent {
  return {
    type: 'contract',
    ledger: overrides.ledger ?? 1234,
    ledgerClosedAt: overrides.ledgerClosedAt ?? '2024-05-01T00:00:00Z',
    contractId: CONTRACT_ID,
    id: overrides.id ?? '0000001234-0000000001',
    pagingToken: '1234-1',
    inSuccessfulContractCall: overrides.inSuccessfulContractCall ?? true,
    txHash: 'deadbeef',
    transactionIndex: overrides.transactionIndex ?? 1,
    operationIndex: overrides.operationIndex ?? 2,
    topic: overrides.topics,
    value: overrides.value,
  } as unknown as RpcContractEvent;
}

const STREAM_TOPIC = symbol('stream');

describe('decodeStreamEvent', () => {
  it('decodes a created event with bigints as decimal strings and timestamps as numbers', () => {
    const decoded = decodeStreamEvent(
      fakeEvent({
        topics: [STREAM_TOPIC, symbol('created')],
        value: dataMap([
          ['id', nativeToScVal(7, { type: 'u32' })],
          ['employer', address(EMPLOYER)],
          ['receiver', address(RECEIVER)],
          ['token', address(CONTRACT_ID)],
          ['deposit', nativeToScVal(1_000_000n, { type: 'i128' })],
          ['start', nativeToScVal(1_700_000_000n, { type: 'u64' })],
          ['cliff', nativeToScVal(1_700_000_100n, { type: 'u64' })],
          ['end', nativeToScVal(1_800_000_000n, { type: 'u64' })],
        ]),
      }),
    );

    expect(decoded).not.toBeNull();
    expect(decoded!.id).toBe('0000001234-0000000001');
    expect(decoded!.streamId).toBe('7');
    expect(decoded!.type).toBe('created');
    expect(decoded!.ledger).toBe(1234);
    expect(decoded!.ledgerClosedAt).toEqual(new Date('2024-05-01T00:00:00Z'));
    expect(decoded!.txIndex).toBe(1);
    expect(decoded!.eventIndex).toBe(2);
    expect(decoded!.payload).toMatchObject({
      streamId: '7',
      employer: EMPLOYER,
      receiver: RECEIVER,
      token: CONTRACT_ID,
      deposit: '1000000',
      start: 1_700_000_000,
      cliff: 1_700_000_100,
      end: 1_800_000_000,
    });
    expect(typeof decoded!.payload.start).toBe('number');
  });

  it('decodes a withdrawn event', () => {
    const decoded = decodeStreamEvent(
      fakeEvent({
        topics: [STREAM_TOPIC, symbol('withdrawn')],
        value: dataMap([
          ['id', nativeToScVal(7, { type: 'u32' })],
          ['to', address(RECEIVER)],
          ['withdrawn', nativeToScVal(500_000n, { type: 'i128' })],
        ]),
      }),
    );

    expect(decoded).not.toBeNull();
    expect(decoded!.streamId).toBe('7');
    expect(decoded!.type).toBe('withdrawn');
    expect(decoded!.payload.to).toBe(RECEIVER);
    expect(decoded!.payload.withdrawn).toBe('500000');
    expect(decoded!.payload.delta).toBeUndefined();
  });

  it('flags a delta when the contract uses the alternate amount key', () => {
    const decoded = decodeStreamEvent(
      fakeEvent({
        topics: [STREAM_TOPIC, symbol('topped_up')],
        value: dataMap([
          ['id', nativeToScVal(7, { type: 'u32' })],
          ['amount', nativeToScVal(250_000n, { type: 'i128' })],
        ]),
      }),
    );

    expect(decoded).not.toBeNull();
    expect(decoded!.payload.deposit).toBe('250000');
    expect(decoded!.payload.delta).toBe(true);
  });

  it('returns null when the first topic is not the stream symbol', () => {
    const decoded = decodeStreamEvent(
      fakeEvent({ topics: [symbol('other'), symbol('created')], value: dataMap([]) }),
    );
    expect(decoded).toBeNull();
  });

  it('returns null for an unknown action', () => {
    const decoded = decodeStreamEvent(
      fakeEvent({ topics: [STREAM_TOPIC, symbol('exploded')], value: dataMap([]) }),
    );
    expect(decoded).toBeNull();
  });

  it('returns null when the contract call did not succeed', () => {
    const decoded = decodeStreamEvent(
      fakeEvent({
        topics: [STREAM_TOPIC, symbol('created')],
        value: dataMap([['id', nativeToScVal(7, { type: 'u32' })]]),
        inSuccessfulContractCall: false,
      }),
    );
    expect(decoded).toBeNull();
  });

  it('returns null instead of throwing on a malformed value', () => {
    const malformed = (): RpcContractEvent =>
      fakeEvent({ topics: [STREAM_TOPIC, symbol('created')], value: xdr.ScVal.scvSymbol('nope') });

    expect(() => decodeStreamEvent(malformed())).not.toThrow();
    expect(decodeStreamEvent(malformed())).toBeNull();
  });
});

describe('decodeEventTopics', () => {
  it('returns the symbol names of the two topics', () => {
    expect(decodeEventTopics([symbol('stream'), symbol('topped_up')])).toEqual({
      contract: 'stream',
      action: 'topped_up',
    });
  });

  it('returns nulls when topics cannot be decoded', () => {
    expect(decodeEventTopics([])).toEqual({ contract: null, action: null });
  });
});
