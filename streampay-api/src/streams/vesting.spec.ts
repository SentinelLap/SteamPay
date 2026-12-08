import { describe, expect, it } from 'vitest';
import {
  monthlyBurnRate,
  refundableAt,
  streamedAt,
  streamedBetween,
  summarizeStream,
  toVestingParams,
  withdrawableAt,
  type VestingParams,
} from './vesting';

/** A no-cliff, linear stream: `deposit` spread evenly across `duration` seconds. */
function linear(deposit: bigint, startTime: number, endTime: number): VestingParams {
  return {
    deposit,
    withdrawn: 0n,
    refunded: 0n,
    startTime,
    cliffTime: startTime,
    endTime,
    cancelled: false,
    cancelledAt: null,
  };
}

describe('toVestingParams', () => {
  it('parses decimal strings into bigints and keeps the schedule', () => {
    const params = toVestingParams({
      deposit: '15000000',
      withdrawn: '2500000',
      refunded: '0',
      startTime: 100,
      cliffTime: 200,
      endTime: 1000,
      cancelled: false,
      cancelledAt: null,
    });

    expect(params).toEqual({
      deposit: 15000000n,
      withdrawn: 2500000n,
      refunded: 0n,
      startTime: 100,
      cliffTime: 200,
      endTime: 1000,
      cancelled: false,
      cancelledAt: null,
    });
  });
});

describe('streamedAt', () => {
  it('accrues linearly between start and end', () => {
    const params = linear(1000n, 0, 100);
    expect(streamedAt(params, 0)).toBe(0n);
    expect(streamedAt(params, 25)).toBe(250n);
    expect(streamedAt(params, 50)).toBe(500n);
    expect(streamedAt(params, 99)).toBe(990n);
  });

  it('returns nothing at or before the start', () => {
    const params = linear(1000n, 500, 1000);
    expect(streamedAt(params, 400)).toBe(0n);
    expect(streamedAt(params, 499)).toBe(0n);
    expect(streamedAt(params, 500)).toBe(0n);
  });

  it('caps at the deposit at and after the end', () => {
    const params = linear(1000n, 0, 100);
    expect(streamedAt(params, 100)).toBe(1000n);
    expect(streamedAt(params, 1000)).toBe(1000n);
  });

  it('gates the first claim behind the cliff then vests linearly from start', () => {
    const params: VestingParams = {
      ...linear(1000n, 0, 100),
      cliffTime: 60,
    };
    expect(streamedAt(params, 59)).toBe(0n);
    // At the cliff a full 60% is suddenly available (linear from start, not from cliff).
    expect(streamedAt(params, 60)).toBe(600n);
    expect(streamedAt(params, 80)).toBe(800n);
  });

  it('floors integer division', () => {
    const params = linear(100n, 0, 3);
    expect(streamedAt(params, 1)).toBe(33n);
    expect(streamedAt(params, 2)).toBe(66n);
    expect(streamedAt(params, 3)).toBe(100n);
  });

  it('treats a non-positive duration as fully vested at the start', () => {
    const zero: VestingParams = {
      ...linear(1000n, 100, 100),
    };
    expect(streamedAt(zero, 99)).toBe(0n);
    expect(streamedAt(zero, 100)).toBe(1000n);

    const reversed: VestingParams = linear(1000n, 200, 100);
    expect(streamedAt(reversed, 150)).toBe(0n);
    expect(streamedAt(reversed, 200)).toBe(1000n);
  });

  it('caps accrual at cancelledAt once cancelled', () => {
    const params: VestingParams = {
      ...linear(1000n, 0, 100),
      cancelled: true,
      cancelledAt: 40,
    };
    expect(streamedAt(params, 40)).toBe(400n);
    expect(streamedAt(params, 60)).toBe(400n);
    expect(streamedAt(params, 100)).toBe(400n);
  });

  it('honours a cancellation before the cliff', () => {
    const params: VestingParams = {
      ...linear(1000n, 0, 100),
      cliffTime: 60,
      cancelled: true,
      cancelledAt: 30,
    };
    expect(streamedAt(params, 100)).toBe(0n);
  });
});

