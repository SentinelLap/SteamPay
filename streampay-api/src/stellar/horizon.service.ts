import { Injectable, Logger } from '@nestjs/common';
import { Horizon, TransactionBuilder } from '@stellar/stellar-sdk';
import { AppConfigService } from '../config/app-config.service';

/** Result of checking whether a wallet can receive a given asset right now. */
export interface TrustlineCheck {
  address: string;
  /** The account exists on the network (is funded). */
  exists: boolean;
  /** The account has a trustline for the asset. */
  hasTrustline: boolean;
  code: string;
  issuer?: string;
  balance?: string;
  /** Set when the check itself failed; the caller must not warn in that case. */
  error?: string;
}

/** Reads accounts and trustlines from Horizon. */
@Injectable()
export class HorizonService {
  private readonly logger = new Logger(HorizonService.name);
  readonly server: Horizon.Server;

  constructor(private readonly config: AppConfigService) {
    this.server = new Horizon.Server(this.config.horizonUrl);
  }

  async getAccount(address: string): Promise<Horizon.AccountResponse | null> {
    try {
      return await this.server.loadAccount(address);
    } catch (error) {
      if (this.isNotFound(error)) return null;
      throw error;
    }
  }

  async accountExists(address: string): Promise<boolean> {
    return (await this.getAccount(address)) !== null;
  }

  /**
   * Whether `address` holds a trustline for `code` (and `issuer`, when known).
   * Advisory only: never throws, so payroll imports keep working when Horizon is down.
   */
  async checkTrustline(address: string, code: string, issuer?: string): Promise<TrustlineCheck> {
    try {
      const account = await this.getAccount(address);
      if (!account) {
        return { address, exists: false, hasTrustline: false, code, issuer };
      }

      const match = account.balances.find((balance) => {
        if (!('asset_code' in balance) || balance.asset_code !== code) return false;
        if (issuer && 'asset_issuer' in balance && balance.asset_issuer !== issuer) return false;
        return true;
      });

      return {
        address,
        exists: true,
        hasTrustline: Boolean(match),
        code,
        issuer,
        balance: match && 'balance' in match ? match.balance : undefined,
      };
    } catch (error) {
      this.logger.warn(`Trustline check for ${address} failed: ${(error as Error).message}`);
      return {
        address,
        exists: true,
        hasTrustline: true,
        code,
        issuer,
        error: (error as Error).message,
      };
    }
  }

  async submitTransaction(signedXdr: string): Promise<Horizon.HorizonApi.SubmitTransactionResponse> {
    const transaction = TransactionBuilder.fromXDR(signedXdr, this.config.networkPassphrase);
    return this.server.submitTransaction(transaction);
  }

  private isNotFound(error: unknown): boolean {
    const status = (error as { response?: { status?: number } }).response?.status;
    return status === 404;
  }
}
