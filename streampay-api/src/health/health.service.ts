import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { IndexerService } from '../indexer/indexer.service';
import { PrismaService } from '../prisma/prisma.service';
import { RpcService } from '../stellar/rpc.service';

@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rpc: RpcService,
    private readonly indexer: IndexerService,
    private readonly config: AppConfigService,
  ) {}

  async check() {
    const [database, network] = await Promise.all([this.prisma.ping(), this.rpc.getHealth()]);
    const indexer = this.indexer.getStatus();
    const healthy = database && network.status === 'healthy';

    return {
      status: healthy ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      database: { status: database ? 'up' : 'down' },
      network: {
        network: this.config.network,
        rpcUrl: this.config.rpcUrl,
        status: network.status,
        latestLedger: network.latestLedger ?? null,
        error: network.error ?? null,
      },
      indexer,
    };
  }
}
