import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateOrganizationDto {
  @ApiPropertyOptional({ maxLength: 120, example: 'Acme Payroll Ltd' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;
}
