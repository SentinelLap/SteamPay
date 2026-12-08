import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentAddress } from '../common/decorators/current-user.decorator';
import { ImportPayrollDto } from './dto/import-payroll.dto';
import { SubmitChunkDto } from './dto/submit-chunk.dto';
import { PayrollService } from './payroll.service';

@ApiTags('payroll')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('orgs/:orgId/payroll')
export class PayrollController {
  constructor(private readonly payroll: PayrollService) {}

  @Post('import')
  @HttpCode(200)
  @ApiOperation({ summary: 'Validate a CSV and create a payroll run (simulate with dryRun).' })
  import(
    @Param('orgId') orgId: string,
    @CurrentAddress() actor: string,
    @Body() dto: ImportPayrollDto,
  ) {
    return this.payroll.importCsv(orgId, actor, dto);
  }

  @Get('runs')
  @ApiOperation({ summary: 'List the organization payroll runs.' })
  listRuns(
    @Param('orgId') orgId: string,
    @CurrentAddress() actor: string,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.payroll.listRuns(orgId, actor, { limit, cursor });
  }

  @Get('runs/:runId')
  @ApiOperation({ summary: 'Get a payroll run with its items and chunks.' })
  getRun(@Param('orgId') orgId: string, @CurrentAddress() actor: string, @Param('runId') runId: string) {
    return this.payroll.getRun(orgId, actor, runId);
  }

  @Post('runs/:runId/transactions/:chunk')
  @HttpCode(201)
  @ApiOperation({ summary: 'Build the unsigned batch_create transaction for one chunk.' })
  buildChunkTransaction(
    @Param('orgId') orgId: string,
    @CurrentAddress() actor: string,
    @Param('runId') runId: string,
    @Param('chunk', ParseIntPipe) chunk: number,
    @Query('funder') funder?: string,
  ) {
    return this.payroll.buildChunkTransaction(orgId, actor, runId, chunk, { funder });
  }

  @Post('runs/:runId/submitted')
  @HttpCode(201)
  @ApiOperation({ summary: 'Record that a chunk transaction was submitted.' })
  recordSubmitted(
    @Param('orgId') orgId: string,
    @CurrentAddress() actor: string,
    @Param('runId') runId: string,
    @Body() dto: SubmitChunkDto,
  ) {
    return this.payroll.recordSubmitted(orgId, actor, runId, dto);
  }
}
