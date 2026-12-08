/**
 * Pure accounting math for the per-stream, per-period export. Cash movements
 * (`deposited`, `withdrawn`, `refunded`) come from the stream's events; accrual
 * (`streamed`) is recomputed from the vesting schedule. No DI, no Prisma.
 */

import { streamedBetween, toVestingParams } from '../streams/vesting';

export type Granularity = 'day' | 'week' | 'month';

/** A half-open `[start, end)` period in unix seconds, with a human label. */
export interface AccountingBucket {
  start: number;
  end: number;
  label: string;
}

export interface AccountingStreamInput {
  id: string;
  employer: string;
  receiver: string;
  token: string;
  deposit: string;
  withdrawn: string;
  refunded: string;
  startTime: number;
  cliffTime: number;
  endTime: number;
  cancelled: boolean;
  cancelledAt: number | null;
  /** Events ordered chronologically (ledger asc, eventIndex asc). */
  events: Array<{
    type: string;
    ledger: number;
    eventIndex: number;
    closedAt: number;
    payload: Record<string, unknown>;
  }>;
}

export interface AccountingRow {
  period: string;
  streamId: string;
  employer: string;
  receiver: string;
  token: string;
  deposited: string;
  streamed: string;
  withdrawn: string;
  refunded: string;
}

export type AccountingTotals = Omit<
  AccountingRow,
  'period' | 'streamId' | 'employer' | 'receiver' | 'token'
>;

const DAY_SECONDS = 86_400;
const WEEK_SECONDS = 7 * DAY_SECONDS;
// 1970-01-01 was a Thursday; Monday-aligned days are at `dayIndex % 7 === 4`.
const EPOCH_WEEKDAY_OFFSET = 4;

interface BucketActivity {
  deposited: bigint;
  streamed: bigint;
  withdrawn: bigint;
  refunded: bigint;
}

type ActivityField = keyof BucketActivity;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function floorDay(seconds: number): number {
  return Math.floor(seconds / DAY_SECONDS) * DAY_SECONDS;
}

function floorWeek(seconds: number): number {
  const dayIndex = Math.floor(seconds / DAY_SECONDS);
  const offset = (((dayIndex - EPOCH_WEEKDAY_OFFSET) % 7) + 7) % 7;
  return (dayIndex - offset) * DAY_SECONDS;
}

function floorMonth(seconds: number): number {
  const date = new Date(seconds * 1000);
  return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000);
}

function floorToBucket(seconds: number, granularity: Granularity): number {
  if (granularity === 'day') return floorDay(seconds);
  if (granularity === 'week') return floorWeek(seconds);
  return floorMonth(seconds);
}

function nextBoundary(start: number, granularity: Granularity): number {
  if (granularity === 'day') return start + DAY_SECONDS;
  if (granularity === 'week') return start + WEEK_SECONDS;
  const date = new Date(start * 1000);
  return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 1000);
}

function dayLabel(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function monthLabel(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}`;
}

/** ISO-8601 week label (`YYYY-Www`), derived from the Thursday of the week. */
function weekLabel(date: Date): string {
  const thursday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = thursday.getUTCDay() || 7;
  thursday.setUTCDate(thursday.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((thursday.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${thursday.getUTCFullYear()}-W${pad(week)}`;
}

function labelFor(start: number, granularity: Granularity): string {
  const date = new Date(start * 1000);
  if (granularity === 'day') return dayLabel(date);
  if (granularity === 'week') return weekLabel(date);
  return monthLabel(date);
}

/** Aligns the start of a period to UTC day / Monday / 1st-of-month boundaries. */
export function periodBuckets(from: number, to: number, granularity: Granularity): AccountingBucket[] {
  const buckets: AccountingBucket[] = [];
  if (to <= from) return buckets;

  let start = floorToBucket(from, granularity);
  while (start < to) {
    const end = nextBoundary(start, granularity);
    buckets.push({ start, end, label: labelFor(start, granularity) });
    start = end;
  }

  return buckets;
}

export function bucketFor(buckets: AccountingBucket[], atSeconds: number): AccountingBucket | undefined {
  return buckets.find((bucket) => atSeconds >= bucket.start && atSeconds < bucket.end);
}

