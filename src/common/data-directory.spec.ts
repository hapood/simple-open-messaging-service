import { afterEach, describe, expect, it, vi } from 'vitest';
import { configDirectory, dataDirectory } from './data-directory.js';

afterEach(() => vi.restoreAllMocks());

describe('instance data directory', () => {
  it('anchors every mutable path to the instance working directory', () => {
    vi.spyOn(process, 'cwd').mockReturnValue('/instances/alpha');
    expect(dataDirectory()).toBe('/instances/alpha/data');
    expect(dataDirectory('uploads', 'avatar.png')).toBe(
      '/instances/alpha/data/uploads/avatar.png',
    );
  });

  it('uses the same root for configuration and responds to a different instance', () => {
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue('/instances/alpha');
    expect(configDirectory('vapid-key.json')).toBe(
      '/instances/alpha/data/vapid-key.json',
    );
    cwd.mockReturnValue('/instances/bravo');
    expect(configDirectory('vapid-key.json')).toBe(
      '/instances/bravo/data/vapid-key.json',
    );
    expect(configDirectory).toBe(dataDirectory);
  });
});
