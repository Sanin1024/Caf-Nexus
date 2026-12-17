import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = resolve(apiRoot, '.env.test.local');
const containerName = 'cafenexus-test-postgres';

const loaded = dotenv.config({
  path: envFile,
  override: true
});

if (loaded.error) {
  throw new Error('Cannot load the isolated test database configuration.');
}

const databaseUrl = new URL(process.env.DATABASE_URL ?? '');

if (
  databaseUrl.protocol !== 'postgresql:' ||
  databaseUrl.hostname !== '127.0.0.1' ||
  databaseUrl.port !== '5443' ||
  databaseUrl.username !== 'cafenexus_test' ||
  databaseUrl.pathname !== '/cafenexus_test' ||
  databaseUrl.searchParams.get('schema') !== 'public'
) {
  throw new Error('Unsafe test database URL. Expected only localhost:5443/cafenexus_test.');
}

function run(command, args, label) {
  console.log(`\n========== ${label} ==========`);

  const result = spawnSync(command, args, {
    cwd: apiRoot,
    env: process.env,
    stdio: 'inherit',
    windowsHide: true
  });

  if (result.error) {
    throw new Error(`${label} could not start: ${result.error.message}`);
  }

  if (result.status !== 0) {
    throw new Error(`${label} failed with exit code ${result.status}.`);
  }
}

const container = spawnSync(
  'docker',
  [
    'inspect',
    '--format',
    '{{ index .Config.Labels "com.cafenexus.environment" }}|{{ .State.Health.Status }}',
    containerName
  ],
  { encoding: 'utf8', windowsHide: true }
);

if (
  container.error ||
  container.status !== 0 ||
  container.stdout.trim() !== 'test|healthy'
) {
  throw new Error('The dedicated CaféNexus test PostgreSQL container is not healthy.');
}

const portMapping = spawnSync(
  'docker',
  ['port', containerName, '5432/tcp'],
  { encoding: 'utf8', windowsHide: true }
);

if (
  portMapping.error ||
  portMapping.status !== 0 ||
  !portMapping.stdout.includes('127.0.0.1:5443')
) {
  throw new Error('Test database port mapping verification failed.');
}

process.env.NODE_ENV = 'test';
process.env.HOST = '127.0.0.1';
process.env.PORT = '4107';
process.env.CORS_ORIGINS = '';
process.env.JWT_SECRET = randomBytes(64).toString('base64url');
process.env.BOOTSTRAP_SECRET = randomBytes(48).toString('base64url');

console.log('Test database identity: cafenexus_test');
console.log('Test database address: 127.0.0.1:5443');
console.log('Development database is not a permitted target.');
console.log('Temporary authentication secrets generated.');

const prismaCli = resolve(apiRoot, '../../node_modules/prisma/build/index.js');

run(
  process.execPath,
  [prismaCli, 'migrate', 'reset', '--force'],
  'RESET ISOLATED TEST DATABASE'
);

run(
  process.execPath,
  ['--import', 'tsx', '--test', 'tests/auth.integration.test.ts'],
  'AUTHENTICATION INTEGRATION TESTS'
);

console.log('\nCaféNexus integration tests completed successfully.');