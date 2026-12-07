export function e2eTemplateDatabaseName(runId: string): string {
  if (!/^[a-z0-9]+$/.test(runId)) {
    throw new Error('E2E run ID must be non-empty lowercase alphanumeric');
  }
  return `soms_test_${runId}`;
}

export function e2eWorkerDatabaseName(
  runId: string,
  poolId: string,
  node?: 'a' | 'b' | 'c',
): string {
  if (!/^[0-9]+$/.test(poolId)) throw new Error('Invalid E2E worker pool ID');
  const base = `${e2eTemplateDatabaseName(runId)}_fork${poolId}`;
  return node ? `${base}_${node}` : base;
}
