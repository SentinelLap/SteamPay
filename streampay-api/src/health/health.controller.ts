import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { HealthService } from './health.service';

@ApiTags('platform')
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  @ApiOperation({ summary: 'Database, network and indexer lag.' })
  @ApiOkResponse({ description: 'Overall status plus per-dependency details.' })
  check() {
    return this.health.check();
  }
}
