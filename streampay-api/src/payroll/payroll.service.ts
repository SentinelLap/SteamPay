import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { MemberRole, Prisma, type PayrollRun } from '@prisma/client';
import { StrKey } from '@stellar/stellar-sdk';
import { sumBaseUnits } from '../common/amounts';
import { type Paginated, parseCursor, parseLimit } from '../common/pagination';
import { type KnownToken, AppConfigService } from '../config/app-config.service';
import { ContractService } from '../contract/contract.service';
import { type StreamParamsInput } from '../contract/stream-contract';
import { OrgsService } from '../orgs/orgs.service';
import { PrismaService } from '../prisma/prisma.service';
import { HorizonService } from '../stellar/horizon.service';
import { parsePayrollCsv } from './csv';
import { ImportPayrollDto } from './dto/import-payroll.dto';
import { SubmitChunkDto } from './dto/submit-chunk.dto';

export interface PayrollWarning {
  code: string;
  message: string;
  address?: string;
}

export interface ImportReportRow {
  rowIndex: number;
  wallet: string;
  amount: string;
  startTime: number;
  cliffTime: number;
  endTime: number;
  name?: string;
  email?: string;
  warnings: PayrollWarning[];
}

export interface ImportReport {
  dryRun: boolean;
  runId?: string;
  token: string;
  funder: string;
  itemCount: number;
  totalAmount: string;
  chunkSize: number;
  chunks: number;
  rows: ImportReportRow[];
  warnings: PayrollWarning[];
  errors: Array<{ row: number; message: string }>;
}

const RUN_ADMIN_ROLES: MemberRole[] = [MemberRole.OWNER, MemberRole.ADMIN];
const HEX_HASH_RE = /^[0-9a-f]{64}$/;

/** Turns a CSV into unsigned, simulated `batch_create` transactions the employer signs. */
@Injectable()
export class PayrollService {
  private readonly logger = new Logger(PayrollService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly orgs: OrgsService,
    private readonly horizon: HorizonService,
    private readonly contract: ContractService,
  ) {}

  async importCsv(orgId: string, actor: string, input: ImportPayrollDto): Promise<ImportReport> {
    await this.orgs.requireRole(orgId, actor, RUN_ADMIN_ROLES);

    const token = input.token ?? this.config.tokens[0]?.contractId;
    if (!token) {
      throw new BadRequestException('No token configured');
    }
    const knownToken = this.config.tokenByContractId(token);
    if (!knownToken) {
      throw new BadRequestException('Unknown token');
    }

    const funder = input.funder ?? actor;
    if (!StrKey.isValidEd25519PublicKey(funder)) {
      throw new BadRequestException(`Invalid funder address: "${funder}"`);
    }

    const parsed = parsePayrollCsv(input.csv, { decimals: this.config.tokenDecimals });
    if (parsed.errors.length > 0) {
      throw new BadRequestException({ message: 'CSV validation failed', errors: parsed.errors });
    }
    if (parsed.rows.length === 0) {
      throw new BadRequestException('CSV contains no payroll rows');
    }

    const warningsByRow = new Map<number, PayrollWarning[]>();
    const warnings: PayrollWarning[] = [];
    for (const row of parsed.rows) {
      const rowWarnings = await this.checkRow(row.wallet, knownToken);
      warningsByRow.set(row.rowIndex, rowWarnings);
      warnings.push(...rowWarnings);
    }

    const itemCount = parsed.rows.length;
    const totalAmount = sumBaseUnits(parsed.rows.map((row) => row.amount));
    const chunkSize = this.config.payrollChunkSize;
    const chunks = Math.max(1, Math.ceil(itemCount / chunkSize));

    const reportRows: ImportReportRow[] = parsed.rows.map((row) => ({
      rowIndex: row.rowIndex,
      wallet: row.wallet,
      amount: row.amount,
      startTime: row.startTime,
      cliffTime: row.cliffTime,
      endTime: row.endTime,
      name: row.name,
      email: row.email,
      warnings: warningsByRow.get(row.rowIndex) ?? [],
    }));

    if (input.dryRun === true) {
      return {
        dryRun: true,
        token,
        funder,
        itemCount,
        totalAmount,
        chunkSize,
        chunks,
        rows: reportRows,
        warnings,
        errors: [],
      };
    }

    const runId = await this.prisma.$transaction(async (tx) => {
      const run = await tx.payrollRun.create({
        data: {
          orgId,
          createdBy: actor,
          token,
          funder,
          status: 'DRAFT',
          chunkSize,
          itemCount,
          totalAmount,
          sourceName: input.sourceName ?? null,
        },
      });

      await tx.payrollRunItem.createMany({
        data: parsed.rows.map((row) => ({
          runId: run.id,
          rowIndex: row.rowIndex,
          wallet: row.wallet,
          amount: row.amount,
          startTime: row.startTime,
          cliffTime: row.cliffTime,
          endTime: row.endTime,
          name: row.name ?? null,
          email: row.email ?? null,
          warnings: (warningsByRow.get(row.rowIndex) ?? []) as unknown as Prisma.InputJsonValue,
        })),
      });

      const chunkRows = Array.from({ length: chunks }, (_unused, index) => ({
        runId: run.id,
        chunk: index + 1,
        status: 'PENDING' as const,
        itemCount: Math.min(chunkSize, itemCount - index * chunkSize),
      }));
      await tx.payrollChunk.createMany({ data: chunkRows });

      return run.id;
    });

    return {
      dryRun: false,
      runId,
      token,
      funder,
      itemCount,
      totalAmount,
      chunkSize,
      chunks,
      rows: reportRows,
      warnings,
      errors: [],
    };
  }

