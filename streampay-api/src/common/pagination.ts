export interface Paginated<T> {
  data: T[];
  nextCursor: string | null;
}

export interface PageParams {
  limit: number;
  cursor?: string;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** Parses a `limit` query parameter, clamped to a sane range. */
export function parseLimit(raw: unknown, fallback = DEFAULT_LIMIT, max = MAX_LIMIT): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.trunc(parsed), max);
}

/** Parses an opaque string cursor. */
export function parseCursor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Parses a unix-seconds or ISO-8601 timestamp into unix seconds. */
export function parseUnixSeconds(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.trunc(raw) : undefined;
  if (raw instanceof Date) return Math.floor(raw.getTime() / 1000);
  if (typeof raw !== 'string') return undefined;

  const value = raw.trim();
  if (/^\d+$/.test(value)) return Number.parseInt(value, 10);

  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return undefined;
  return Math.floor(parsed / 1000);
}

/** Parses a unix-seconds or ISO-8601 timestamp into a Date. */
export function parseDate(raw: unknown): Date | undefined {
  const seconds = parseUnixSeconds(raw);
  return seconds === undefined ? undefined : new Date(seconds * 1000);
}
