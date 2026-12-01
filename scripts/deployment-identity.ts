/**
 * CLI for managing the installation's deployment identity domain in PostgreSQL.
 *
 * Usage:
 *   node dist/scripts/deployment-identity.js bind <domain> [--force]
 */
import 'dotenv/config';
import { Pool } from 'pg';
import { isValidSomfpDomain } from '../src/common/account.js';

function usage(): never {
  console.error(
    'Usage: node dist/scripts/deployment-identity.js bind <domain> [--force]',
  );
  process.exit(2);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const subcommand = args[0];
  if (subcommand !== 'bind') usage();

  const rawDomain = args[1];
  if (!rawDomain) usage();
  const force = args.includes('--force');

  const domain = rawDomain.trim().toLowerCase();
  if (!isValidSomfpDomain(domain)) {
    console.error(`Invalid SOMFP identity domain: '${rawDomain}'`);
    process.exit(1);
  }

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
  });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(907302)');
    const existing = await client.query<{ domain: string | null }>(
      'SELECT "domain" FROM "IdentityNamespace" WHERE "id" = 0',
    );

    if (existing.rowCount === 0) {
      await client.query(
        `INSERT INTO "IdentityNamespace" ("id", "domain", "rootPublicKey", "identityPinnedAt", "signingKeyCreatedAt")
         VALUES (0, $1, NULL, NULL, 0)`,
        [domain],
      );
      console.log(`Bound deployment identity domain: ${domain}`);
      await client.query(
        `INSERT INTO "SystemSetting" ("key", "value")
         VALUES ('publication', '{"phase":"unset"}')
         ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = NOW()`,
      );
    } else {
      const current = existing.rows[0]?.domain ?? null;
      if (current === domain) {
        console.log(`Deployment identity domain is already '${domain}'`);
      } else if (current !== null && !force) {
        throw new Error(
          `Deployment identity is already bound to '${current}'; pass --force to re-bind`,
        );
      } else {
        await client.query(
          'UPDATE "IdentityNamespace" SET "domain" = $1 WHERE "id" = 0',
          [domain],
        );
        if (current !== null) {
          await client.query(
            'UPDATE "Account" SET "updatedAt" = NOW() WHERE "namespaceId" = 0',
          );
          await client.query(
            `UPDATE "IdentityNamespace"
             SET "trustLevel" = 'degraded',
                 "remoteServiceReachable" = false,
                 "degradedAt" = NOW(),
                 "degradationReason" = 'local domain changed'
             WHERE "id" > 0 AND "active" = true AND "trustLevel" = 'available'`,
          );
        }
        await client.query(
          `INSERT INTO "SystemSetting" ("key", "value")
           VALUES ('publication', '{"phase":"unset"}')
           ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = NOW()`,
        );
        console.log(
          current
            ? `Re-bound deployment identity domain: ${current} -> ${domain}`
            : `Bound deployment identity domain: ${domain}`,
        );
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
