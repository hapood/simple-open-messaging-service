import { readDatabaseOptions } from '../../src/common/runtime-secret.js';

export type TestDatabaseOptions = ReturnType<typeof readDatabaseOptions>;

/** Preserve explicit driver settings while selecting one isolated database. */
export function testDatabaseOptions(
  base: TestDatabaseOptions,
  database: string,
): TestDatabaseOptions {
  return { ...base, database };
}
