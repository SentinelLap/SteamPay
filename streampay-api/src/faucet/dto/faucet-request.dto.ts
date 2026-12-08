import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class FaucetRequestDto {
  @ApiProperty({ description: 'Destination Stellar account (G...).' })
  @IsString()
  @IsNotEmpty()
  address!: string;
}
