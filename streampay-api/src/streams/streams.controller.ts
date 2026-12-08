import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentAddress } from '../common/decorators/current-user.decorator';
import {
  GetStreamQuery,
  ListStreamEventsQuery,
  ListStreamsQuery,
  StreamsService,
} from './streams.service';

@ApiTags('streams')
@Controller()
export class StreamsController {
  constructor(private readonly streams: StreamsService) {}

  @Get('streams')
  @ApiOperation({ summary: 'List vesting streams.' })
  @ApiOkResponse({ description: 'Streams ordered by created ledger, with live vesting figures.' })
  listStreams(@Query() query: ListStreamsQuery) {
    return this.streams.listStreams(query);
  }

  @Get('streams/:id')
  @ApiOperation({ summary: 'Read one stream, optionally with its events.' })
  getStream(@Param('id') id: string, @Query() query: GetStreamQuery) {
    return this.streams.getStream(id, query);
  }

  @Get('streams/:id/events')
  @ApiOperation({ summary: 'List the raw contract events of a stream.' })
  getStreamEvents(@Param('id') id: string, @Query() query: ListStreamEventsQuery) {
    return this.streams.getStreamEvents(id, query);
  }

  @Get('accounts/:address/summary')
  @ApiOperation({ summary: 'What an address receives across its streams.' })
  accountSummary(@Param('address') address: string) {
    return this.streams.getAccountSummary(address);
  }

  @Get('orgs/:orgId/summary')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "An organization's escrow, accrual and monthly burn rate." })
  organizationSummary(@Param('orgId') orgId: string, @CurrentAddress() actor: string) {
    return this.streams.getOrganizationSummary(orgId, actor);
  }
}
