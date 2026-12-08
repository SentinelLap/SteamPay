import { Injectable, NotFoundException } from '@nestjs/common';
import { MemberRole, Prisma } from '@prisma/client';
import type { Stream, StreamEvent } from '@prisma/client';
import { AppConfigService } from '../config/app-config.service';
import { OrgsService } from '../orgs/orgs.service';
import { PrismaService } from '../prisma/prisma.service';
import { Paginated, parseCursor, parseLimit } from '../common/pagination';
import { monthlyBurnRate, refundableAt, streamedAt, toVestingParams, withdrawableAt } from './vesting';

/** Query parameters accepted by `GET /streams`. */
export interface ListStreamsQuery {
  employer?: string;
  receiver?: string;
  token?: string;
  cancelled?: string;
  contractId?: string;
  limit?: string;
  cursor?: string;
}

/** Query parameters accepted by `GET /streams/:id`. */
export interface GetStreamQuery {
  includeEvents?: string;
}

/** Query parameters accepted by `GET /streams/:id/events`. */
export interface ListStreamEventsQuery {
  limit?: string;
  cursor?: string;
}

/** Resolved token metadata for a stream. */
export interface TokenMeta {
  code: string;
  contractId: string;
}

/** A stream row plus the vesting figures the API exposes right now. */
export type DecoratedStream = Omit<Stream, 'token'> & {
  token: TokenMeta | null;
  streamed: string;
  withdrawable: string;
  refundable: string;
  monthlyBurnRate: string;
};

/** A single stream, optionally with its events. */
export type StreamDetail = DecoratedStream & { events?: StreamEvent[] };

export interface AccountTokenSummary {
  token: string;
  code?: string;
  streamCount: number;
  deposit: string;
  streamed: string;
  withdrawn: string;
  withdrawable: string;
  refunded: string;
}

export interface AccountSummary {
  address: string;
  streamCount: number;
  activeCount: number;
  cancelledCount: number;
  tokens: AccountTokenSummary[];
  totals: {
    deposit: string;
    streamed: string;
    withdrawn: string;
    withdrawable: string;
    refunded: string;
  };
}

export interface OrgTokenSummary {
  token: string;
  code?: string;
  streamCount: number;
  activeCount: number;
  depositEscrowed: string;
  streamedToDate: string;
  withdrawn: string;
  refunded: string;
  monthlyBurnRate: string;
}

export interface OrganizationSummary {
  orgId: string;
  asOf: number;
  wallets: string[];
  streamCount: number;
  activeCount: number;
  contributorCount: number;
  tokens: OrgTokenSummary[];
  totals: {
    depositEscrowed: string;
    streamedToDate: string;
    withdrawn: string;
    refunded: string;
    monthlyBurnRate: string;
    activeCount: number;
    streamCount: number;
  };
}

interface TokenAccumulator {
  deposit: bigint;
  streamed: bigint;
  withdrawn: bigint;
  withdrawable: bigint;
  refunded: bigint;
  streamCount: number;
}

interface OrgTokenAccumulator {
  depositEscrowed: bigint;
  streamedToDate: bigint;
  withdrawn: bigint;
  refunded: bigint;
  monthlyBurnRate: bigint;
  streamCount: number;
  activeCount: number;
}

