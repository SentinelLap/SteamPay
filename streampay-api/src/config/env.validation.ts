/**
 * Validates the environment once, at boot. Required variables fail fast;
 * everything else falls back to sane defaults (see AppConfigService).
 */
const REQUIRED = ['DATABASE_URL', 'STELLAR_NETWORK_PASSPHRASE', 'STELLAR_RPC_URL', 'AUTH_JWT_SECRET'];

const NETWORKS = ['testnet', 'futurenet', 'mainnet'];

export function validateEnv(config: Record<string, unknown>): Record<string, unknown> {
  if (process.env.SKIP_ENV_VALIDATION === 'true' || config.SKIP_ENV_VALIDATION === 'true') {
    return config;
  }

  const errors: string[] = [];

  for (const key of REQUIRED) {
    const value = config[key];
    if (value === undefined || value === null || value === '') {
      errors.push(`${key} is required`);
    }
  }

  const network = (config.STELLAR_NETWORK as string) ?? 'testnet';
  if (!NETWORKS.includes(network)) {
    errors.push(`STELLAR_NETWORK must be one of ${NETWORKS.join(', ')}`);
  }

  const port = Number(config.PORT ?? 4200);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    errors.push('PORT must be a valid TCP port');
  }

  if (errors.length > 0) {
    throw new Error(`Invalid environment configuration:\n  - ${errors.join('\n  - ')}`);
  }

  return config;
}