function toBigInt(value: unknown): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? BigInt(Math.trunc(value)) : 0n;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? 0n : BigInt(trimmed);
  }
  return 0n;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function computeAccounting(
  inputs: AccountingStreamInput[],
  from: number,
  to: number,
  granularity: Granularity,
): { rows: AccountingRow[]; totals: AccountingTotals } {
  const buckets = periodBuckets(from, to, granularity);
  const activities = new Map<string, BucketActivity>();

  const keyOf = (bucketStart: number, streamId: string): string => `${bucketStart}:${streamId}`;
  const activityFor = (bucketStart: number, streamId: string): BucketActivity => {
    const key = keyOf(bucketStart, streamId);
    let activity = activities.get(key);
    if (!activity) {
      activity = { deposited: 0n, streamed: 0n, withdrawn: 0n, refunded: 0n };
      activities.set(key, activity);
    }
    return activity;
  };

  for (const input of inputs) {
    const params = toVestingParams(input);

    // Accrual: independent of the events, split across each bucket's overlap with [from, to].
    for (const bucket of buckets) {
      const overlapStart = Math.max(bucket.start, from);
      const overlapEnd = Math.min(bucket.end, to);
      const streamed = streamedBetween(params, overlapStart, overlapEnd);
      if (streamed > 0n) activityFor(bucket.start, input.id).streamed += streamed;
    }

    // Cash: walk the events chronologically, attributing each positive delta.
    const events = [...input.events].sort(
      (a, b) => a.ledger - b.ledger || a.eventIndex - b.eventIndex,
    );
    let depositTotal = 0n;
    let withdrawnTotal = 0n;
    let refundedTotal = 0n;

    const attribute = (field: ActivityField, delta: bigint, closedAt: number): void => {
      if (delta <= 0n) return;
      if (closedAt < from || closedAt > to) return;
      const bucket = bucketFor(buckets, closedAt);
      if (!bucket) return;
      activityFor(bucket.start, input.id)[field] += delta;
    };

    for (const event of events) {
      switch (event.type) {
        case 'created': {
          const next = toBigInt(event.payload.deposit);
          attribute('deposited', next - depositTotal, event.closedAt);
          depositTotal = next;
          break;
        }
        case 'topped_up': {
          const next =
            event.payload.deposit !== undefined
              ? toBigInt(event.payload.deposit)
              : depositTotal + toBigInt(event.payload.amount);
          attribute('deposited', next - depositTotal, event.closedAt);
          depositTotal = next;
          break;
        }
        case 'withdrawn': {
          const next =
            event.payload.withdrawn !== undefined
              ? toBigInt(event.payload.withdrawn)
              : withdrawnTotal + toBigInt(event.payload.amount);
          attribute('withdrawn', next - withdrawnTotal, event.closedAt);
          withdrawnTotal = next;
          break;
        }
        case 'cancelled': {
          const next = toBigInt(event.payload.refunded);
          attribute('refunded', next - refundedTotal, event.closedAt);
          refundedTotal = next;
          break;
        }
        default:
          break;
      }
    }
  }

  const ordered = [...inputs].sort((a, b) => compareStrings(a.id, b.id));
  const rows: AccountingRow[] = [];
  const totals = { deposited: 0n, streamed: 0n, withdrawn: 0n, refunded: 0n };

  for (const bucket of buckets) {
    for (const input of ordered) {
      const activity = activities.get(keyOf(bucket.start, input.id));
      if (!activity) continue;
      if (
        activity.deposited === 0n &&
        activity.streamed === 0n &&
        activity.withdrawn === 0n &&
        activity.refunded === 0n
      ) {
        continue;
      }

      rows.push({
        period: bucket.label,
        streamId: input.id,
        employer: input.employer,
        receiver: input.receiver,
        token: input.token,
        deposited: activity.deposited.toString(),
        streamed: activity.streamed.toString(),
        withdrawn: activity.withdrawn.toString(),
        refunded: activity.refunded.toString(),
      });

      totals.deposited += activity.deposited;
      totals.streamed += activity.streamed;
      totals.withdrawn += activity.withdrawn;
      totals.refunded += activity.refunded;
    }
  }

  return {
    rows,
    totals: {
      deposited: totals.deposited.toString(),
      streamed: totals.streamed.toString(),
      withdrawn: totals.withdrawn.toString(),
      refunded: totals.refunded.toString(),
    },
  };
}

const CSV_HEADER = 'period,streamId,employer,receiver,token,deposited,streamed,withdrawn,refunded';

function csvField(value: string): string {
  if (!value.includes(',')) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

export function toCsv(rows: AccountingRow[]): string {
  const lines = rows.map((row) =>
    [
      row.period,
      row.streamId,
      row.employer,
      row.receiver,
      row.token,
      row.deposited,
      row.streamed,
      row.withdrawn,
      row.refunded,
    ]
      .map(csvField)
      .join(','),
  );

  return [CSV_HEADER, ...lines].join('\n');
}
