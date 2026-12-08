import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Member, MemberRole, Organization } from '@prisma/client';
import { StrKey } from '@stellar/stellar-sdk';
import { PrismaService } from '../prisma/prisma.service';

/** Roles that are allowed to administer an organization and act as its paying wallets. */
export const ORG_ADMIN_ROLES: MemberRole[] = [MemberRole.OWNER, MemberRole.ADMIN];

export interface OrganizationSummary {
  id: string;
  name: string;
  role: MemberRole;
  createdAt: Date;
}

export interface CreatedOrganization {
  id: string;
  name: string;
  createdAt: Date;
  role: MemberRole;
}

/**
 * Only an OWNER may grant the OWNER role. Admins may manage ADMIN/CONTRIBUTOR
 * members but can never escalate anyone (including themselves) to OWNER.
 */
export function canAssignRole(actorRole: MemberRole, targetRole: MemberRole): boolean {
  if (actorRole === MemberRole.OWNER) {
    return true;
  }
  if (actorRole === MemberRole.ADMIN) {
    return targetRole !== MemberRole.OWNER;
  }
  return false;
}

/** Guards the invariant that an organization always keeps at least one OWNER. */
export function ensureNotLastOwner(ownerCount: number): void {
  if (ownerCount <= 1) {
    throw new ConflictException('An organization needs at least one owner');
  }
}

@Injectable()
export class OrgsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Resolves the caller's membership, throwing when the org is missing or they are not a member. */
  async requireMember(orgId: string, address: string): Promise<Member> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: { id: true },
    });
    if (!organization) {
      throw new NotFoundException('Organization not found');
    }

    const member = await this.prisma.member.findUnique({
      where: { orgId_address: { orgId, address } },
    });
    if (!member) {
      throw new ForbiddenException('Not a member of this organization');
    }

    return member;
  }

  /** Resolves the caller's membership and asserts their role is one of `roles`. */
  async requireRole(orgId: string, address: string, roles: MemberRole[]): Promise<Member> {
    const member = await this.requireMember(orgId, address);
    if (!roles.includes(member.role)) {
      throw new ForbiddenException('Insufficient role');
    }
    return member;
  }

  /** Addresses of the organization's paying wallets (owners and admins). */
  async payingWallets(orgId: string): Promise<string[]> {
    const members = await this.prisma.member.findMany({
      where: { orgId, role: { in: ORG_ADMIN_ROLES } },
      select: { address: true },
      orderBy: { createdAt: 'asc' },
    });
    return members.map((member) => member.address);
  }

  async getOrganization(orgId: string): Promise<Organization> {
    const organization = await this.prisma.organization.findUnique({ where: { id: orgId } });
    if (!organization) {
      throw new NotFoundException('Organization not found');
    }
    return organization;
  }

  /** Creates the organization and the caller's OWNER membership in one transaction. */
  async createOrganization(address: string, name: string): Promise<CreatedOrganization> {
    return this.prisma.$transaction(async (tx) => {
      await tx.user.upsert({ where: { address }, update: {}, create: { address } });

      const organization = await tx.organization.create({ data: { name } });
      await tx.member.create({
        data: { orgId: organization.id, address, role: MemberRole.OWNER },
      });

      return {
        id: organization.id,
        name: organization.name,
        createdAt: organization.createdAt,
        role: MemberRole.OWNER,
      };
    });
  }

  /** Organizations the caller belongs to, newest first. */
  async listForAddress(address: string): Promise<OrganizationSummary[]> {
    const members = await this.prisma.member.findMany({
      where: { address },
      include: { org: { select: { id: true, name: true, createdAt: true } } },
    });

    return members
      .map((member) => ({
        id: member.org.id,
        name: member.org.name,
        role: member.role,
        createdAt: member.org.createdAt,
      }))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async updateOrganization(
    orgId: string,
    address: string,
    data: { name?: string },
  ): Promise<Organization> {
    await this.requireRole(orgId, address, ORG_ADMIN_ROLES);
    return this.prisma.organization.update({ where: { id: orgId }, data: { name: data.name } });
  }

  async listMembers(orgId: string, address: string): Promise<Member[]> {
    await this.requireMember(orgId, address);
    return this.prisma.member.findMany({ where: { orgId }, orderBy: { createdAt: 'asc' } });
  }

  async addMember(
    orgId: string,
    actor: string,
    input: { address: string; role?: MemberRole; label?: string },
  ): Promise<Member> {
    const actorMember = await this.requireRole(orgId, actor, ORG_ADMIN_ROLES);

    if (!StrKey.isValidEd25519PublicKey(input.address)) {
      throw new BadRequestException('Invalid Stellar account address');
    }

    const role = input.role ?? MemberRole.CONTRIBUTOR;
    if (!canAssignRole(actorMember.role, role)) {
      throw new ForbiddenException('Insufficient role');
    }

    const existing = await this.prisma.member.findUnique({
      where: { orgId_address: { orgId, address: input.address } },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('Address is already a member of this organization');
    }

    await this.prisma.user.upsert({
      where: { address: input.address },
      update: {},
      create: { address: input.address },
    });

    return this.prisma.member.create({
      data: { orgId, address: input.address, role, label: input.label },
    });
  }

  async updateMember(
    orgId: string,
    actor: string,
    memberId: string,
    input: { role?: MemberRole; label?: string },
  ): Promise<Member> {
    const actorMember = await this.requireRole(orgId, actor, ORG_ADMIN_ROLES);
    const target = await this.findMember(orgId, memberId);

    if (input.role !== undefined && !canAssignRole(actorMember.role, input.role)) {
      throw new ForbiddenException('Insufficient role');
    }

    if (input.role !== undefined && target.role === MemberRole.OWNER && input.role !== MemberRole.OWNER) {
      await this.assertNotLastOwner(orgId);
    }

    return this.prisma.member.update({
      where: { id: memberId },
      data: { role: input.role, label: input.label },
    });
  }

  async removeMember(orgId: string, actor: string, memberId: string): Promise<void> {
    await this.requireRole(orgId, actor, ORG_ADMIN_ROLES);
    const target = await this.findMember(orgId, memberId);

    if (target.role === MemberRole.OWNER) {
      await this.assertNotLastOwner(orgId);
    }

    await this.prisma.member.delete({ where: { id: memberId } });
  }

  private async findMember(orgId: string, memberId: string): Promise<Member> {
    const member = await this.prisma.member.findUnique({ where: { id: memberId } });
    if (!member || member.orgId !== orgId) {
      throw new NotFoundException('Member not found');
    }
    return member;
  }

  private async assertNotLastOwner(orgId: string): Promise<void> {
    const ownerCount = await this.prisma.member.count({
      where: { orgId, role: MemberRole.OWNER },
    });
    ensureNotLastOwner(ownerCount);
  }
}
