import { readFile } from 'node:fs/promises';
import { acceptanceParent } from '../topology.mjs';
import { connectP2pAuditDatabases, closeP2pAuditDatabases } from './audit.mjs';
import {
  readFederationAuditSnapshot,
  compareFederationSnapshot,
} from './final-audit.mjs';

// Read-only diagnostic for an interrupted run. It does not claim completed workload coverage
// and does not trigger lazy profile materialization through client APIs.
async function main() {
  // --acceptance=<lab parent> selects the container topology; the
  // diagnostic still takes exactly one run journal.
  const args = process.argv
    .slice(2)
    .filter((argument) => !argument.startsWith('--acceptance='));
  if (args.length !== 1)
    throw new Error(
      'usage: node audit-run.mjs <operations.json> --acceptance=<lab parent>',
    );
  acceptanceParent();
  const log = JSON.parse(await readFile(args[0], 'utf8'));
  const connections = await connectP2pAuditDatabases();
  try {
    const snapshot = await readFederationAuditSnapshot(connections, log);
    const result = compareFederationSnapshot({
      log,
      ...snapshot,
      enforceCoverage: false,
      validateProfiles: false,
    });
    console.log(
      JSON.stringify(
        {
          mode: 'READ_ONLY_DIAGNOSTIC',
          passed: result.passed,
          failures: result.failures,
          messageSets: result.messageSets,
        },
        null,
        2,
      ),
    );
    if (!result.passed) process.exitCode = 1;
  } finally {
    await closeP2pAuditDatabases(connections);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
