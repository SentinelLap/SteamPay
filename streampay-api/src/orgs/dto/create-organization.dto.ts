import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class CreateOrganizationDto {
  @ApiProperty({ maxLength: 120, example: 'Acme Payroll' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;
}
