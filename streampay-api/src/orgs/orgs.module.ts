import { Module } from '@nestjs/common';
import { OrgRoleGuard } from './org-role.guard';
import { OrgsController } from './orgs.controller';
import { OrgsService } from './orgs.service';

@Module({
  controllers: [OrgsController],
  providers: [OrgsService, OrgRoleGuard],
  exports: [OrgsService],
})
export class OrgsModule {}
