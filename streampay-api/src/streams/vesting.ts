/**
 * A BigInt mirror of the stream contract's vesting math. Pure and dependency
 * free so it can run over Prisma rows without ever touching a database.
 *
 * All amounts are token base units. Chain timestamps are unix seconds.
 */

/** Seconds in a nominal 30-day month. */
const MONTH_SECONDS = 2_592_000n;

export interface VestingParams {
  deposit: bigint;
  withdrawn: bigint;
  refunded: bigint;
  startTime: number;
  cliffTime: number;
  endTime: number;
  cancelled: boolean;
  cancelledAt: number | null;
}

/** The subset of a `Stream` row the vesting math cares about. */
export interface VestingStreamInput {
  deposit: string;
  withdrawn: string;
  refunded: string;
  startTime: number;
  cliffTime: number;
  endTime: number;
  cancelled: boolean;
  cancelledAt: number | null;
}

export function toVestingParams(stream: VestingStreamInput): VestingParams {
  return {
    deposit: BigInt(stream.deposit),
    withdrawn: BigInt(stream.withdrawn),
    refunded: BigInt(stream.refunded),
    startTime: stream.startTime,
    cliffTime: stream.cliffTime,
    endTime: stream.endTime,
    cancelled: stream.cancelled,
    cancelledAt: stream.cancelledAt,
  };
}

/** A stream whose accrual ends either at its `endTime` or, once cancelled, at `cancelledAt`. */
function effectiveEnd(params: VestingParams): number {
  if (!params.cancelled) return params.endTime;
  const cap = params.cancelledAt ?? params.endTime;
  return Math.min(cap, params.endTime);
}

function maxBig(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

/** Total vested at `atSeconds`, capped by the stream and by a cancellation. */
export function streamedAt(params: VestingParams, atSeconds: number): bigint {
  const duration = params.endTime - params.startTime;

  // A degenerate (or reversed) schedule is treated as fully vested at its start.
  if (duration <= 0) {
    return atSeconds >= params.startTime ? params.deposit : 0n;
  }

  const v = Math.min(atSeconds, effectiveEnd(params));
  if (v <= params.startTime) return 0n;
  if (v < params.cliffTime) return 0n;
  if (v >= params.endTime) return params.deposit;

  return (params.deposit * BigInt(v - params.startTime)) / BigInt(duration);
}

/** How much the receiver can withdraw right now. */
export function withdrawableAt(params: VestingParams, atSeconds: number): bigint {
  return maxBig(0n, streamedAt(params, atSeconds) - params.withdrawn);
}

/** Accrual that happened strictly inside `[fromSeconds, toSeconds)`. */
export function streamedBetween(params: VestingParams, fromSeconds: number, toSeconds: number): bigint {
  if (toSeconds <= fromSeconds) return 0n;
  return maxBig(0n, streamedAt(params, toSeconds) - streamedAt(params, fromSeconds));
}

/** Amount the employer gets back if the stream were cancelled at `atSeconds`. */
export function refundableAt(params: VestingParams, atSeconds: number): bigint {
  if (!params.cancelled) return 0n;
  return maxBig(0n, params.deposit - streamedAt(params, atSeconds));
}

/** Base units accrued per 30-day month while the stream is active, as a decimal string. */
export function monthlyBurnRate(params: VestingParams, atSeconds: number): string {
  if (params.cancelled || atSeconds >= params.endTime) return '0';

  const duration = params.endTime - params.startTime;
  if (duration <= 0) return '0';

  return ((params.deposit * MONTH_SECONDS) / BigInt(duration)).toString();
}

/** Convenience: the same four numbers the API exposes for a stream. */
export function summarizeStream(
  params: VestingParams,
  atSeconds: number,
): {
  deposit: string;
  streamed: string;
  withdrawn: string;
  withdrawable: string;
  refunded: string;
  refundable: string;
} {
  return {
    deposit: params.deposit.toString(),
    streamed: streamedAt(params, atSeconds).toString(),
    withdrawn: params.withdrawn.toString(),
    withdrawable: withdrawableAt(params, atSeconds).toString(),
    refunded: params.refunded.toString(),
    refundable: refundableAt(params, atSeconds).toString(),
  };
}
