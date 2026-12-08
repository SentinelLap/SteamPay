import { StrKey } from '@stellar/stellar-sdk';
import { parse } from 'csv-parse/sync';
import { DEFAULT_TOKEN_DECIMALS, toBaseUnits } from '../common/amounts';

/** One successfully parsed payroll row, amounts already in token base units. */
export interface ParsedPayrollRow {
  /** 1-based index among the data rows of the CSV (header/comments/blanks excluded). */
  rowIndex: number;
  wallet: string;
  /** Amount in token base units, as a decimal string. */
  amount: string;
  /** Unix seconds. */
  startTime: number;
  /** Unix seconds. Defaults to `startTime` when the column is empty. */
  cliffTime: number;
  /** Unix seconds. */
  endTime: number;
  name?: string;
  email?: string;
}

/** A row that could not be turned into a payroll row. */
export interface CsvRowError {
  /** Data row number, or `0` when the whole document could not be parsed. */
  row: number;
  message: string;
}

export interface ParsedPayrollCsv {
  rows: ParsedPayrollRow[];
  errors: CsvRowError[];
}

/**
 * Parses `wallet,amount,start,end[,cliff,name,email]` into base-unit rows.
 *
 * `#`-prefixed comment lines and blank lines are ignored, a leading `wallet`
 * header is detected and skipped, and every malformed row becomes an error
 * rather than an exception. The function never throws.
 */
export function parsePayrollCsv(input: string, options?: { decimals?: number }): ParsedPayrollCsv {
  const decimals = options?.decimals ?? DEFAULT_TOKEN_DECIMALS;
  const rows: ParsedPayrollRow[] = [];
  const errors: CsvRowError[] = [];
  const seen = new Set<string>();

  let records: string[][];
  try {
    records = parse(input ?? '', {
      trim: true,
      skip_empty_lines: true,
      relax_column_count: true,
      bom: true,
      columns: false,
    }) as string[][];
  } catch (error) {
    errors.push({ row: 0, message: `Could not parse CSV: ${(error as Error).message}` });
    return { rows, errors };
  }

  let dataRowIndex = 0;

  for (const record of records) {
    const cells = (Array.isArray(record) ? record : []).map((cell) =>
      cell === undefined || cell === null ? '' : String(cell).trim(),
    );

    // Skip blank lines and `#` comments (the first non-space char is the first cell, trimmed).
    if (cells.length === 0 || cells.every((cell) => cell === '')) continue;
    const first = cells[0] ?? '';
    if (first.startsWith('#')) continue;

    // Skip the header row of the first non-empty, non-comment row.
    if (dataRowIndex === 0 && first.toLowerCase() === 'wallet') continue;

    dataRowIndex += 1;
    const row = dataRowIndex;

    if (cells.length < 4) {
      errors.push({
        row,
        message: `Row ${row} must have at least 4 columns (wallet,amount,start,end)`,
      });
      continue;
    }

    const [wallet, amountRaw, startRaw, endRaw, cliffRaw, nameRaw, emailRaw] = cells;

    if (!StrKey.isValidEd25519PublicKey(wallet)) {
      errors.push({ row, message: `Row ${row} has an invalid wallet address: "${wallet}"` });
      continue;
    }

    if (seen.has(wallet)) {
      errors.push({ row, message: `Duplicate wallet ${wallet} in row ${row}` });
      continue;
    }

    if (!amountRaw) {
      errors.push({ row, message: `Row ${row} is missing an amount` });
      continue;
    }

    let amount: string;
    try {
      amount = toBaseUnits(amountRaw, decimals);
    } catch (error) {
      errors.push({ row, message: `Row ${row} has an invalid amount: ${(error as Error).message}` });
      continue;
    }
    if (BigInt(amount) <= 0n) {
      errors.push({ row, message: `Row ${row} amount must be greater than zero: "${amountRaw}"` });
      continue;
    }

    const startTime = parseChainTimestamp(startRaw);
    if (startTime === undefined) {
      errors.push({ row, message: `Row ${row} has an invalid start date: "${startRaw}"` });
      continue;
    }

    const endTime = parseChainTimestamp(endRaw);
    if (endTime === undefined) {
      errors.push({ row, message: `Row ${row} has an invalid end date: "${endRaw}"` });
      continue;
    }

    const cliffValue = (cliffRaw ?? '').trim();
    const cliffTime = cliffValue === '' ? startTime : parseChainTimestamp(cliffValue);
    if (cliffTime === undefined) {
      errors.push({ row, message: `Row ${row} has an invalid cliff date: "${cliffRaw}"` });
      continue;
    }

    if (startTime >= endTime) {
      errors.push({
        row,
        message: `Row ${row} start (${startTime}) must be before end (${endTime})`,
      });
      continue;
    }

    if (cliffTime < startTime || cliffTime > endTime) {
      errors.push({
        row,
        message: `Row ${row} cliff (${cliffTime}) must be between start (${startTime}) and end (${endTime})`,
      });
      continue;
    }

    rows.push({
      rowIndex: row,
      wallet,
      amount,
      startTime,
      cliffTime,
      endTime,
      name: nameRaw && nameRaw.trim() !== '' ? nameRaw.trim() : undefined,
      email: emailRaw && emailRaw.trim() !== '' ? emailRaw.trim() : undefined,
    });
    seen.add(wallet);
  }

  return { rows, errors };
}

/**
 * Parses a chain timestamp given as unix seconds, `YYYY-MM-DD` (UTC midnight) or
 * an ISO 8601 string into unix seconds. Returns `undefined` when unparseable.
 */
export function parseChainTimestamp(value: string): number | undefined {
  const trimmed = (value ?? '').trim();
  if (trimmed === '') return undefined;
  if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);

  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? undefined : Math.floor(parsed / 1000);
}
