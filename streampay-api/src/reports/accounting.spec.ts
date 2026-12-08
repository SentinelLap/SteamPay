import { describe, expect, it } from 'vitest';
import {
  AccountingRow,
  AccountingStreamInput,
  bucketFor,
  computeAccounting,
  periodBuckets,
  toCsv,
} from './accounting';

/** Unix seconds for a UTC timestamp; `month` is 1-based for readability. */
function utc(year: number, month: number, day: number, hour = 0): number {
  return Math.floor(Date.UTC(year, month - 1, day, hour) / 1000);
}

function makeStream(overrides: Partial<AccountingStreamInput>): AccountingStreamInput {
  return {
    id: '1',
    employer: 'GEMP',
    receiver: 'GREC',
    token: 'CTOK',
    deposit: '0',
    withdrawn: '0',
    refunded: '0',
    startTime: 0,
    cliffTime: 0,
    endTime: 0,
    cancelled: false,
    cancelledAt: null,
    events: [],
    ...overrides,
  };
}

describe('periodBuckets', () => {
  it('aligns day buckets to UTC midnight and excludes a bucket starting at `to`', () => {
    const from = utc(2026, 3, 4);
    const to = utc(2026, 3, 7);
    const buckets = periodBuckets(from, to, 'day');

    expect(buckets.map((b) => b.label)).toEqual(['2026-03-04', '2026-03-05', '2026-03-06']);
    expect(buckets[0]).toEqual({ start: from, end: from + 86_400, label: '2026-03-04' });
  });

  it('keeps a single bucket when the range falls inside one day', () => {
    const buckets = periodBuckets(utc(2026, 3, 4, 10), utc(2026, 3, 4, 20), 'day');
    expect(buckets).toEqual([{ start: utc(2026, 3, 4), end: utc(2026, 3, 5), label: '2026-03-04' }]);
  });

  it('aligns week buckets to Monday and labels ISO weeks', () => {
    const buckets = periodBuckets(utc(2026, 3, 4), utc(2026, 3, 20), 'week');

    expect(buckets.map((b) => b.label)).toEqual(['2026-W10', '2026-W11', '2026-W12']);
    // 2026-03-04 is a Wednesday; its ISO week starts on Monday 2026-03-02.
    expect(buckets[0].start).toBe(utc(2026, 3, 2));
    expect(buckets[0].end).toBe(utc(2026, 3, 9));
  });

  it('aligns month buckets to the 1st and stops at the `to`-boundary bucket', () => {
    const buckets = periodBuckets(utc(2025, 12, 15), utc(2026, 4, 1), 'month');

    expect(buckets.map((b) => b.label)).toEqual(['2025-12', '2026-01', '2026-02', '2026-03']);
    expect(buckets[3]).toEqual({ start: utc(2026, 3, 1), end: utc(2026, 4, 1), label: '2026-03' });
  });

  it('produces nothing for an empty or reversed range', () => {
    expect(periodBuckets(utc(2026, 3, 4), utc(2026, 3, 4), 'day')).toEqual([]);
    expect(periodBuckets(utc(2026, 3, 5), utc(2026, 3, 4), 'day')).toEqual([]);
  });
});

describe('bucketFor', () => {
  it('finds the bucket containing a timestamp, treating the end as exclusive', () => {
    const buckets = periodBuckets(utc(2026, 3, 4), utc(2026, 3, 7), 'day');
    expect(bucketFor(buckets, utc(2026, 3, 5, 12))?.label).toBe('2026-03-05');
    expect(bucketFor(buckets, utc(2026, 3, 5))?.label).toBe('2026-03-05');
    expect(bucketFor(buckets, utc(2026, 3, 7))).toBeUndefined();
  });
});

