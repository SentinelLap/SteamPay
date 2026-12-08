import 'dotenv/config';
import { MemberRole, PrismaClient } from '@prisma/client';
import { Keypair } from '@stellar/stellar-sdk';

/**
 * Demo data for `pnpm db:seed`.
 *
 * Wallets are derived from fixed seeds so the seed is idempotent: running it twice
 * neither duplicates organizations nor payroll runs.
 */

const prisma = new PrismaClient();

const DEMO_ORG_NAME = 'StreamPay Demo';
const DEMO_RUN_SOURCE = 'demo-seed.csv';

const STREAM_CONTRACT_ID =
  process.env.STREAM_CONTRACT_ID ?? 'CD4JVIC6MAICSJQQXKX6BBRMRRKKH7YWEKHVVVHJTCSYVQRAVU5YWL4F';
const TUSDC_CONTRACT_ID =
  process.env.TUSDC_CONTRACT_ID ?? 'CBA5BINV362JWUX33T3GPHV7GXXLQKMBGDB4UAASP3HJDBHZRJCH4CPQ';
const START_LEDGER = Number(process.env.STREAM_CONTRACT_START_LEDGER ?? 6036916);

const DAY = 86_400;
const TOKEN_UNIT = 10_000_000n; // 7 decimals

/** Deterministic, valid Stellar account for a given fill byte. */
function wallet(fill: number): string {
  return Keypair.fromRawEd25519Seed(Buffer.alloc(32, fill)).publicKey();
}

/** Whole tokens to base-unit decimal string. */
function tokens(amount: number): string {
  return (BigInt(amount) * TOKEN_UNIT).toString();
}

/** Stellar RPC event id, e.g. "0000006036916-0000000001". */
function eventId(ledger: number, index: number): string {
  return `${String(ledger).padStart(13, '0')}-${String(index).padStart(10, '0')}`;
}

async function ensureOrganization(name: string) {
  const existing = await prisma.organization.findFirst({ where: { name } });
  return existing ?? prisma.organization.create({ data: { name } });
}