  async listRuns(
    orgId: string,
    actor: string,
    query: { limit?: string; cursor?: string },
  ): Promise<Paginated<PayrollRun>> {
    await this.orgs.requireRole(orgId, actor, RUN_ADMIN_ROLES);

    const limit = parseLimit(query.limit);
    const cursor = parseCursor(query.cursor);

    const runs = await this.prisma.payrollRun.findMany({
      where: { orgId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });

    const hasMore = runs.length > limit;
    const data = hasMore ? runs.slice(0, limit) : runs;
    const nextCursor = hasMore && data.length > 0 ? data[data.length - 1].id : null;

    return { data, nextCursor };
  }

  async getRun(orgId: string, actor: string, runId: string) {
    await this.orgs.requireRole(orgId, actor, RUN_ADMIN_ROLES);

    const existing = await this.prisma.payrollRun.findFirst({
      where: { id: runId, orgId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Payroll run not found');
    }

    await this.reconcileRun(runId);

    return this.prisma.payrollRun.findFirstOrThrow({
      where: { id: runId, orgId },
      include: {
        items: { orderBy: { rowIndex: 'asc' } },
        chunks: { orderBy: { chunk: 'asc' } },
      },
    });
  }

  async buildChunkTransaction(
    orgId: string,
    actor: string,
    runId: string,
    chunk: number,
    query?: { funder?: string },
  ) {
    const run = await this.prisma.payrollRun.findFirst({ where: { id: runId, orgId } });
    if (!run) {
      throw new NotFoundException('Payroll run not found');
    }

    if (run.createdBy !== actor) {
      try {
        await this.orgs.requireRole(orgId, actor, RUN_ADMIN_ROLES);
      } catch {
        throw new ForbiddenException('Not allowed to build transactions for this run');
      }
    }

    if (run.status === 'CANCELLED') {
      throw new BadRequestException('Cannot build a transaction for a cancelled run');
    }

    const totalChunks = Math.max(1, Math.ceil(run.itemCount / run.chunkSize));
    if (!Number.isInteger(chunk) || chunk < 1 || chunk > totalChunks) {
      throw new BadRequestException(`Chunk must be between 1 and ${totalChunks}`);
    }

    const items = await this.prisma.payrollRunItem.findMany({
      where: { runId },
      orderBy: { rowIndex: 'asc' },
    });

    const start = (chunk - 1) * run.chunkSize;
    const slice = items.slice(start, start + run.chunkSize);
    if (slice.length === 0) {
      throw new BadRequestException(`Chunk ${chunk} has no items`);
    }

    const params: StreamParamsInput[] = slice.map((item) => ({
      receiver: item.wallet,
      token: run.token,
      amount: item.amount,
      start: item.startTime,
      cliff: item.cliffTime,
      end: item.endTime,
    }));

    const funder = query?.funder ?? run.funder;
    const xdr = await this.contract.buildBatchCreate(funder, params);

    await this.prisma.payrollChunk.upsert({
      where: { runId_chunk: { runId, chunk } },
      create: { runId, chunk, status: 'PENDING', itemCount: params.length },
      update: { itemCount: params.length },
    });

    return {
      runId,
      chunk,
      chunks: totalChunks,
      itemCount: params.length,
      funder,
      token: run.token,
      xdr,
    };
  }

  async recordSubmitted(orgId: string, actor: string, runId: string, input: SubmitChunkDto) {
    await this.orgs.requireRole(orgId, actor, RUN_ADMIN_ROLES);

    const run = await this.prisma.payrollRun.findFirst({ where: { id: runId, orgId } });
    if (!run) {
      throw new NotFoundException('Payroll run not found');
    }

    if (!HEX_HASH_RE.test(input.hash)) {
      throw new BadRequestException('hash must be a 64-character lowercase hex string');
    }

    const totalChunks = Math.max(1, Math.ceil(run.itemCount / run.chunkSize));
    if (!Number.isInteger(input.chunk) || input.chunk < 1 || input.chunk > totalChunks) {
      throw new BadRequestException(`Chunk must be between 1 and ${totalChunks}`);
    }

    await this.prisma.payrollChunk.upsert({
      where: { runId_chunk: { runId, chunk: input.chunk } },
      create: {
        runId,
        chunk: input.chunk,
        status: 'SUBMITTED',
        txHash: input.hash,
        fromLedger: input.ledger ?? null,
        itemCount: Math.min(run.chunkSize, run.itemCount - (input.chunk - 1) * run.chunkSize),
      },
      update: {
        status: 'SUBMITTED',
        txHash: input.hash,
        fromLedger: input.ledger ?? null,
      },
    });

    const chunks = await this.prisma.payrollChunk.findMany({
      where: { runId },
      orderBy: { chunk: 'asc' },
    });

    const settled = chunks.length > 0 && chunks.every((c) => c.status === 'SUBMITTED' || c.status === 'CONFIRMED');
    const status: 'SUBMITTED' | 'DRAFT' = settled ? 'SUBMITTED' : 'DRAFT';
    await this.prisma.payrollRun.update({ where: { id: runId }, data: { status } });

    await this.reconcileRun(runId);

    return {
      id: runId,
      status,
      chunks: chunks.map((c) => ({ chunk: c.chunk, status: c.status, txHash: c.txHash })),
    };
  }

  /**
   * Links indexed on-chain streams back to their CSV rows by matching the
   * stream's parameters. Best effort: never throws.
   */
  async reconcileRun(runId: string): Promise<number> {
    try {
      const run = await this.prisma.payrollRun.findUnique({ where: { id: runId } });
      if (!run) return 0;

      const items = await this.prisma.payrollRunItem.findMany({
        where: { runId, streamId: null },
        orderBy: { rowIndex: 'asc' },
      });
      if (items.length === 0) return 0;

      const alreadyLinked = await this.prisma.payrollRunItem.findMany({
        where: { runId, streamId: { not: null } },
        select: { streamId: true },
      });
      const used = new Set<string>();
      for (const item of alreadyLinked) {
        if (item.streamId !== null) used.add(item.streamId);
      }

      let linked = 0;
      for (const item of items) {
        const stream = await this.prisma.stream.findFirst({
          where: {
            employer: run.funder,
            receiver: item.wallet,
            token: run.token,
            deposit: item.amount,
            startTime: item.startTime,
            cliffTime: item.cliffTime,
            endTime: item.endTime,
            id: { notIn: Array.from(used) },
          },
          orderBy: { createdLedger: 'asc' },
        });
        if (!stream) continue;

        await this.prisma.payrollRunItem.update({
          where: { id: item.id },
          data: { streamId: stream.id },
        });
        used.add(stream.id);
        linked += 1;
      }

      return linked;
    } catch (error) {
      this.logger.warn(`Payroll reconcile for run ${runId} failed: ${(error as Error).message}`);
      return 0;
    }
  }

  /** Periodic best-effort reconcile of every submitted run. */
  @Interval(30_000)
  async reconcilePendingRuns(): Promise<void> {
    const runs = await this.prisma.payrollRun.findMany({
      where: { status: 'SUBMITTED' },
      take: 20,
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (runs.length === 0) return;

    for (const run of runs) {
      await this.reconcileRun(run.id);
    }
  }

  /** Advisory trustline pre-check; a Horizon outage never aborts an import. */
  private async checkRow(wallet: string, token: KnownToken): Promise<PayrollWarning[]> {
    try {
      const check = await this.horizon.checkTrustline(wallet, token.code, token.issuer);
      if (check.error) {
        return [{ code: 'check_failed', message: check.error, address: wallet }];
      }
      if (!check.exists) {
        return [
          {
            code: 'account_missing',
            message: `No account on ${this.config.network}; the payee must be funded before it can receive`,
            address: wallet,
          },
        ];
      }
      if (!check.hasTrustline) {
        return [{ code: 'trustline_missing', message: `No trustline for ${token.code} yet`, address: wallet }];
      }
      return [];
    } catch (error) {
      return [{ code: 'check_failed', message: (error as Error).message, address: wallet }];
    }
  }
}