describe('computeAccounting — cash movement', () => {
  it('attributes deposited/withdrawn/refunded deltas to the event bucket', () => {
    const from = utc(2026, 3, 4);
    const to = utc(2026, 3, 8);
    const input = makeStream({
      deposit: '0',
      cancelled: true,
      cancelledAt: to,
      startTime: from,
      cliffTime: from,
      endTime: to,
      events: [
        { type: 'created', ledger: 1, eventIndex: 0, closedAt: utc(2026, 3, 4, 10), payload: { deposit: '1000000' } },
        { type: 'topped_up', ledger: 2, eventIndex: 0, closedAt: utc(2026, 3, 5, 10), payload: { amount: '500000' } },
        { type: 'withdrawn', ledger: 3, eventIndex: 0, closedAt: utc(2026, 3, 6, 10), payload: { withdrawn: '200000' } },
        { type: 'cancelled', ledger: 4, eventIndex: 0, closedAt: utc(2026, 3, 7, 10), payload: { refunded: '600000' } },
      ],
    });

    const { rows, totals } = computeAccounting([input], from, to, 'day');

    expect(
      rows.map((row) => ({
        period: row.period,
        deposited: row.deposited,
        streamed: row.streamed,
        withdrawn: row.withdrawn,
        refunded: row.refunded,
      })),
    ).toEqual([
      { period: '2026-03-04', deposited: '1000000', streamed: '0', withdrawn: '0', refunded: '0' },
      { period: '2026-03-05', deposited: '500000', streamed: '0', withdrawn: '0', refunded: '0' },
      { period: '2026-03-06', deposited: '0', streamed: '0', withdrawn: '200000', refunded: '0' },
      { period: '2026-03-07', deposited: '0', streamed: '0', withdrawn: '0', refunded: '600000' },
    ]);
    expect(totals).toEqual({
      deposited: '1500000',
      streamed: '0',
      withdrawn: '200000',
      refunded: '600000',
    });
  });

  it('reads an absolute deposited total from a topped_up event', () => {
    const from = utc(2026, 3, 4);
    const to = utc(2026, 3, 8);
    const input = makeStream({
      events: [
        { type: 'created', ledger: 1, eventIndex: 0, closedAt: utc(2026, 3, 4, 10), payload: { deposit: '1000000' } },
        { type: 'topped_up', ledger: 2, eventIndex: 0, closedAt: utc(2026, 3, 5, 10), payload: { deposit: '1600000' } },
      ],
    });

    const { rows } = computeAccounting([input], from, to, 'day');
    expect(rows.map((row) => [row.period, row.deposited])).toEqual([
      ['2026-03-04', '1000000'],
      ['2026-03-05', '600000'],
    ]);
  });

  it('drops deltas outside [from, to] and negative deltas', () => {
    const from = utc(2026, 3, 4);
    const to = utc(2026, 3, 8);
    const input = makeStream({
      events: [
        // Before `from`: seeds the running total but is not attributed.
        { type: 'created', ledger: 1, eventIndex: 0, closedAt: utc(2026, 3, 1, 10), payload: { deposit: '1000000' } },
        // Absolute total goes down: the negative delta is dropped.
        { type: 'topped_up', ledger: 2, eventIndex: 0, closedAt: utc(2026, 3, 5, 10), payload: { deposit: '800000' } },
        // A delta relative to the last absolute total, inside the range.
        { type: 'topped_up', ledger: 3, eventIndex: 0, closedAt: utc(2026, 3, 6, 10), payload: { deposit: '1200000' } },
      ],
    });

    const { rows } = computeAccounting([input], from, to, 'day');
    expect(rows.map((row) => [row.period, row.deposited])).toEqual([['2026-03-06', '400000']]);
  });
});

