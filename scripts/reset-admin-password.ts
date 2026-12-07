import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { databaseSchema } from '../src/database/database-schema.js';
import { resetBootstrapPassword } from '../src/admin/reset-bootstrap-password.js';
import {
  PASSWORD_PATTERN,
  PASSWORD_PATTERN_MESSAGE,
} from '../src/common/password-policy.js';
import { PasswordHasher } from '../src/auth/password-hasher.service.js';
import { readDatabaseOptions } from '../src/common/runtime-secret.js';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks)
    .toString('utf8')
    .replace(/\r?\n$/, '');
}

const password = await readStdin();
if (!PASSWORD_PATTERN.test(password)) {
  throw new Error(PASSWORD_PATTERN_MESSAGE);
}
const hash = await new PasswordHasher().hash(password);
const pool = new Pool(readDatabaseOptions());
try {
  await resetBootstrapPassword(
    drizzle({ client: pool, schema: databaseSchema }),
    hash,
  );
  console.log('admin password reset; change it after the next login');
} finally {
  await pool.end();
}
