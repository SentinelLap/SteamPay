import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';

export class SubmitChunkDto {
  @ApiProperty({ description: '1-based chunk number that was submitted.', minimum: 1 })
  @IsInt()
  @Min(1)
  chunk!: number;

  @ApiProperty({ description: 'Transaction hash (64-character lowercase hex).' })
  @IsString()
  @IsNotEmpty()
  hash!: string;

  @ApiPropertyOptional({ description: 'Ledger the transaction was included in.' })
  @IsOptional()
  @IsInt()
  ledger?: number;
}
