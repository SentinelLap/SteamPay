import { BadRequestException, Injectable } from '@nestjs/common';
import { MemberRole } from '@prisma/client';
import { AppConfigService } from '../config/app-config.service';
import { OrgsService } from '../orgs/orgs.service';
import { PrismaService } from '../prisma/prisma.service';
import { parseUnixSeconds } from '../common/pagination';
import { AccountingStreamInput, Granularity, computeAccounting, toCsv } from './accounting';

/** Query parameters accepted by `GET /orgs/:orgId/reports/accounting`. */
export interface AccountingQuery {
  from?: string;
  to?: string;
  granularity?: string;
  format?: string;
  token?: string;
}

export interface AccountingResult {
  contentType: string;
  body: string | object;
}

const THIRTY_DAYS = 30 * 86_400;

function isGranularity(value: string): value is Granularity {
  return value === 'day' || value === 'week' || value === 'month';
}

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly orgs: OrgsService,
  ) {}

  /** Per-stream, per-period accounting export for an organization, as CSV or JSON. */
  async accounting(orgId: string, actor: string, query: AccountingQuery): Promise<AccountingResult> {
    await this.orgs.requireRole(orgId, actor, [MemberRole.OWNER, MemberRole.ADMIN]);

    const now = Math.floor(Date.now() / 1000);
    const to = parseUnixSeconds(query.to) ?? now;
    const from = parseUnixSeconds(query.from) ?? to - THIRTY_DAYS;
    if (from >= to) {
      throw new BadRequestException('`from` must be earlier than `to`');
    }

    const rawGranularity = query.granularity ?? 'day';
    if (!isGranularity(rawGranularity)) {
      throw new BadRequestException(`Invalid granularity: "${query.granularity}"`);
    }

    const wallets = await this.orgs.payingWallets(orgId);
    const streams = wallets.length
      ? await this.prisma.stream.findMany({
          where: { employer: { in: wallets }, ...(query.token ? { token: query.token } : {}) },
          include: { events: { orderBy: [{ ledger: 'asc' }, { eventIndex: 'asc' }] } },
        })
      : [];

    const inputs: AccountingStreamInput[] = streams.map((stream) => ({
      id: stream.id,
      employer: stream.employer,
      receiver: stream.receiver,
      token: stream.token,
      deposit: stream.deposit,
      withdrawn: stream.withdrawn,
      refunded: stream.refunded,
      startTime: stream.startTime,
      cliffTime: stream.cliffTime,
      endTime: stream.endTime,
      cancelled: stream.cancelled,
      cancelledAt: stream.cancelledAt,
      events: stream.events.map((event) => ({
        type: event.type,
        ledger: event.ledger,
        eventIndex: event.eventIndex,
        closedAt: Math.floor(event.ledgerClosedAt.getTime() / 1000),
        payload: (event.payload ?? {}) as Record<string, unknown>,
      })),
    }));

    const { rows, totals } = computeAccounting(inputs, from, to, rawGranularity);

    if (query.format === 'csv') {
      return { contentType: 'text/csv; charset=utf-8', body: toCsv(rows) };
    }

    return {
      contentType: 'application/json; charset=utf-8',
      body: { orgId, from, to, granularity: rawGranularity, rows, totals },
    };
  }
}
