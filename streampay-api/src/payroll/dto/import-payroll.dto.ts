import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class ImportPayrollDto {
  @ApiProperty({
    description:
      'CSV contents: wallet,amount,start,end[,cliff,name,email]. Header row optional; ' +
      'blank lines and #-comments are ignored.',
  })
  @IsString()
  @IsNotEmpty()
  csv!: string;

  @ApiPropertyOptional({
    description: 'SAC contract id of the token to pay out. Defaults to the first configured token.',
  })
  @IsOptional()
  @IsString()
  token?: string;

  @ApiPropertyOptional({
    description: 'Paying wallet that will sign the transactions. Defaults to the caller.',
  })
  @IsOptional()
  @IsString()
  funder?: string;

  @ApiPropertyOptional({ description: 'Validate and report only; do not persist the run.' })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({ description: 'Label of the source file.', maxLength: 160 })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  sourceName?: string;
}
