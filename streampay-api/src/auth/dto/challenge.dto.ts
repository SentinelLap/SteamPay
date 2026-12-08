import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class ChallengeDto {
  @ApiProperty({ description: 'Stellar account (G...) requesting a sign-in challenge.' })
  @IsString()
  @IsNotEmpty()
  address: string;
}
