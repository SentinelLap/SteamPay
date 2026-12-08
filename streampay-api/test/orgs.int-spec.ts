import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { MemberRole } from '@prisma/client';
import { Keypair } from '@stellar/stellar-sdk';
import { OrgsService } from '../src/orgs/orgs.service';
import { PrismaService } from '../src/prisma/prisma.service';

/** Integration tests: needs the dockerized Postgres (`docker compose up -d db`). */
describe('OrgsService (integration)', () => {
  let prisma: PrismaService;
  let orgs: OrgsService;

  const orgIds: string[] = [];
  const owner = Keypair.random().publicKey();
  const admin = Keypair.random().publicKey();
  const contributor = Keypair.random().publicKey();
  const outsider = Keypair.random().publicKey();

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    orgs = new OrgsService(prisma);
  });

  afterAll(async () => {
    if (orgIds.length > 0) {
      await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    }
    await prisma.user.deleteMany({
      where: { address: { in: [owner, admin, contributor, outsider] } },
    });
    await prisma.$disconnect();
  });

  async function createOrg(name: string): Promise<string> {
    const created = await orgs.createOrganization(owner, name);
    orgIds.push(created.id);
    return created.id;
  }

  it('creates an organization with the caller as the sole OWNER', async () => {
    const orgId = await createOrg('Integration Co');

    const member = await orgs.requireMember(orgId, owner);
    expect(member.role).toBe(MemberRole.OWNER);

    expect(await orgs.payingWallets(orgId)).toEqual([owner]);
    expect(await orgs.listForAddress(owner)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: orgId, role: MemberRole.OWNER })]),
    );
  });

  it('rejects callers who are not members', async () => {
    const orgId = await createOrg('Integration Co 2');
    await expect(orgs.requireMember(orgId, outsider)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('reports a missing organization as 404', async () => {
    await expect(orgs.requireMember('missing-org-id', owner)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('keeps at least one owner', async () => {
    const orgId = await createOrg('Integration Co 3');
    const ownerMember = await orgs.requireMember(orgId, owner);

    await expect(orgs.removeMember(orgId, owner, ownerMember.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('lets an admin manage contributors but never grant OWNER', async () => {
    const orgId = await createOrg('Integration Co 4');
    await orgs.addMember(orgId, owner, { address: admin, role: MemberRole.ADMIN });
    await orgs.addMember(orgId, admin, { address: contributor, role: MemberRole.CONTRIBUTOR });

    await expect(
      orgs.addMember(orgId, admin, { address: outsider, role: MemberRole.OWNER }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const wallets = await orgs.payingWallets(orgId);
    expect(new Set(wallets)).toEqual(new Set([owner, admin]));
    expect(wallets).toHaveLength(2);
  });

  it('enforces one membership per org and address', async () => {
    const orgId = await createOrg('Integration Co 5');
    await orgs.addMember(orgId, owner, { address: contributor, role: MemberRole.CONTRIBUTOR });

    await expect(
      orgs.addMember(orgId, owner, { address: contributor, role: MemberRole.ADMIN }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
