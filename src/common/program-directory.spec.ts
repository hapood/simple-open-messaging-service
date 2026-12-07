import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import {
  programDirectory,
  programRootFromModuleUrl,
} from './program-directory.js';

afterEach(() => vi.restoreAllMocks());

describe('program resources', () => {
  it.each([
    'file:///opt/soms/src/common/program-directory.ts',
    'file:///opt/soms/dist/src/common/program-directory.js',
    'file:///opt/soms/dist/common/program-directory.js',
  ])('resolves the installed root for %s', (url) => {
    expect(programRootFromModuleUrl(url)).toBe('/opt/soms');
  });

  it('finds metadata, migrations and assets independently of instance cwd', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue('/instances/unrelated');
    expect(existsSync(programDirectory('database', 'migrations'))).toBe(true);
    expect(programDirectory('public')).toBe(`${programDirectory()}/public`);
    const pkg = JSON.parse(
      readFileSync(programDirectory('package.json'), 'utf8'),
    );
    const { SERVER_VERSION } = await import('./version.js');
    expect(SERVER_VERSION).toBe(pkg.version);
  });
});