async function main(): Promise<void> {
  const owner = wallet(1);
  const admin = wallet(2);
  const alice = wallet(3);
  const bob = wallet(4);

  await prisma.user.createMany({
    data: [owner, admin, alice, bob].map((address) => ({ address })),
    skipDuplicates: true,
  });

  const org = await ensureOrganization(DEMO_ORG_NAME);

  const memberships: Array<{ address: string; role: MemberRole; label: string }> = [
    { address: owner, role: MemberRole.OWNER, label: 'Founder' },
    { address: admin, role: MemberRole.ADMIN, label: 'Ops' },
    { address: alice, role: MemberRole.CONTRIBUTOR, label: 'Engineer' },
    { address: bob, role: MemberRole.CONTRIBUTOR, label: 'Designer' },
  ];

  for (const member of memberships) {
    await prisma.member.upsert({
      where: { orgId_address: { orgId: org.id, address: member.address } },
      update: { role: member.role, label: member.label },
      create: { orgId: org.id, ...member },
    });
  }

  const now = Math.floor(Date.now() / 1000);
  const createdLedger = START_LEDGER + 4;

  // Two streams: one half way through its vesting, one just started.
  await prisma.stream.upsert({
    where: { id: '1' },
    update: {},
    create: {
      id: '1',
      contractId: STREAM_CONTRACT_ID,
      employer: owner,
      receiver: alice,
      token: TUSDC_CONTRACT_ID,
      deposit: tokens(12_000),
      withdrawn: tokens(3_000),
      startTime: now - 30 * DAY,
      cliffTime: now - 15 * DAY,
      endTime: now + 335 * DAY,
      createdLedger,
      lastEventLedger: createdLedger + 2,
    },
  });

  await prisma.stream.upsert({
    where: { id: '2' },
    update: {},
    create: {
      id: '2',
      contractId: STREAM_CONTRACT_ID,
      employer: owner,
      receiver: bob,
      token: TUSDC_CONTRACT_ID,
      deposit: tokens(6_000),
      startTime: now - 10 * DAY,
      cliffTime: now - 10 * DAY,
      endTime: now + 170 * DAY,
      createdLedger: createdLedger + 1,
      lastEventLedger: createdLedger + 1,
    },
  });

  await prisma.streamEvent.createMany({
    data: [
      {
        id: eventId(createdLedger, 1),
        streamId: '1',
        contractId: STREAM_CONTRACT_ID,
        type: 'created',
        ledger: createdLedger,
        ledgerClosedAt: new Date((now - 30 * DAY) * 1000),
        txHash: 'a'.repeat(64),
        txIndex: 1,
        eventIndex: 1,
        payload: {
          employer: owner,
          receiver: alice,
          token: TUSDC_CONTRACT_ID,
          deposit: tokens(12_000),
          start: now - 30 * DAY,
          cliff: now - 15 * DAY,
          end: now + 335 * DAY,
        },
      },
      {
        id: eventId(createdLedger + 1, 1),
        streamId: '2',
        contractId: STREAM_CONTRACT_ID,
        type: 'created',
        ledger: createdLedger + 1,
        ledgerClosedAt: new Date((now - 10 * DAY) * 1000),
        txHash: 'b'.repeat(64),
        txIndex: 1,
        eventIndex: 1,
        payload: {
          employer: owner,
          receiver: bob,
          token: TUSDC_CONTRACT_ID,
          deposit: tokens(6_000),
          start: now - 10 * DAY,
          cliff: now - 10 * DAY,
          end: now + 170 * DAY,
        },
      },
      {
        id: eventId(createdLedger + 2, 1),
        streamId: '1',
        contractId: STREAM_CONTRACT_ID,
        type: 'withdrawn',
        ledger: createdLedger + 2,
        ledgerClosedAt: new Date((now - 5 * DAY) * 1000),
        txHash: 'c'.repeat(64),
        txIndex: 1,
        eventIndex: 1,
        payload: { withdrawn: tokens(3_000), timestamp: now - 5 * DAY },
      },
    ],
    skipDuplicates: true,
  });

  await prisma.indexerCursor.upsert({
    where: { contractId: STREAM_CONTRACT_ID },
    update: {},
    create: { contractId: STREAM_CONTRACT_ID, lastLedger: createdLedger + 2 },
  });

  const existingRun = await prisma.payrollRun.findFirst({
    where: { orgId: org.id, sourceName: DEMO_RUN_SOURCE },
  });

  if (!existingRun) {
    const chunkSize = 5;
    const items = [
      { wallet: alice, amount: tokens(12_000), name: 'Alice', email: 'alice@example.com' },
      { wallet: bob, amount: tokens(6_000), name: 'Bob', email: 'bob@example.com' },
    ];

    await prisma.$transaction(async (tx) => {
      const run = await tx.payrollRun.create({
        data: {
          orgId: org.id,
          createdBy: owner,
          token: TUSDC_CONTRACT_ID,
          funder: owner,
          status: 'DRAFT',
          chunkSize,
          itemCount: items.length,
          totalAmount: tokens(18_000),
          sourceName: DEMO_RUN_SOURCE,
        },
      });

      await tx.payrollRunItem.createMany({
        data: items.map((item, index) => ({
          runId: run.id,
          rowIndex: index + 1,
          wallet: item.wallet,
          amount: item.amount,
          startTime: now - 30 * DAY,
          cliffTime: now - 30 * DAY,
          endTime: now + 335 * DAY,
          name: item.name,
          email: item.email,
          warnings: [],
        })),
      });

      await tx.payrollChunk.create({
        data: { runId: run.id, chunk: 1, status: 'PENDING', itemCount: items.length },
      });
    });
  }

  console.log('Seed complete:');
  console.log(`  organization  ${org.name} (${org.id})`);
  console.log(`  members       ${memberships.length}`);
  console.log(`  streams       2 (employer ${owner})`);
  console.log(`  payroll run   ${existingRun ? 'already present' : 'created'} (${DEMO_RUN_SOURCE})`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
