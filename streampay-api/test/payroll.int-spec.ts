import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Keypair } from '@stellar/stellar-sdk';
import { AppConfigService } from '../src/config/app-config.service';
import { ContractService } from '../src/contract/contract.service';
import { OrgsService } from '../src/orgs/orgs.service';
import { ImportPayrollDto } from '../src/payroll/dto/import-payroll.dto';
import { PayrollService } from '../src/payroll/payroll.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { HorizonService } from '../src/stellar/horizon.service';

const TOKEN = 'CBA5BINV362JWUX33T3GPHV7GXXLQKMBGDB4UAASP3HJDBHZRJCH4CPQ';

/** Integration tests: needs the dockerized Postgres (`docker compose up -d db`). */
describe('PayrollService.importCsv (integration)', () => {
  let prisma: PrismaService;
  let orgs: OrgsService;
  let payroll: PayrollService;

  const orgIds: string[] = [];
  const owner = Keypair.random().publicKey();
  const alice = Keypair.random().publicKey();
  const bob = Keypair.random().publicKey();
  const carol = Keypair.random().publicKey();

  beforeAll(async () => {
    process.env.TUSDC_CONTRACT_ID = TOKEN;
    process.env.TUSDC_ASSET_CODE = 'TUSDC';
    process.env.TOKEN_DECIMALS = '7';
    process.env.PAYROLL_CHUNK_SIZE = '2';
    process.env.STELLAR_NETWORK = 'testnet';

    prisma = new PrismaService();
    await prisma.$connect();
    orgs = new OrgsService(prisma);

    const config = new AppConfigService(new ConfigService());

    // Bob has no trustline yet; everybody else is ready to receive.
    const horizon = {
      checkTrustline: async (address: string, code: string) => ({
        address,
        exists: true,
        hasTrustline: address !== bob,
        code,
      }),
    } as unknown as HorizonService;

    // `importCsv` never builds transactions, so the contract service is unused here.
    const contract = {} as unknown as ContractService;

    payroll = new PayrollService(prisma, config, orgs, horizon, contract);
  });

  afterAll(async () => {
    if (orgIds.length > 0) {
      await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    }
    await prisma.user.deleteMany({ where: { address: { in: [owner, alice, bob, carol] } } });
    await prisma.$disconnect();
  });

  const csv = [
    'wallet,amount,start,end',
    `${alice},100,2024-01-01,2025-01-01`,
    `${bob},200,2024-01-01,2025-01-01`,
    `${carol},300,2024-01-01,2025-01-01`,
  ].join('\n');

  it('turns a CSV into a chunked run with a trustline warning', async () => {
    const created = await orgs.createOrganization(owner, 'Payroll Integration Co');
    orgIds.push(created.id);

    const input: ImportPayrollDto = { csv, token: TOKEN };
    const report = await payroll.importCsv(created.id, owner, input);

    expect(report.dryRun).toBe(false);
    expect(report.runId).toBeDefined();
    expect(report.itemCount).toBe(3);
    expect(report.chunkSize).toBe(2);
    expect(report.chunks).toBe(2);
    expect(report.totalAmount).toBe('6000000000'); // 600 tokens at 7 decimals

    const bobRow = report.rows.find((row) => row.wallet === bob);
    expect(bobRow?.warnings.map((warning) => warning.code)).toContain('trustline_missing');

    const run = await prisma.payrollRun.findUniqueOrThrow({
      where: { id: report.runId },
      include: { items: true, chunks: { orderBy: { chunk: 'asc' } } },
    });

    expect(run.orgId).toBe(created.id);
    expect(run.funder).toBe(owner);
    expect(run.status).toBe('DRAFT');
    expect(run.items).toHaveLength(3);
    expect(run.chunks).toHaveLength(2);
    expect(run.chunks.map((chunk) => chunk.itemCount)).toEqual([2, 1]);
  });

  it('validates without persisting on a dry run', async () => {
    const created = await orgs.createOrganization(owner, 'Payroll Dry Run Co');
    orgIds.push(created.id);

    const before = await prisma.payrollRun.count({ where: { orgId: created.id } });
    const report = await payroll.importCsv(created.id, owner, { csv, token: TOKEN, dryRun: true });

    expect(report.dryRun).toBe(true);
    expect(report.runId).toBeUndefined();
    expect(await prisma.payrollRun.count({ where: { orgId: created.id } })).toBe(before);
  });

  it('rejects a CSV with an invalid row', async () => {
    const created = await orgs.createOrganization(owner, 'Payroll Invalid Co');
    orgIds.push(created.id);

    const bad = ['wallet,amount,start,end', 'not-a-wallet,100,2024-01-01,2025-01-01'].join('\n');
    await expect(
      payroll.importCsv(created.id, owner, { csv: bad, token: TOKEN }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('forbids a caller without an admin role', async () => {
    const created = await orgs.createOrganization(owner, 'Payroll Forbidden Co');
    orgIds.push(created.id);
    await orgs.addMember(created.id, owner, { address: carol });

    await expect(payroll.importCsv(created.id, carol, { csv, token: TOKEN })).rejects.toThrow();
  });
});
