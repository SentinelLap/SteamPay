import { config as loadEnv } from 'dotenv';

// Load the developer `.env` first, then fill in the values the integration suite
// needs. Anything already present in the environment wins.
loadEnv();

process.env.NODE_ENV = 'test';
// The suite builds services directly, but keep Nest's env validation out of the way
// for any test that boots a module.
process.env.SKIP_ENV_VALIDATION ??= 'true';

// Integration tests run against the dockerized Postgres from docker-compose
// (`docker compose up -d db`, published on 5442).
process.env.DATABASE_URL ??=
  'postgresql://streampay:streampay@localhost:5442/streampay?schema=public';

process.env.STELLAR_NETWORK ??= 'testnet';
process.env.STELLAR_NETWORK_PASSPHRASE ??= 'Test SDF Network ; September 2015';
process.env.STELLAR_RPC_URL ??= 'https://soroban-testnet.stellar.org';
process.env.AUTH_JWT_SECRET ??= 'integration-test-secret';

// Never let the indexer poll the network during tests.
process.env.INDEXER_ENABLED = 'false';
