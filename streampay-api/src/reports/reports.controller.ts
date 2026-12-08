import { Controller, Get, Param, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentAddress } from '../common/decorators/current-user.decorator';
import { parseUnixSeconds } from '../common/pagination';
import { AccountingQuery, ReportsService } from './reports.service';

const THIRTY_DAYS = 30 * 86_400;

@ApiTags('reports')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('orgs/:orgId/reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('accounting')
  @ApiOperation({ summary: 'Per-stream, per-period accounting export (CSV or JSON).' })
  @ApiOkResponse({ description: 'Deposited, streamed, withdrawn and refunded per period.' })
  async accounting(
    @Param('orgId') orgId: string,
    @CurrentAddress() actor: string,
    @Query() query: AccountingQuery,
    @Res({ passthrough: true }) response: Response,
  ): Promise<string | object> {
    const result = await this.reports.accounting(orgId, actor, query);

    response.setHeader('Content-Type', result.contentType);
    if (result.contentType.startsWith('text/csv')) {
      const to = parseUnixSeconds(query.to) ?? Math.floor(Date.now() / 1000);
      const from = parseUnixSeconds(query.from) ?? to - THIRTY_DAYS;
      response.setHeader(
        'Content-Disposition',
        `attachment; filename="streampay-accounting-${from}-${to}.csv"`,
      );
    }

    return result.body;
  }
}
