import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Account, Address, BASE_FEE, Contract, rpc, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { AppConfigService } from '../config/app-config.service';
import { HorizonService } from '../stellar/horizon.service';
import { RpcService } from '../stellar/rpc.service';
import { STREAM_CONTRACT_METHODS, StreamParamsInput, streamParamsToScVal } from './stream-contract';

/** Builds unsigned, simulated contract invocations for the wallet to sign. */
@Injectable()
export class ContractService {
  private readonly logger = new Logger(ContractService.name);

  constructor(
    private readonly config: AppConfigService,
    private readonly rpc: RpcService,
    private readonly horizon: HorizonService,
  ) {}

  get contractId(): string {
    return this.config.streamContractId;
  }

  /**
   * Builds the unsigned XDR of `batch_create(employer, streams)`.
   * The transaction is simulated, so the returned envelope already carries the
   * Soroban footprint, resource fees and auth entries — the wallet only signs it.
   */
  async buildBatchCreate(funder: string, streams: StreamParamsInput[]): Promise<string> {
    if (streams.length === 0) {
      throw new BadRequestException('A batch_create transaction needs at least one stream');
    }

    const args: xdr.ScVal[] = [
      new Address(funder).toScVal(),
      xdr.ScVal.scvVec(streams.map((stream) => streamParamsToScVal(stream))),
    ];

    return this.buildInvocation(funder, STREAM_CONTRACT_METHODS.batchCreate, args);
  }

  /** Builds, simulates and assembles an invocation; returns the unsigned XDR. */
  async buildInvocation(funder: string, method: string, args: xdr.ScVal[]): Promise<string> {
    const contract = new Contract(this.contractId);
    const source = new Account(funder, await this.loadSequence(funder));

    const transaction = new TransactionBuilder(source, {
      fee: BASE_FEE,
      networkPassphrase: this.config.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(300)
      .build();

    const simulation = await this.rpc.simulate(transaction);
    if (rpc.Api.isSimulationError(simulation)) {
      this.logger.warn(`Simulation of ${method} failed: ${simulation.error}`);
      throw new BadRequestException(`Simulation of ${method} failed: ${simulation.error}`);
    }

    const prepared = rpc.assembleTransaction(transaction, simulation).build();
    return prepared.toXDR();
  }

  private async loadSequence(address: string): Promise<string> {
    const account = await this.horizon.getAccount(address);
    if (!account) {
      throw new BadRequestException(
        `Account ${address} does not exist on ${this.config.network}; fund it before paying out`,
      );
    }
    return account.sequenceNumber();
  }
}
