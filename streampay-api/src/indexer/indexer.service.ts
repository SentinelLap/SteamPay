import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { IndexerCursor, Prisma } from '@prisma/client';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';
import { RpcContractEvent, RpcGetEventsRequest, RpcService } from '../stellar/rpc.service';
import { DecodedStreamEvent, decodeStreamEvent } from './event-decoder';

/** Shape consumed by `HealthService`. */
export interface IndexerStatus {
  enabled: boolean;
  contractId: string;
  lastLedger: number | null;
  latestLedger: number | null;
  lag: number | null;
  lastRunAt: string | null;
  lastError: string | null;
}

/** The RPC caps `getEvents` responses; we page until a short page is returned. */
const PAGE_LIMIT = 200;

/** RPC error messages that mean our cursor aged out of the retention window. */
const STALE_CURSOR_PATTERN = /startLedger|oldest/i;

/**
 * Polls `getEvents` for the stream contract, stores each event once (the RPC event id
 * is the key), projects absolute totals onto `Stream` rows and saves the cursor in the
 * same transaction. Survives restarts; restarts from the oldest retained ledger if the
 * cursor ages out of the RPC retention window.
 */
@Injectable()
export class IndexerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(IndexerService.name);

  private lastLedger: number | null = null;
  private latestLedger: number | null = null;
  private lastRunAt: Date | null = null;
  private lastError: string | null = null;
  private running = false;
  private closed = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly rpc: RpcService,
  ) {}

  private get contractId(): string {
    return this.config.streamContractId;
  }

  async onModuleInit(): Promise<void> {
    const cursor = await this.prisma.indexerCursor.findUnique({
      where: { contractId: this.contractId },
    });
    if (cursor) this.lastLedger = cursor.lastLedger;

    if (!this.config.indexerEnabled) {
      this.logger.log('Indexer disabled (INDEXER_ENABLED=false)');
      return;
    }

    const interval = this.config.indexerPollIntervalMs;
    this.logger.log(`Indexer polling ${this.contractId} every ${interval}ms`);

    this.timer = setInterval(() => {
      void this.tick().catch((error) => {
        this.logger.error(`Indexer tick failed: ${(error as Error).message}`);
      });
    }, interval);
    this.timer.unref();

    void this.tick().catch((error) => {
      this.logger.error(`Indexer initial tick failed: ${(error as Error).message}`);
    });
  }

  onModuleDestroy(): void {
    this.closed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Runs one poll. Public so tests can drive it directly. Never throws. */
  async tick(): Promise<void> {
    if (this.running || this.closed) return;
    this.running = true;

    try {
      const latest = await this.rpc.getLatestLedger();
      this.latestLedger = latest;

      const startLedger = this.computeStartLedger(latest);
      if (startLedger > latest) {
        this.lastRunAt = new Date();
        this.lastError = null;
        return;
      }

      const events = await this.fetchEvents(startLedger);
      const decoded = events
        .map((event) => decodeStreamEvent(event))
        .filter((event): event is DecodedStreamEvent => event !== null);

      // Advance the cursor past everything we observed so we never re-scan the same
      // range; fall back to the latest ledger when the page was empty.
      const maxObserved = events.reduce((max, event) => Math.max(max, event.ledger), 0);
      const cursorLedger = events.length > 0 ? Math.max(maxObserved, startLedger) : latest;

      await this.persist(decoded, cursorLedger);

      this.lastLedger = cursorLedger;
      this.lastRunAt = new Date();
      this.lastError = null;
    } catch (error) {
      await this.handleTickError(error);
    } finally {
      this.running = false;
    }
  }

  /** Matches the shape `HealthService` already consumes. */
  getStatus(): IndexerStatus {
    const lag =
      this.latestLedger !== null && this.lastLedger !== null
        ? Math.max(0, this.latestLedger - this.lastLedger)
        : null;

    return {
      enabled: this.config.indexerEnabled,
      contractId: this.contractId,
      lastLedger: this.lastLedger,
      latestLedger: this.latestLedger,
      lag,
      lastRunAt: this.lastRunAt ? this.lastRunAt.toISOString() : null,
      lastError: this.lastError,
    };
  }

  /** Convenience read of the persisted cursor. */
  async getCursor(): Promise<IndexerCursor | null> {
    return this.prisma.indexerCursor.findUnique({ where: { contractId: this.contractId } });
  }

  /**
   * Resume from `cursor + 1`. With no cursor, start at the configured start ledger
   * (inclusive) or, when none is configured, at the latest ledger.
   */
  private computeStartLedger(latest: number): number {
    if (this.lastLedger !== null) return this.lastLedger + 1;

    const configured = this.config.streamContractStartLedger;
    return configured !== null ? configured : latest;
  }

  /** Pages through `getEvents` until a short page is returned. */
  private async fetchEvents(startLedger: number): Promise<RpcContractEvent[]> {
    const events: RpcContractEvent[] = [];
    let cursor: string | undefined;

    for (;;) {
      const request: RpcGetEventsRequest = cursor
        ? {
            cursor,
            filters: [{ type: 'contract', contractIds: [this.contractId] }],
            limit: PAGE_LIMIT,
          }
        : {
            startLedger,
            filters: [{ type: 'contract', contractIds: [this.contractId] }],
            limit: PAGE_LIMIT,
          };

      const response = await this.rpc.getEvents(request);
      events.push(...response.events);

      if (response.events.length < PAGE_LIMIT) break;

      const next = response.events[response.events.length - 1].id;
      if (!next || next === cursor) break;
      cursor = next;
    }

    return events;
  }

  /** Stores the events, projects them onto `Stream` rows and advances the cursor. */
  private async persist(events: DecodedStreamEvent[], maxLedger: number): Promise<void> {
    const contractId = this.contractId;

    await this.prisma.$transaction(async (tx) => {
      for (const event of events) {
        await this.persistEvent(tx, event, contractId);
      }

      await tx.indexerCursor.upsert({
        where: { contractId },
        create: { contractId, lastLedger: maxLedger },
        update: { lastLedger: maxLedger },
      });
    });
  }

  /**
   * Projects one event and then stores it. The `StreamEvent` row references `Stream`
   * by id, so the projection must run first; when the stream row cannot be produced
   * (malformed `created`, or a delta event arriving before its `created`) the event is
   * skipped and logged rather than aborting the batch.
   */
  private async persistEvent(
    tx: Prisma.TransactionClient,
    event: DecodedStreamEvent,
    contractId: string,
  ): Promise<void> {
    let projected = false;
    switch (event.type) {
      case 'created':
        projected = await this.projectCreated(tx, event, contractId);
        break;
      case 'topped_up':
        projected = await this.projectTopUp(tx, event);
        break;
      case 'withdrawn':
        projected = await this.projectWithdrawn(tx, event);
        break;
      case 'cancelled':
        projected = await this.projectCancelled(tx, event);
        break;
    }

    if (!projected) {
      this.logger.debug(
        `Skipping ${event.type} event ${event.id}: stream ${event.streamId} is unavailable`,
      );
      return;
    }

    await tx.streamEvent.createMany({
      data: [
        {
          id: event.id,
          streamId: event.streamId,
          contractId,
          type: event.type,
          ledger: event.ledger,
          ledgerClosedAt: event.ledgerClosedAt,
          txHash: event.txHash,
          txIndex: event.txIndex,
          eventIndex: event.eventIndex,
          payload: event.payload,
        },
      ],
      skipDuplicates: true,
    });
  }

  private async projectCreated(
    tx: Prisma.TransactionClient,
    event: DecodedStreamEvent,
    contractId: string,
  ): Promise<boolean> {
    const payload = event.payload;
    if (
      payload.receiver === undefined ||
      payload.token === undefined ||
      payload.deposit === undefined ||
      payload.start === undefined ||
      payload.cliff === undefined ||
      payload.end === undefined
    ) {
      this.logger.warn(
        `created event ${event.id} is missing required fields; dropping stream ${event.streamId}`,
      );
      return false;
    }

    await tx.stream.upsert({
      where: { id: event.streamId },
      create: {
        id: event.streamId,
        contractId,
        employer: payload.employer ?? '',
        receiver: payload.receiver,
        token: payload.token,
        deposit: payload.deposit,
        withdrawn: '0',
        refunded: '0',
        startTime: payload.start,
        cliffTime: payload.cliff,
        endTime: payload.end,
        createdLedger: event.ledger,
        lastEventLedger: event.ledger,
      },
      update: { lastEventLedger: event.ledger },
    });

    return true;
  }

  private async projectTopUp(
    tx: Prisma.TransactionClient,
    event: DecodedStreamEvent,
  ): Promise<boolean> {
    const payload = event.payload;
    if (payload.deposit === undefined) {
      this.logger.debug(`topped_up event ${event.id} carries no deposit`);
      return false;
    }

    if (payload.delta) {
      const current = await tx.stream.findUnique({ where: { id: event.streamId } });
      if (!current) {
        this.logger.debug(`topped_up event ${event.id} references unknown stream ${event.streamId}`);
        return false;
      }
      await tx.stream.updateMany({
        where: { id: event.streamId },
        data: {
          deposit: (BigInt(current.deposit) + BigInt(payload.deposit)).toString(),
          lastEventLedger: event.ledger,
        },
      });
      return true;
    }

    const result = await tx.stream.updateMany({
      where: { id: event.streamId },
      data: { deposit: payload.deposit, lastEventLedger: event.ledger },
    });
    if (result.count === 0) {
      this.logger.debug(`topped_up event ${event.id} references unknown stream ${event.streamId}`);
      return false;
    }
    return true;
  }

  private async projectWithdrawn(
    tx: Prisma.TransactionClient,
    event: DecodedStreamEvent,
  ): Promise<boolean> {
    const payload = event.payload;
    if (payload.withdrawn === undefined) {
      this.logger.debug(`withdrawn event ${event.id} carries no amount`);
      return false;
    }

    if (payload.delta) {
      const current = await tx.stream.findUnique({ where: { id: event.streamId } });
      if (!current) {
        this.logger.debug(`withdrawn event ${event.id} references unknown stream ${event.streamId}`);
        return false;
      }
      await tx.stream.updateMany({
        where: { id: event.streamId },
        data: {
          withdrawn: (BigInt(current.withdrawn) + BigInt(payload.withdrawn)).toString(),
          lastEventLedger: event.ledger,
        },
      });
      return true;
    }

    const result = await tx.stream.updateMany({
      where: { id: event.streamId },
      data: { withdrawn: payload.withdrawn, lastEventLedger: event.ledger },
    });
    if (result.count === 0) {
      this.logger.debug(`withdrawn event ${event.id} references unknown stream ${event.streamId}`);
      return false;
    }
    return true;
  }

  private async projectCancelled(
    tx: Prisma.TransactionClient,
    event: DecodedStreamEvent,
  ): Promise<boolean> {
    const payload = event.payload;
    const cancelledAt =
      payload.cancelledAt ?? Math.floor(event.ledgerClosedAt.getTime() / 1000);

    const data: Prisma.StreamUpdateManyMutationInput = {
      cancelled: true,
      cancelledAt,
      lastEventLedger: event.ledger,
    };

    if (payload.refunded !== undefined) {
      if (payload.delta) {
        const current = await tx.stream.findUnique({ where: { id: event.streamId } });
        if (!current) {
          this.logger.debug(`cancelled event ${event.id} references unknown stream ${event.streamId}`);
          return false;
        }
        data.refunded = (BigInt(current.refunded) + BigInt(payload.refunded)).toString();
      } else {
        data.refunded = payload.refunded;
      }
    }

    const result = await tx.stream.updateMany({ where: { id: event.streamId }, data });
    if (result.count === 0) {
      this.logger.debug(`cancelled event ${event.id} references unknown stream ${event.streamId}`);
      return false;
    }
    return true;
  }

  private async handleTickError(error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);

    if (STALE_CURSOR_PATTERN.test(message)) {
      await this.recoverFromStaleCursor(message);
      return;
    }

    this.lastError = message;
    this.logger.error(`Indexer tick failed: ${message}`);
  }

  /** Recovers a cursor that aged out of the RPC retention window. */
  private async recoverFromStaleCursor(message: string): Promise<void> {
    this.logger.warn(
      `Indexer cursor is older than the RPC retention window (${message}); recovering`,
    );

    const health = await this.rpc.getHealth();
    if (typeof health.oldestLedger === 'number' && health.oldestLedger > 0) {
      this.lastLedger = health.oldestLedger - 1;
      this.logger.warn(`Indexer restarting from oldest retained ledger ${health.oldestLedger}`);
    } else {
      this.lastLedger = null;
      this.logger.warn('Indexer could not read the oldest retained ledger; restarting from config');
    }
    this.lastError = null;
  }
}