describe('computeAccounting — accrual', () => {
  it('attributes accrue to a partially-elapsed bucket', () => {
    const input = makeStream({
      id: '2',
      deposit: '1000000',
      startTime: 0,
      cliffTime: 0,
      endTime: 100_000,
    });

    const { rows, totals } = computeAccounting([input], 100, 200, 'day');

    expect(rows).toEqual([
      {
        period: '1970-01-01',
        streamId: '2',
        employer: 'GEMP',
        receiver: 'GREC',
        token: 'CTOK',
        deposited: '0',
        streamed: '1000',
        withdrawn: '0',
        refunded: '0',
      },
    ]);
    expect(totals.streamed).toBe('1000');
  });

  it('spreads a linear stream across full buckets', () => {
    const from = utc(2026, 3, 4);
    const to = utc(2026, 3, 8); // 4 days
    const input = makeStream({
      id: '3',
      deposit: '1500000',
      startTime: from,
      cliffTime: from,
      endTime: to,
    });

    const { rows } = computeAccounting([input], from, to, 'day');
    expect(rows.map((row) => [row.period, row.streamed])).toEqual([
      ['2026-03-04', '375000'],
      ['2026-03-05', '375000'],
      ['2026-03-06', '375000'],
      ['2026-03-07', '375000'],
    ]);
  });

  it('caps accrual at the cancellation time', () => {
    const from = utc(2026, 3, 4);
    const to = utc(2026, 3, 8);
    const input = makeStream({
      id: '4',
      deposit: '1500000',
      startTime: from,
      cliffTime: from,
      endTime: to,
      cancelled: true,
      cancelledAt: utc(2026, 3, 5, 12), // half of the second day
    });

    const { rows } = computeAccounting([input], from, to, 'day');
    const streamed = rows.map((row) => [row.period, row.streamed]);
    expect(streamed[0]).toEqual(['2026-03-04', '375000']);
    // Half a day of the daily rate.
    expect(streamed[1]).toEqual(['2026-03-05', '187500']);
    expect(rows).toHaveLength(2);
  });
});

describe('computeAccounting — quiet streams', () => {
  it('emits no rows when a stream has no cash or accrual activity', () => {
    const input = makeStream({ id: '5', deposit: '0' });
    const { rows, totals } = computeAccounting([input], 100, 200, 'day');
    expect(rows).toEqual([]);
    expect(totals).toEqual({ deposited: '0', streamed: '0', withdrawn: '0', refunded: '0' });
  });

  it('orders rows by bucket then stream id', () => {
    const from = utc(2026, 3, 4);
    const to = utc(2026, 3, 6);
    const a = makeStream({ id: 'b-stream', deposit: '1000000', startTime: from, cliffTime: from, endTime: to });
    const b = makeStream({ id: 'a-stream', deposit: '1000000', startTime: from, cliffTime: from, endTime: to });

    const { rows } = computeAccounting([a, b], from, to, 'day');
    expect(rows.map((row) => [row.period, row.streamId])).toEqual([
      ['2026-03-04', 'a-stream'],
      ['2026-03-04', 'b-stream'],
      ['2026-03-05', 'a-stream'],
      ['2026-03-05', 'b-stream'],
    ]);
  });
});

describe('toCsv', () => {
  it('writes a header and one line per row with no trailing newline', () => {
    const rows: AccountingRow[] = [
      {
        period: '2026-03-04',
        streamId: '1',
        employer: 'GEMP',
        receiver: 'GREC',
        token: 'CTOK',
        deposited: '100',
        streamed: '50',
        withdrawn: '0',
        refunded: '0',
      },
    ];

    expect(toCsv(rows).split('\n')).toEqual([
      'period,streamId,employer,receiver,token,deposited,streamed,withdrawn,refunded',
      '2026-03-04,1,GEMP,GREC,CTOK,100,50,0,0',
    ]);
  });

  it('quotes fields that contain a comma', () => {
    const rows: AccountingRow[] = [
      {
        period: '2026-03-04',
        streamId: '1',
        employer: 'G,EMP',
        receiver: 'GREC',
        token: 'CTOK',
        deposited: '100',
        streamed: '50',
        withdrawn: '0',
        refunded: '0',
      },
    ];

    expect(toCsv(rows).split('\n')[1]).toBe('2026-03-04,1,"G,EMP",GREC,CTOK,100,50,0,0');
  });

  it('returns only the header for an empty row set', () => {
    expect(toCsv([])).toBe('period,streamId,employer,receiver,token,deposited,streamed,withdrawn,refunded');
  });
});
