import { BadRequestException } from '@nestjs/common';

export const DEFAULT_TOKEN_DECIMALS = 7;

const DECIMAL_RE = /^[+-]?\d+(\.\d+)?$/;

/**
 * Parses a human amount ("1", "12.5") into token base units ("15000000").
 * Rejects more fractional digits than the token supports.
 */
export function toBaseUnits(amount: string | number, decimals = DEFAULT_TOKEN_DECIMALS): string {
  const raw = typeof amount === 'number' ? amount.toString() : amount.trim();
  if (!DECIMAL_RE.test(raw)) {
    throw new BadRequestException(`Invalid amount: "${amount}"`);
  }

  const negative = raw.startsWith('-');
  const unsigned = raw.replace(/^[+-]/, '');
  const [intPart, fracPart = ''] = unsigned.split('.');

  if (fracPart.length > decimals) {
    throw new BadRequestException(`Amount "${amount}" has more than ${decimals} decimal places`);
  }

  const padded = fracPart.padEnd(decimals, '0');
  const value = BigInt(intPart || '0') * 10n ** BigInt(decimals) + BigInt(padded === '' ? '0' : padded);
  return (negative ? -value : value).toString();
}

/** Formats token base units back into a human amount, trimming trailing zeros. */
export function fromBaseUnits(baseUnits: string | bigint, decimals = DEFAULT_TOKEN_DECIMALS): string {
  const value = typeof baseUnits === 'bigint' ? baseUnits : BigInt(baseUnits);
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(decimals + 1, '0');

  const intPart = digits.slice(0, digits.length - decimals);
  const fracPart = digits.slice(digits.length - decimals).replace(/0+$/, '');
  const formatted = fracPart.length > 0 ? `${intPart}.${fracPart}` : intPart;

  return negative ? `-${formatted}` : formatted;
}

/** Sums base-unit amounts held as strings. */
export function sumBaseUnits(values: Array<string | bigint>): string {
  return values.reduce<bigint>((total, value) => total + BigInt(value), 0n).toString();
}
