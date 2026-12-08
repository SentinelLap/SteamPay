import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AppConfigService } from './app-config.service';

@ApiTags('platform')
@Controller()
export class ConfigController {
  constructor(private readonly config: AppConfigService) {}

  @Get('config')
  @ApiOperation({ summary: 'Public runtime configuration used by the web app.' })
  @ApiOkResponse({ description: 'Network, contracts, tokens and payroll limits.' })
  getConfig() {
    return {
      network: this.config.network,
      networkPassphrase: this.config.networkPassphrase,
      rpcUrl: this.config.rpcUrl,
      horizonUrl: this.config.horizonUrl,
      streamContractId: this.config.streamContractId,
      tokenDecimals: this.config.tokenDecimals,
      tokens: this.config.tokens,
      payrollChunkSize: this.config.payrollChunkSize,
      faucetEnabled: this.config.faucetEnabled,
      authHomeDomain: this.config.homeDomain,
    };
  }
}
