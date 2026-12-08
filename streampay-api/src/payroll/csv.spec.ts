import { Keypair } from '@stellar/stellar-sdk';
import { parseChainTimestamp, parsePayrollCsv } from './csv';

const W1 = Keypair.random().publicKey();
const W2 = Keypair.random().publicKey();
const W3 = Keypair.random().publicKey();

const START = 1704067200; // 2024-01-01T00:00:00Z
const END = 1704153600; // 2024-01-02T00:00:00Z

describe('parsePayrollCsv', () => {
  it('parses a simple CSV without a header', () => {
    const { rows, errors } = parsePayrollCsv(`${W1},100,2024-01-01,2024-01-02`);

    expect(errors).toEqual([]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      rowIndex: 1,
      wallet: W1,
      amount: '1000000000',
      startTime: START,
      cliffTime: START,
      endTime: END,
    });
  });

  it('detects and skips a header row', () => {
    const csv = ['wallet,amount,start,end', `${W1},1,2024-01-01,2024-01-02`].join('\n');
    const { rows, errors } = parsePayrollCsv(csv);

    expect(errors).toEqual([]);
    expect(rows).toHaveLength(1);
    expect(rows[0].rowIndex).toBe(1);
    expect(rows[0].wallet).toBe(W1);
  });

  it('detects the header case-insensitively', () => {
    const csv = ['Wallet,Amount,Start,End', `${W1},1,2024-01-01,2024-01-02`].join('\n');
    const { rows } = parsePayrollCsv(csv);

    expect(rows).toHaveLength(1);
    expect(rows[0].wallet).toBe(W1);
  });

  it('ignores blank lines and # comments', () => {
    const csv = [
      '# payroll for January',
      '',
      `${W1},1,2024-01-01,2024-01-02`,
      '   ',
      '   # indented comment',
      `${W2},1,2024-01-01,2024-01-02`,
    ].join('\n');
    const { rows, errors } = parsePayrollCsv(csv);

    expect(errors).toEqual([]);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.wallet)).toEqual([W1, W2]);
  });

  it('accepts YYYY-MM-DD, ISO 8601 and unix seconds dates', () => {
    const csv = [
      `${W1},1,2024-01-01,2024-01-02`,
      `${W2},1,2024-01-01T00:00:00Z,2024-01-02T00:00:00Z`,
      `${W3},1,${START},${END}`,
    ].join('\n');
    const { rows, errors } = parsePayrollCsv(csv);

    expect(errors).toEqual([]);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.startTime).toBe(START);
      expect(row.endTime).toBe(END);
    }
  });

  it('defaults cliff to start', () => {
    const { rows } = parsePayrollCsv(`${W1},1,2024-01-01,2024-01-02`);
    expect(rows[0].cliffTime).toBe(rows[0].startTime);
  });

  it('honours an explicit cliff', () => {
    const { rows } = parsePayrollCsv(`${W1},1,2024-01-01,2024-01-08,2024-01-04`);
    expect(rows[0].cliffTime).toBe(Date.parse('2024-01-04') / 1000);
  });

  it('reads optional name and email', () => {
    const csv = `${W1},1,2024-01-01,2024-01-02,2024-01-01,Alice,alice@example.com`;
    const { rows } = parsePayrollCsv(csv);

    expect(rows[0].name).toBe('Alice');
    expect(rows[0].email).toBe('alice@example.com');
  });

  it('converts whole and fractional amounts to base units', () => {
    const { rows } = parsePayrollCsv(`${W1},1.5,2024-01-01,2024-01-02`, { decimals: 7 });
    expect(rows[0].amount).toBe('15000000');
  });

  it('rejects an invalid wallet and includes it in the message', () => {
    const { rows, errors } = parsePayrollCsv('not-a-wallet,1,2024-01-01,2024-01-02');

    expect(rows).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('not-a-wallet');
  });

  it('rejects a non-numeric amount', () => {
    const { rows, errors } = parsePayrollCsv(`${W1},abc,2024-01-01,2024-01-02`);

    expect(rows).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('abc');
  });

  it('rejects an amount with too many decimals', () => {
    const { rows, errors } = parsePayrollCsv(`${W1},1.12345678,2024-01-01,2024-01-02`, {
      decimals: 7,
    });

    expect(rows).toHaveLength(0);
    expect(errors).toHaveLength(1);
  });

  it('rejects a zero amount', () => {
    const { rows, errors } = parsePayrollCsv(`${W1},0,2024-01-01,2024-01-02`);

    expect(rows).toHaveLength(0);
    expect(errors).toHaveLength(1);
  });

  it('rejects a row where start is not before end', () => {
    const { rows, errors } = parsePayrollCsv(`${W1},1,2024-01-02,2024-01-01`);

    expect(rows).toHaveLength(0);
    expect(errors).toHaveLength(1);
  });

  it('rejects a cliff outside the vesting window', () => {
    const { rows, errors } = parsePayrollCsv(`${W1},1,2024-01-01,2024-01-02,2024-01-03`);

    expect(rows).toHaveLength(0);
    expect(errors).toHaveLength(1);
  });

  it('rejects rows with fewer than 4 columns', () => {
    const { rows, errors } = parsePayrollCsv(`${W1},1,2024-01-01`);

    expect(rows).toHaveLength(0);
    expect(errors).toHaveLength(1);
  });

  it('keeps the first row and errors on duplicate wallets', () => {
    const csv = [`${W1},1,2024-01-01,2024-01-02`, `${W1},2,2024-01-01,2024-01-02`].join('\n');
    const { rows, errors } = parsePayrollCsv(csv);

    expect(rows).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toBe(`Duplicate wallet ${W1} in row 2`);
  });

  it('never throws and reports an unparseable document', () => {
    const { rows, errors } = parsePayrollCsv('"unterminated');
    expect(Array.isArray(rows)).toBe(true);
    expect(Array.isArray(errors)).toBe(true);
  });
});

describe('parseChainTimestamp', () => {
  it('parses a plain integer as unix seconds', () => {
    expect(parseChainTimestamp(String(START))).toBe(START);
  });

  it('parses a date-only string as UTC midnight', () => {
    expect(parseChainTimestamp('2024-01-01')).toBe(START);
  });

  it('parses an ISO 8601 timestamp', () => {
    expect(parseChainTimestamp('2024-01-01T00:00:00Z')).toBe(START);
  });

  it('returns undefined for empty and invalid values', () => {
    expect(parseChainTimestamp('')).toBeUndefined();
    expect(parseChainTimestamp('not-a-date')).toBeUndefined();
  });
});
