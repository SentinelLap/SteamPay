import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { MemberRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentAddress } from '../common/decorators/current-user.decorator';
import { AddMemberDto } from './dto/add-member.dto';
import { CreateOrganizationDto } from './dto/create-organization.dto';
import { UpdateMemberDto } from './dto/update-member.dto';
import { UpdateOrganizationDto } from './dto/update-organization.dto';
import { OrgRoleGuard } from './org-role.guard';
import { OrgsService } from './orgs.service';
import { OrgRoles } from './roles.decorator';

@ApiTags('orgs')
@ApiBearerAuth()
@Controller('orgs')
@UseGuards(JwtAuthGuard, OrgRoleGuard)
export class OrgsController {
  constructor(private readonly orgs: OrgsService) {}

  @Post()
  @ApiOperation({ summary: 'Create an organization; the caller becomes its owner.' })
  create(@CurrentAddress() address: string, @Body() dto: CreateOrganizationDto) {
    return this.orgs.createOrganization(address, dto.name);
  }

  @Get()
  @ApiOperation({ summary: 'List organizations the caller belongs to.' })
  list(@CurrentAddress() address: string) {
    return this.orgs.listForAddress(address);
  }

  @Get(':orgId')
  @ApiOperation({ summary: 'Get an organization with its members.' })
  async get(@Param('orgId') orgId: string, @CurrentAddress() address: string) {
    const organization = await this.orgs.getOrganization(orgId);
    const members = await this.orgs.listMembers(orgId, address);
    return { ...organization, members };
  }

  @Patch(':orgId')
  @OrgRoles(MemberRole.OWNER, MemberRole.ADMIN)
  @ApiOperation({ summary: 'Rename an organization.' })
  update(
    @Param('orgId') orgId: string,
    @CurrentAddress() address: string,
    @Body() dto: UpdateOrganizationDto,
  ) {
    return this.orgs.updateOrganization(orgId, address, { name: dto.name });
  }

  @Get(':orgId/members')
  @ApiOperation({ summary: 'List organization members.' })
  listMembers(@Param('orgId') orgId: string, @CurrentAddress() address: string) {
    return this.orgs.listMembers(orgId, address);
  }

  @Post(':orgId/members')
  @OrgRoles(MemberRole.OWNER, MemberRole.ADMIN)
  @HttpCode(201)
  @ApiOperation({ summary: 'Add a member to an organization.' })
  addMember(
    @Param('orgId') orgId: string,
    @CurrentAddress() address: string,
    @Body() dto: AddMemberDto,
  ) {
    return this.orgs.addMember(orgId, address, {
      address: dto.address,
      role: dto.role,
      label: dto.label,
    });
  }

  @Patch(':orgId/members/:memberId')
  @OrgRoles(MemberRole.OWNER, MemberRole.ADMIN)
  @ApiOperation({ summary: 'Update a member role or label.' })
  updateMember(
    @Param('orgId') orgId: string,
    @Param('memberId') memberId: string,
    @CurrentAddress() address: string,
    @Body() dto: UpdateMemberDto,
  ) {
    return this.orgs.updateMember(orgId, address, memberId, { role: dto.role, label: dto.label });
  }

  @Delete(':orgId/members/:memberId')
  @OrgRoles(MemberRole.OWNER, MemberRole.ADMIN)
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a member from an organization.' })
  async removeMember(
    @Param('orgId') orgId: string,
    @Param('memberId') memberId: string,
    @CurrentAddress() address: string,
  ): Promise<void> {
    await this.orgs.removeMember(orgId, address, memberId);
  }
}
