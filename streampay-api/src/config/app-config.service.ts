import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type StellarNetwork = 'testnet' | 'futurenet' | 'mainnet';

/** A token the API knows about, identified by its Stellar Asset Contract. */
export interface KnownToken {
  /** Human readable code, e.g. `TUSDC`. */
  code: string;
  /** SAC contract id (C...). */
  contractId: string;
  /** Classic issuer (G...), when known. Used for exact trustline checks. */
  issuer?: string;
}

/**
 * Typed, centralised access to configuration. Services never read `process.env`
 * directly and never type-cast a config key at the call site.
 */
@Injectable()
export class AppConfigService {
  constructor(private readonly config: ConfigService) {}

  private str(key: string, fallback = ''): string {
    const value = this.config.get<string>(key);
    return value === undefined || value === null || value === '' ? fallback : value;
  }

  private int(key: string, fallback: number): number {
    const raw = this.config.get<string>(key);
    if (raw === undefined || raw === null || raw === '') return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
  }

  private bool(key: string, fallback: boolean): boolean {
    const raw = this.config.get<string>(key);
    if (raw === undefined || raw === null || raw === '') return fallback;
    return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
  }

  get nodeEnv(): string {
    return this.str('NODE_ENV', 'development');
  }

  get isProduction(): boolean {
    return this.nodeEnv === 'production';
  }

  get port(): number {
    return this.int('PORT', 4200);
  }

  get corsOrigin(): string {
    return this.str('CORS_ORIGIN', '*');
  }

  get databaseUrl(): string {
    return this.str('DATABASE_URL');
  }

  // --- Stellar ---

  get network(): StellarNetwork {
    return this.str('STELLAR_NETWORK', 'testnet') as StellarNetwork;
  }

  get isTestnet(): boolean {
    return this.network !== 'mainnet';
  }

  get networkPassphrase(): string {
    return this.str('STELLAR_NETWORK_PASSPHRASE');
  }

  get rpcUrl(): string {
    return this.str('STELLAR_RPC_URL');
  }

  get horizonUrl(): string {
    return this.str('STELLAR_HORIZON_URL');
  }

  get streamContractId(): string {
    return this.str('STREAM_CONTRACT_ID');
  }

  /** Ledger to start from when the indexer has no cursor yet. */
  get streamContractStartLedger(): number | null {
    const raw = this.config.get<string>('STREAM_CONTRACT_START_LEDGER');
    if (raw === undefined || raw === null || raw === '') return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
  }

  get tokenDecimals(): number {
    return this.int('TOKEN_DECIMALS', 7);
  }

  get tokens(): KnownToken[] {
    const tokens: KnownToken[] = [];
    const tusdc = this.str('TUSDC_CONTRACT_ID');
    if (tusdc) {
      tokens.push({
        code: this.str('TUSDC_ASSET_CODE', 'TUSDC'),
        contractId: tusdc,
        issuer: this.str('TUSDC_ASSET_ISSUER') || undefined,
      });
    }
    const usdc = this.str('USDC_CONTRACT_ID');
    if (usdc) {
      tokens.push({
        code: this.str('USDC_ASSET_CODE', 'USDC'),
        contractId: usdc,
        issuer: this.str('USDC_ASSET_ISSUER') || undefined,
      });
    }
    return tokens;
  }

  tokenByContractId(contractId: string): KnownToken | undefined {
    return this.tokens.find((token) => token.contractId === contractId);
  }

  // --- Auth ---

  get jwtSecret(): string {
    return this.str('AUTH_JWT_SECRET');
  }

  get jwtTtl(): string {
    return this.str('AUTH_JWT_TTL', '7d');
  }

  get challengeTtlSeconds(): number {
    return this.int('AUTH_CHALLENGE_TTL_SECONDS', 300);
  }

  get homeDomain(): string {
    return this.str('AUTH_HOME_DOMAIN', 'localhost');
  }

  // --- Payroll ---

  get payrollChunkSize(): number {
    return Math.max(1, this.int('PAYROLL_CHUNK_SIZE', 20));
  }

  // --- Indexer ---

  get indexerEnabled(): boolean {
    return this.bool('INDEXER_ENABLED', true);
  }

  get indexerPollIntervalMs(): number {
    return Math.max(500, this.int('INDEXER_POLL_INTERVAL_MS', 5000));
  }

  // --- Faucet ---

  get faucetEnabled(): boolean {
    return this.bool('FAUCET_ENABLED', false);
  }

  /** Whole tokens handed out per faucet request. */
  get faucetAmount(): string {
    return this.str('FAUCET_AMOUNT', '1000');
  }

  get tusdcIssuerSecret(): string | null {
    return this.str('TUSDC_ISSUER_SECRET') || null;
  }
}
