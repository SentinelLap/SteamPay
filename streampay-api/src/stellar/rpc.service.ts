import { Injectable, Logger } from '@nestjs/common';
import { rpc, Transaction } from '@stellar/stellar-sdk';
import { AppConfigService } from '../config/app-config.service';

export type RpcGetEventsRequest = Parameters<rpc.Server['getEvents']>[0];
export type RpcGetEventsResponse = Awaited<ReturnType<rpc.Server['getEvents']>>;
export type RpcContractEvent = RpcGetEventsResponse['events'][number];
export type RpcSimulation = Awaited<ReturnType<rpc.Server['simulateTransaction']>>;

/** Thin, typed wrapper around the Soroban RPC server. */
@Injectable()
export class RpcService {
  private readonly logger = new Logger(RpcService.name);
  readonly server: rpc.Server;

  constructor(private readonly config: AppConfigService) {
    this.server = new rpc.Server(this.config.rpcUrl, {
      allowHttp: this.config.rpcUrl.startsWith('http://'),
    });
  }

  async getLatestLedger(): Promise<number> {
    const { sequence } = await this.server.getLatestLedger();
    return sequence;
  }

  async getNetworkPassphrase(): Promise<string> {
    const network = await this.server.getNetwork();
    return network.passphrase;
  }

  async getEvents(request: RpcGetEventsRequest): Promise<RpcGetEventsResponse> {
    return this.server.getEvents(request);
  }

  async simulate(transaction: Transaction): Promise<RpcSimulation> {
    return this.server.simulateTransaction(transaction);
  }

  /** Never throws: used by `GET /health` and by the indexer to recover a stale cursor. */
  async getHealth(): Promise<{
    status: string;
    latestLedger?: number;
    oldestLedger?: number;
    ledgerRetentionWindow?: number;
    error?: string;
  }> {
    try {
      // `getHealth` also returns the ledger window, but the SDK type only declares `status`.
      const health = (await this.server.getHealth()) as {
        status: string;
        latestLedger?: number;
        oldestLedger?: number;
        ledgerRetentionWindow?: number;
      };
      return {
        status: health.status,
        latestLedger: health.latestLedger,
        oldestLedger: health.oldestLedger,
        ledgerRetentionWindow: health.ledgerRetentionWindow,
      };
    } catch (error) {
      this.logger.warn(`RPC health check failed: ${(error as Error).message}`);
      return { status: 'unreachable', error: (error as Error).message };
    }
  }
}
