import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentAddress } from '../common/decorators/current-user.decorator';
import { AuthService } from './auth.service';
import { ChallengeDto } from './dto/challenge.dto';
import { VerifyDto } from './dto/verify.dto';
import { JwtAuthGuard } from './jwt-auth.guard';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('challenge')
  @HttpCode(200)
  @ApiOperation({ summary: 'Create a SEP-10 style challenge transaction to sign.' })
  challenge(@Body() dto: ChallengeDto) {
    return this.auth.challenge(dto.address);
  }

  @Post('verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Verify the signed challenge and issue a JWT.' })
  verify(@Body() dto: VerifyDto) {
    return this.auth.login(dto.transaction);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Current authenticated wallet.' })
  me(@CurrentAddress() address: string) {
    return this.auth.me(address);
  }
}
