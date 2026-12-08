import { Global, Module } from '@nestjs/common';
import { HorizonService } from './horizon.service';
import { RpcService } from './rpc.service';

@Global()
@Module({
  providers: [RpcService, HorizonService],
  exports: [RpcService, HorizonService],
})
export class StellarModule {}
