import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { bigIntReplacer } from './common/json';
import { PrismaExceptionFilter } from './common/filters/prisma-exception.filter';
import { AppConfigService } from './config/app-config.service';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { cors: false });
  const config = app.get(AppConfigService);
  const logger = new Logger('Bootstrap');

  // Chain amounts are bigints; serialise them as decimal strings everywhere.
  app.getHttpAdapter().getInstance().set('json replacer', bigIntReplacer);

  const origins = config.corsOrigin
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  app.enableCors({
    origin: origins.includes('*') || origins.length === 0 ? true : origins,
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: false,
      transformOptions: { enableImplicitConversion: false },
    }),
  );
  app.useGlobalFilters(new PrismaExceptionFilter());

  const swaggerConfig = new DocumentBuilder()
    .setTitle('StreamPay API')
    .setDescription(
      'Indexer and REST API for StreamPay: real-time payroll and vesting streams on Stellar. ' +
        'Amounts are token base units as decimal strings; chain timestamps are unix seconds.',
    )
    .setVersion('0.1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'bearer')
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('docs', app, document, {
    jsonDocumentUrl: 'docs-json',
    swaggerOptions: { persistAuthorization: true },
  });

  await app.listen(config.port);
  logger.log(`StreamPay API listening on http://localhost:${config.port} (docs at /docs)`);
  logger.log(`Network: ${config.network} · stream contract: ${config.streamContractId}`);
}

void bootstrap();
