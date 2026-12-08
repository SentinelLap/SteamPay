import { randomBytes } from 'node:crypto';
import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import {
  Account,
  BASE_FEE,
  FeeBumpTransaction,
  Keypair,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * SEP-10 style wallet sign-in. A challenge transaction — carrying a random nonce
 * and the auth home domain in two `manageData` operations — is signed by the
 * wallet and verified here. Nothing is ever submitted on-chain; challenges are
 * single-use and expire.
 */
@Injectable()
export class Sep10Service {
  static readonly MANAGE_DATA_NAME = 'streampay auth';
  static readonly WEB_AUTH_DOMAIN = 'web_auth_domain';

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {}

  async createChallenge(
    address: string,
  ): Promise<{ transaction: string; networkPassphrase: string; expiresAt: string }> {
    if (!StrKey.isValidEd25519PublicKey(address)) {
      throw new BadRequestException('Invalid Stellar account address');
    }

    await this.prisma.authChallenge.deleteMany({ where: { expiresAt: { lt: new Date() } } });

    const now = Math.floor(Date.now() / 1000);
    const ttl = this.config.challengeTtlSeconds;
    const nonce = randomBytes(32).toString('hex');
    const expiresAt = new Date((now + ttl) * 1000);

    await this.prisma.authChallenge.create({ data: { address, nonce, expiresAt } });

    return {
      transaction: this.buildChallengeTransaction(address, nonce, now, ttl),
      networkPassphrase: this.config.networkPassphrase,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async verifyChallenge(signedXdr: string): Promise<{ address: string; challengeId: string }> {
    const tx = this.parseTransaction(signedXdr);

    const nonce = Sep10Service.extractNonce(tx);
    if (!nonce) {
      throw new UnauthorizedException('Invalid challenge transaction');
    }

    const challenge = await this.prisma.authChallenge.findUnique({ where: { nonce } });
    if (!challenge) {
      throw new UnauthorizedException('Challenge not found');
    }
    if (challenge.usedAt) {
      throw new UnauthorizedException('Challenge already used');
    }
    if (challenge.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('Challenge expired');
    }

    const now = Math.floor(Date.now() / 1000);
    if (!Sep10Service.isWithinTimeBounds(tx, now)) {
      throw new UnauthorizedException('Challenge expired');
    }

    if (!Sep10Service.verifySignature(tx, challenge.address)) {
      throw new UnauthorizedException('Signature verification failed');
    }

    await this.prisma.authChallenge.update({
      where: { id: challenge.id },
      data: { usedAt: new Date() },
    });

    return { address: challenge.address, challengeId: challenge.id };
  }

  /** Builds the unsigned challenge transaction the wallet signs. */
  buildChallengeTransaction(address: string, nonce: string, now: number, ttl: number): string {
    const source = new Account(address, '0');
    const tx = new TransactionBuilder(source, {
      fee: BASE_FEE,
      networkPassphrase: this.config.networkPassphrase,
    })
      .addOperation(Operation.manageData({ name: Sep10Service.MANAGE_DATA_NAME, value: nonce }))
      .addOperation(
        Operation.manageData({ name: Sep10Service.WEB_AUTH_DOMAIN, value: this.config.homeDomain }),
      )
      .setTimebounds(now, now + ttl)
      .build();

    return tx.toXDR();
  }

  /** Parses the signed envelope, rejecting fee-bumps and malformed XDR. */
  private parseTransaction(signedXdr: string): Transaction {
    let parsed: Transaction | FeeBumpTransaction;
    try {
      parsed = TransactionBuilder.fromXDR(signedXdr, this.config.networkPassphrase);
    } catch {
      throw new UnauthorizedException('Invalid challenge transaction');
    }

    if (parsed instanceof FeeBumpTransaction) {
      throw new UnauthorizedException('Invalid challenge transaction');
    }

    return parsed;
  }

  /**
   * A valid challenge has exactly two operations; the first is the `manageData`
   * op holding a non-empty nonce. Returns the nonce, or `null` when malformed.
   */
  static extractNonce(tx: Transaction): string | null {
    const operations = tx.operations;
    if (operations.length !== 2) {
      return null;
    }

    const op = operations[0] as unknown as { type?: string; name?: string; value?: unknown };
    if (op.type !== 'manageData' || op.name !== Sep10Service.MANAGE_DATA_NAME) {
      return null;
    }

    const raw = op.value;
    let nonce: string;
    if (typeof raw === 'string') {
      nonce = raw;
    } else if (Buffer.isBuffer(raw)) {
      nonce = raw.toString('utf8');
    } else {
      return null;
    }

    return nonce.length > 0 ? nonce : null;
  }

  /** `now` must fall within the transaction's `[minTime, maxTime]` window. */
  static isWithinTimeBounds(tx: Transaction, now: number): boolean {
    const bounds = tx.timeBounds;
    if (!bounds) {
      return false;
    }

    const min = Number(bounds.minTime);
    const max = Number(bounds.maxTime);
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      return false;
    }

    return now >= min && now <= max;
  }

  /** True when the transaction is sourced by `address` and signed by its key. */
  static verifySignature(tx: Transaction, address: string): boolean {
    if (tx.source !== address) {
      return false;
    }

    const keypair = Keypair.fromPublicKey(address);
    const hash = tx.hash();

    return tx.signatures.some((signature) => {
      try {
        return keypair.verify(hash, signature.signature());
      } catch {
        return false;
      }
    });
  }
}
