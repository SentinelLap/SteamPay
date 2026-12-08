import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { FaucetRequestDto } from './dto/faucet-request.dto';
import { FaucetService } from './faucet.service';

@ApiTags('faucet')
@Controller('faucet')
export class FaucetController {
  constructor(private readonly faucet: FaucetService) {}

  @Get()
  @ApiOperation({ summary: 'Faucet availability, network and asset.' })
  info() {
    return this.faucet.info();
  }

  @Post('tusdc')
  @HttpCode(201)
  @ApiOperation({ summary: 'Send testnet TUSDC to an address.' })
  send(@Body() dto: FaucetRequestDto) {
    return this.faucet.send(dto.address);
  }
}
