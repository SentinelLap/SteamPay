import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class VerifyDto {
  @ApiProperty({ description: 'Base64 XDR of the challenge transaction, signed by the wallet.' })
  @IsString()
  @IsNotEmpty()
  transaction: string;
}