describe('withdrawableAt', () => {
  it('is the vested amount minus what was already withdrawn', () => {
    const params: VestingParams = { ...linear(1000n, 0, 100), withdrawn: 200n };
    expect(withdrawableAt(params, 50)).toBe(300n);
  });

  it('never goes negative', () => {
    const params: VestingParams = { ...linear(1000n, 0, 100), withdrawn: 1000n };
    expect(withdrawableAt(params, 50)).toBe(0n);
    expect(withdrawableAt(params, 0)).toBe(0n);
  });
});

describe('streamedBetween', () => {
  it('splits a period into the accrual that happened inside it', () => {
    const params = linear(1000n, 0, 100);
    expect(streamedBetween(params, 25, 75)).toBe(500n);
    expect(streamedBetween(params, 0, 50)).toBe(500n);
    expect(streamedBetween(params, 90, 200)).toBe(100n);
  });

  it('is zero for empty or reversed intervals', () => {
    const params = linear(1000n, 0, 100);
    expect(streamedBetween(params, 50, 50)).toBe(0n);
    expect(streamedBetween(params, 75, 25)).toBe(0n);
  });

  it('never yields a negative amount even across a cancellation', () => {
    const params: VestingParams = {
      ...linear(1000n, 0, 100),
      cancelled: true,
      cancelledAt: 40,
    };
    expect(streamedBetween(params, 0, 100)).toBe(400n);
    expect(streamedBetween(params, 50, 100)).toBe(0n);
  });
});

describe('refundableAt', () => {
  it('is zero while the stream is not cancelled', () => {
    expect(refundableAt(linear(1000n, 0, 100), 50)).toBe(0n);
  });

  it('returns the unvested deposit for a cancelled stream', () => {
    const params: VestingParams = {
      ...linear(1000n, 0, 100),
      cancelled: true,
      cancelledAt: 40,
    };
    expect(refundableAt(params, 40)).toBe(600n);
    expect(refundableAt(params, 200)).toBe(600n);
  });

  it('is zero once the whole deposit has vested', () => {
    const params: VestingParams = {
      ...linear(1000n, 0, 100),
      cancelled: true,
      cancelledAt: 100,
    };
    expect(refundableAt(params, 100)).toBe(0n);
  });
});

describe('monthlyBurnRate', () => {
  it('spreads a one-year (12 x 30-day month) deposit evenly', () => {
    const year = Number(2592000n) * 12; // 31104000 seconds
    const params = linear(12_000_000n, 0, year);
    expect(monthlyBurnRate(params, 0)).toBe('1000000');
    expect(monthlyBurnRate(params, year / 2)).toBe('1000000');
  });

  it('floors the per-month amount', () => {
    // 1_000_000 base units over 11 thirty-day months.
    const params = linear(1_000_000n, 0, Number(2592000n) * 11);
    expect(monthlyBurnRate(params, 0)).toBe('90909');
  });

  it('is zero at or after the end', () => {
    const params = linear(1000n, 0, 100);
    expect(monthlyBurnRate(params, 100)).toBe('0');
    expect(monthlyBurnRate(params, 1000)).toBe('0');
  });

  it('is zero for a cancelled stream', () => {
    const params: VestingParams = {
      ...linear(1000n, 0, 100),
      cancelled: true,
      cancelledAt: 50,
    };
    expect(monthlyBurnRate(params, 40)).toBe('0');
  });

  it('is zero for a non-positive duration', () => {
    expect(monthlyBurnRate(linear(1000n, 100, 100), 99)).toBe('0');
  });
});

describe('summarizeStream', () => {
  it('mirrors the four API numbers as decimal strings', () => {
    const params: VestingParams = {
      ...linear(1000n, 0, 100),
      withdrawn: 250n,
      refunded: 100n,
      cancelled: true,
      cancelledAt: 60,
    };

    expect(summarizeStream(params, 60)).toEqual({
      deposit: '1000',
      streamed: '600',
      withdrawn: '250',
      withdrawable: '350',
      refunded: '100',
      refundable: '400',
    });
  });
});
