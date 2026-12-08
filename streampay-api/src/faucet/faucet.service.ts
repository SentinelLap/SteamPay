import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Account, Asset, BASE_FEE, Keypair, Memo, Operation, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import { type KnownToken, AppConfigService } from '../config/app-config.service';
import { HorizonService } from '../stellar/horizon.service';

export interface FaucetAsset {
  code: string;
  contractId: string;
}

export interface FaucetInfo {
  enabled: boolean;
  network: string;
  asset: FaucetAsset | null;
  amount: string;
  issuer: string | null;
}

export interface FaucetResult {
  hash: string;
  to: string;
  amount: string;
  asset: FaucetAsset;
}

/** Testnet-only TUSDC faucet. Never exposes the issuer secret. */
@Injectable()
export class FaucetService {
  constructor(
    private readonly config: AppConfigService,
    private readonly horizon: HorizonService,
  ) {}

  info(): FaucetInfo {
    const tusdc = this.tusdc();
    return {
      enabled: this.config.faucetEnabled,
      network: this.config.network,
      asset: tusdc ? { code: tusdc.code, contractId: tusdc.contractId } : null,
      amount: this.config.faucetAmount,
      issuer: this.issuerAddress(),
    };
  }

  async send(address: string): Promise<FaucetResult> {
    if (!this.config.faucetEnabled) {
      throw new ServiceUnavailableException('Faucet is disabled');
    }
    if (!this.config.isTestnet) {
      throw new ForbiddenException('Faucet is only available on testnet');
    }

    const secret = this.config.tusdcIssuerSecret;
    if (!secret) {
      throw new ServiceUnavailableException('TUSDC_ISSUER_SECRET is not configured');
    }

    if (!StrKey.isValidEd25519PublicKey(address)) {
      throw new BadRequestException('Invalid Stellar address');
    }

    if (!(await this.horizon.accountExists(address))) {
      throw new BadRequestException('Destination account does not exist; fund it with friendbot first');
    }

    const tusdc = this.tusdc();
    if (!tusdc) {
      throw new ServiceUnavailableException('TUSDC is not configured');
    }

    const issuerKeypair = Keypair.fromSecret(secret);
    const source = issuerKeypair.publicKey();
    const asset = new Asset(tusdc.code, tusdc.issuer ?? source);

    const account = await this.horizon.getAccount(source);
    if (!account) {
      throw new ServiceUnavailableException('Faucet issuer account does not exist');
    }

    const transaction = new TransactionBuilder(new Account(source, account.sequenceNumber()), {
      fee: BASE_FEE,
      networkPassphrase: this.config.networkPassphrase,
    })
      .addOperation(
        Operation.payment({ destination: address, asset, amount: this.config.faucetAmount }),
      )
      .addMemo(Memo.text('streampay faucet'))
      .setTimeout(60)
      .build();

    transaction.sign(issuerKeypair);

    const response = await this.horizon.submitTransaction(transaction.toXDR());

    return {
      hash: response.hash,
      to: address,
      amount: this.config.faucetAmount,
      asset: { code: tusdc.code, contractId: tusdc.contractId },
    };
  }

  private tusdc(): KnownToken | undefined {
    return this.config.tokens.find((token) => token.code === 'TUSDC');
  }

  /** Public address of the configured issuer, or `null` when no usable secret exists. */
  private issuerAddress(): string | null {
    const secret = this.config.tusdcIssuerSecret;
    if (!secret) return null;
    try {
      return Keypair.fromSecret(secret).publicKey();
    } catch {
      return null;
    }
  }
}
