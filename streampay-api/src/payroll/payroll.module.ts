import { Module } from '@nestjs/common';
import { ContractModule } from '../contract/contract.module';
import { OrgsModule } from '../orgs/orgs.module';
import { PayrollController } from './payroll.controller';
import { PayrollService } from './payroll.service';

@Module({
  imports: [OrgsModule, ContractModule],
  controllers: [PayrollController],
  providers: [PayrollService],
  exports: [PayrollService],
})
export class PayrollModule {}
