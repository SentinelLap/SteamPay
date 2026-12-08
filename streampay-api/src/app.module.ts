import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { AppConfigModule } from './config/config.module';
import { validateEnv } from './config/env.validation';
import { PrismaModule } from './prisma/prisma.module';
import { StellarModule } from './stellar/stellar.module';
import { AuthModule } from './auth/auth.module';
import { OrgsModule } from './orgs/orgs.module';
import { PayrollModule } from './payroll/payroll.module';
import { StreamsModule } from './streams/streams.module';
import { ReportsModule } from './reports/reports.module';
import { FaucetModule } from './faucet/faucet.module';
import { IndexerModule } from './indexer/indexer.module';
import { HealthModule } from './health/health.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      envFilePath: ['.env'],
      validate: validateEnv,
    }),
    ScheduleModule.forRoot(),
    AppConfigModule,
    PrismaModule,
    StellarModule,
    AuthModule,
    OrgsModule,
    PayrollModule,
    StreamsModule,
    ReportsModule,
    FaucetModule,
    IndexerModule,
    HealthModule,
  ],
})
export class AppModule {}
