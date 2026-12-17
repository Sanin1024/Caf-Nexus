import 'dotenv/config';
import { z } from 'zod';

const EnvironmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().min(1).default('0.0.0.0'),
  DATABASE_URL: z.string().url(),
  JWT_SECRET: z.string().min(64),
  BOOTSTRAP_SECRET: z.string().min(32),
  CORS_ORIGINS: z.string().default(
    'http://localhost:8081,http://127.0.0.1:8081'
  )
});

const ParsedEnvironment = EnvironmentSchema.safeParse(process.env);

if (!ParsedEnvironment.success) {
  const Details = ParsedEnvironment.error.issues
    .map((Issue) => `${Issue.path.join('.') || 'environment'}: ${Issue.message}`)
    .join('\n');

  throw new Error(`Invalid API environment configuration:\n${Details}`);
}

export const env = {
  ...ParsedEnvironment.data,
  CORS_ORIGINS: ParsedEnvironment.data.CORS_ORIGINS
    .split(',')
    .map((Origin) => Origin.trim())
    .filter(Boolean)
};
