import { describe, expect, it, vi } from 'vitest';
import { SERVER_VERSION } from '../common/version.js';
import { PUBLIC_CONFIG } from '../config/public-config.js';
import { ClientCompatService } from './client-compat.service.js';

describe('ClientCompatService', () => {
  function fixture(
    origins = {
      primaryOrigin: null as string | null,
      lanOrigin: null as string | null,
    },
  ) {
    const identity = { getOriginInfo: vi.fn(async () => origins) };
    return new ClientCompatService(
      { getFirebaseConfig: () => null } as never,
      identity as never,
    );
  }
  it('reports version and public policy without configured entry points', async () => {
    const result = await fixture().compat();
    expect(result).toMatchObject({
      serverVersion: SERVER_VERSION,
      apiVersion: 1,
      ...PUBLIC_CONFIG,
      firebaseConfig: { configured: false },
    });
    expect(result).not.toHaveProperty('primaryOrigin');
    expect(result).not.toHaveProperty('lanOrigin');
    expect(result).not.toHaveProperty('compatible');
  });
  it('uses the authoritative database origin projection', async () => {
    const origins = {
      primaryOrigin: 'https://chat.example.com:8443',
      lanOrigin: 'https://lan.example.com:8443',
    };
    expect(await fixture(origins).compat()).toMatchObject(origins);
  });
});
