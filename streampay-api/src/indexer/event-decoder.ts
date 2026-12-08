import { scValToNative, xdr } from '@stellar/stellar-sdk';
import type { RpcContractEvent } from '../stellar/rpc.service';

/**
 * Binding for the events emitted by the `stream` Soroban contract (streampay-contracts).
 *
 * Contract event shape:
 *   topics = [Symbol("stream"), Symbol(<action>)]
 *   data   = struct map carrying the payload described below
 *
 * | action      | data fields                                                                     |
 * | ----------- | ------------------------------------------------------------------------------- |
 * | `created`   | id (u32), employer (Address), receiver (Address), token (Address),              |
 * |             | deposit (i128), start (u64), cliff (u64), end (u64)                             |
 * | `topped_up` | id (u32), deposit (i128 — the new ABSOLUTE deposit)                              |
 * | `withdrawn` | id (u32), to (Address), withdrawn (i128 — the new ABSOLUTE cumulative withdrawn) |
 * | `cancelled` | id (u32), refunded (i128 — the ABSOLUTE refunded amount), cancelled_at (u64, opt)|
 *
 * The events carry absolute totals, so re-applying an event is idempotent — that is
 * what makes "store each event once" and safe restarts possible. To stay compatible
 * with a delta-style contract, the alternate keys `amount` (in place of `deposit` /
 * `withdrawn` / `refunded`) and `timestamp` (in place of `cancelled_at`) are also
 * accepted; when only a delta is present the payload is flagged with `delta: true`
 * and `IndexerService` accumulates it instead of assigning it.
 */

export type StreamEventType = 'created' | 'topped_up' | 'withdrawn' | 'cancelled';

export interface DecodedStreamEvent {
  /** Stellar RPC event id — the primary key of the `StreamEvent` row. */
  id: string;
  streamId: string;
  type: StreamEventType;
  ledger: number;
  ledgerClosedAt: Date;
  txHash: string;
  txIndex: number;
  eventIndex: number;
  /** Plain JSON (bigints already converted to decimal strings). */
  payload: {
    streamId: string;
    employer?: string;
    receiver?: string;
    token?: string;
    to?: string;
    deposit?: string;
    withdrawn?: string;
    refunded?: string;
    start?: number;
    cliff?: number;
    end?: number;
    cancelledAt?: number;
    /** true when the amount is a delta that must be accumulated, not assigned. */
    delta?: boolean;
  };
}

const STREAM_SYMBOL = 'stream';

const EVENT_TYPES: readonly StreamEventType[] = ['created', 'topped_up', 'withdrawn', 'cancelled'];

function isStreamEventType(value: string | null): value is StreamEventType {
  return value !== null && (EVENT_TYPES as readonly string[]).includes(value);
}

/** `scValToNative` on a value we cannot decode; never throws, returns undefined. */
function nativeValue(scv: xdr.ScVal): unknown {
  try {
    return scValToNative(scv);
  } catch {
    return undefined;
  }
}

function symbolName(scv: xdr.ScVal | undefined): string | null {
  if (scv === undefined) return null;
  const native = nativeValue(scv);
  return typeof native === 'string' ? native : null;
}

/** Accepts bigint/string/number and returns a decimal string. */
function toDecimalString(value: unknown): string | undefined {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value).toString() : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return /^[+-]?\d+$/.test(trimmed) ? trimmed : undefined;
  }
  return undefined;
}

/** Accepts bigint/number/string and returns unix seconds. */
function toUnixSeconds(value: unknown): number | undefined {
  if (typeof value === 'bigint') {
    const asNumber = Number(value);
    return Number.isFinite(asNumber) ? Math.trunc(asNumber) : undefined;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return /^-?\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : undefined;
  }
  return undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Normalises the native result of an ScMap to a string-keyed record. */
function toRecord(value: unknown): Record<string, unknown> {
  if (value instanceof Map) {
    const record: Record<string, unknown> = {};
    for (const [key, entry] of value.entries()) {
      record[String(key)] = entry;
    }
    return record;
  }
  if (value !== null && typeof value === 'object') {
    return value as Record<string, unknown>;
  }
  return {};
}

/** Reads an absolute amount, falling back to the delta-style `amount` key. */
function amountField(
  record: Record<string, unknown>,
  absoluteKey: string,
): { value?: string; delta: boolean } {
  const absolute = toDecimalString(record[absoluteKey]);
  if (absolute !== undefined) return { value: absolute, delta: false };

  const delta = toDecimalString(record.amount);
  if (delta !== undefined) return { value: delta, delta: true };

  return { delta: false };
}

/**
 * The RPC returns `transactionIndex` / `operationIndex` per event, but the
 * `@stellar/stellar-sdk` type for an event omits them; read them defensively.
 */
function eventOrder(event: RpcContractEvent, key: 'transactionIndex' | 'operationIndex'): number {
  const value = (event as RpcContractEvent & Record<string, unknown>)[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Returns the two symbol topics (or nulls) without needing a full event. */
export function decodeEventTopics(topic: xdr.ScVal[]): {
  contract: string | null;
  action: string | null;
} {
  const topics = Array.isArray(topic) ? topic : [];
  return { contract: symbolName(topics[0]), action: symbolName(topics[1]) };
}

/**
 * Turns one RPC contract event into a decoded stream event, or `null` when it is not
 * a well-formed stream event. Never throws: undecodable values are dropped so the
 * poller keeps running.
 */
export function decodeStreamEvent(event: RpcContractEvent): DecodedStreamEvent | null {
  if (event.inSuccessfulContractCall === false) return null;

  const { contract, action } = decodeEventTopics(event.topic);
  if (contract !== STREAM_SYMBOL) return null;
  if (!isStreamEventType(action)) return null;

  const record = toRecord(nativeValue(event.value));
  const streamId = toDecimalString(record.id);
  if (streamId === undefined) return null;

  const payload: DecodedStreamEvent['payload'] = { streamId };

  switch (action) {
    case 'created': {
      payload.employer = asString(record.employer);
      payload.receiver = asString(record.receiver);
      payload.token = asString(record.token);
      payload.deposit = toDecimalString(record.deposit) ?? toDecimalString(record.amount);
      payload.start = toUnixSeconds(record.start);
      payload.cliff = toUnixSeconds(record.cliff);
      payload.end = toUnixSeconds(record.end);
      break;
    }
    case 'topped_up': {
      const deposit = amountField(record, 'deposit');
      payload.deposit = deposit.value;
      if (deposit.delta) payload.delta = true;
      break;
    }
    case 'withdrawn': {
      const withdrawn = amountField(record, 'withdrawn');
      payload.to = asString(record.to);
      payload.withdrawn = withdrawn.value;
      if (withdrawn.delta) payload.delta = true;
      break;
    }
    case 'cancelled': {
      const refunded = amountField(record, 'refunded');
      payload.refunded = refunded.value;
      if (refunded.delta) payload.delta = true;
      payload.cancelledAt = toUnixSeconds(record.cancelled_at) ?? toUnixSeconds(record.timestamp);
      break;
    }
  }

  return {
    id: event.id,
    streamId,
    type: action,
    ledger: event.ledger,
    ledgerClosedAt: new Date(event.ledgerClosedAt),
    txHash: event.txHash,
    txIndex: eventOrder(event, 'transactionIndex'),
    eventIndex: eventOrder(event, 'operationIndex'),
    payload,
  };
}