function isTruthy(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  return raw !== '' && raw !== 'false' && raw !== '0';
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

@Injectable()
export class StreamsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly orgs: OrgsService,
  ) {}

  /** Streams ordered by `createdLedger` desc, `id` desc, with live vesting figures. */
  async listStreams(query: ListStreamsQuery): Promise<Paginated<DecoratedStream>> {
    const limit = parseLimit(query.limit);
    const cursor = parseCursor(query.cursor);

    const where: Prisma.StreamWhereInput = {};
    if (query.employer) where.employer = query.employer;
    if (query.receiver) where.receiver = query.receiver;
    if (query.token) where.token = query.token;
    if (query.contractId) where.contractId = query.contractId;
    if (query.cancelled === 'true') where.cancelled = true;
    else if (query.cancelled === 'false') where.cancelled = false;

    const rows = await this.prisma.stream.findMany({
      where,
      orderBy: [{ createdLedger: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const data = page.map((stream) => this.decorate(stream));
    const nextCursor = hasMore ? page[page.length - 1].id : null;

    return { data, nextCursor };
  }

  /** A single stream, with up to 200 events when `includeEvents` is set. */
  async getStream(id: string, query: GetStreamQuery): Promise<StreamDetail> {
    if (!isTruthy(query.includeEvents)) {
      const stream = await this.prisma.stream.findUnique({ where: { id } });
      if (!stream) throw new NotFoundException('Stream not found');
      return this.decorate(stream);
    }

    const stream = await this.prisma.stream.findUnique({
      where: { id },
      include: { events: { orderBy: [{ ledger: 'asc' }, { eventIndex: 'asc' }], take: 200 } },
    });
    if (!stream) throw new NotFoundException('Stream not found');

    return { ...this.decorate(stream), events: stream.events };
  }

  /** Paginated raw events for a stream, oldest first. */
  async getStreamEvents(id: string, query: ListStreamEventsQuery): Promise<Paginated<StreamEvent>> {
    const limit = parseLimit(query.limit);
    const cursor = parseCursor(query.cursor);

    const exists = await this.prisma.stream.findUnique({ where: { id }, select: { id: true } });
    if (!exists) throw new NotFoundException('Stream not found');

    const rows = await this.prisma.streamEvent.findMany({
      where: { streamId: id },
      orderBy: [{ ledger: 'asc' }, { eventIndex: 'asc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });

    const hasMore = rows.length > limit;
    const data = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? data[data.length - 1].id : null;

    return { data, nextCursor };
  }

  /** What an address receives: every stream where it is the receiver, aggregated in JS. */
  async getAccountSummary(address: string): Promise<AccountSummary> {
    const now = Math.floor(Date.now() / 1000);
    const streams = await this.prisma.stream.findMany({ where: { receiver: address } });

    const byToken = new Map<string, TokenAccumulator>();
    const totals = { deposit: 0n, streamed: 0n, withdrawn: 0n, withdrawable: 0n, refunded: 0n };
    let activeCount = 0;
    let cancelledCount = 0;

    for (const stream of streams) {
      const params = toVestingParams(stream);
      const streamed = streamedAt(params, now);
      const withdrawable = withdrawableAt(params, now);

      totals.deposit += params.deposit;
      totals.streamed += streamed;
      totals.withdrawn += params.withdrawn;
      totals.withdrawable += withdrawable;
      totals.refunded += params.refunded;

      if (stream.cancelled) cancelledCount += 1;
      if (!stream.cancelled && stream.endTime > now) activeCount += 1;

      let agg = byToken.get(stream.token);
      if (!agg) {
        agg = { deposit: 0n, streamed: 0n, withdrawn: 0n, withdrawable: 0n, refunded: 0n, streamCount: 0 };
        byToken.set(stream.token, agg);
      }
      agg.deposit += params.deposit;
      agg.streamed += streamed;
      agg.withdrawn += params.withdrawn;
      agg.withdrawable += withdrawable;
      agg.refunded += params.refunded;
      agg.streamCount += 1;
    }

    const tokens: AccountTokenSummary[] = [...byToken.entries()]
      .map(([token, agg]) => {
        const summary: AccountTokenSummary = {
          token,
          streamCount: agg.streamCount,
          deposit: agg.deposit.toString(),
          streamed: agg.streamed.toString(),
          withdrawn: agg.withdrawn.toString(),
          withdrawable: agg.withdrawable.toString(),
          refunded: agg.refunded.toString(),
        };
        const meta = this.config.tokenByContractId(token);
        if (meta) summary.code = meta.code;
        return summary;
      })
      .sort((a, b) => compareStrings(a.token, b.token));

    return {
      address,
      streamCount: streams.length,
      activeCount,
      cancelledCount,
      tokens,
      totals: {
        deposit: totals.deposit.toString(),
        streamed: totals.streamed.toString(),
        withdrawn: totals.withdrawn.toString(),
        withdrawable: totals.withdrawable.toString(),
        refunded: totals.refunded.toString(),
      },
    };
  }

  /** An organization's escrow, accrual and burn rate, aggregated across its paying wallets. */
  async getOrganizationSummary(orgId: string, actor: string): Promise<OrganizationSummary> {
    await this.orgs.requireRole(orgId, actor, [MemberRole.OWNER, MemberRole.ADMIN]);
    const wallets = await this.orgs.payingWallets(orgId);
    const now = Math.floor(Date.now() / 1000);

    const streams = wallets.length
      ? await this.prisma.stream.findMany({ where: { employer: { in: wallets } } })
      : [];

    const byToken = new Map<string, OrgTokenAccumulator>();
    const receivers = new Set<string>();
    const totals = { depositEscrowed: 0n, streamedToDate: 0n, withdrawn: 0n, refunded: 0n, monthlyBurnRate: 0n };
    let activeCount = 0;

    for (const stream of streams) {
      const params = toVestingParams(stream);
      const streamed = streamedAt(params, now);
      const active = !stream.cancelled && stream.endTime > now;
      const burn = active ? BigInt(monthlyBurnRate(params, now)) : 0n;

      receivers.add(stream.receiver);
      if (active) activeCount += 1;

      totals.depositEscrowed += params.deposit;
      totals.streamedToDate += streamed;
      totals.withdrawn += params.withdrawn;
      totals.refunded += params.refunded;
      totals.monthlyBurnRate += burn;

      let agg = byToken.get(stream.token);
      if (!agg) {
        agg = {
          depositEscrowed: 0n,
          streamedToDate: 0n,
          withdrawn: 0n,
          refunded: 0n,
          monthlyBurnRate: 0n,
          streamCount: 0,
          activeCount: 0,
        };
        byToken.set(stream.token, agg);
      }
      agg.depositEscrowed += params.deposit;
      agg.streamedToDate += streamed;
      agg.withdrawn += params.withdrawn;
      agg.refunded += params.refunded;
      agg.monthlyBurnRate += burn;
      agg.streamCount += 1;
      if (active) agg.activeCount += 1;
    }

    const tokens: OrgTokenSummary[] = [...byToken.entries()]
      .map(([token, agg]) => {
        const summary: OrgTokenSummary = {
          token,
          streamCount: agg.streamCount,
          activeCount: agg.activeCount,
          depositEscrowed: agg.depositEscrowed.toString(),
          streamedToDate: agg.streamedToDate.toString(),
          withdrawn: agg.withdrawn.toString(),
          refunded: agg.refunded.toString(),
          monthlyBurnRate: agg.monthlyBurnRate.toString(),
        };
        const meta = this.config.tokenByContractId(token);
        if (meta) summary.code = meta.code;
        return summary;
      })
      .sort((a, b) => compareStrings(a.token, b.token));

    return {
      orgId,
      asOf: now,
      wallets,
      streamCount: streams.length,
      activeCount,
      contributorCount: receivers.size,
      tokens,
      totals: {
        depositEscrowed: totals.depositEscrowed.toString(),
        streamedToDate: totals.streamedToDate.toString(),
        withdrawn: totals.withdrawn.toString(),
        refunded: totals.refunded.toString(),
        monthlyBurnRate: totals.monthlyBurnRate.toString(),
        activeCount,
        streamCount: streams.length,
      },
    };
  }

  /** Spreads the raw row and attaches the vesting figures computed at `now`. */
  private decorate(stream: Stream): DecoratedStream {
    const now = Math.floor(Date.now() / 1000);
    const params = toVestingParams(stream);
    const meta = this.config.tokenByContractId(stream.token);

    return {
      ...stream,
      token: meta ? { code: meta.code, contractId: meta.contractId } : null,
      streamed: streamedAt(params, now).toString(),
      withdrawable: withdrawableAt(params, now).toString(),
      refundable: refundableAt(params, now).toString(),
      monthlyBurnRate: monthlyBurnRate(params, now),
    };
  }
}
