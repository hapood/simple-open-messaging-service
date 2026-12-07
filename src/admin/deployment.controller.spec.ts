import { describe, expect, it, vi } from 'vitest';
import { DeploymentController } from './deployment.controller.js';
function fixture() {
  const config = { mode: 'standard', updatedAt: 1_800_000_000_000 };
  const deploymentIdentity = { stageDomain: vi.fn() };
  const edge = {
    apply: vi.fn(),
    confirm: vi.fn(
      async (_id: string, _token: string, activate: () => Promise<void>) => {
        await activate();
        return { config, identityCommitted: true };
      },
    ),
    rollback: vi.fn(),
  };
  const keypair = {
    activateConfirmedIdentity: vi.fn().mockResolvedValue(undefined),
  };
  const settings = { onModuleInit: vi.fn().mockResolvedValue(undefined) };
  return {
    config,
    deploymentIdentity,
    edge,
    keypair,
    settings,
    controller: new DeploymentController(
      deploymentIdentity as never,
      edge as never,
      keypair as never,
      settings as never,
    ),
  };
}
const confirmation = { applyId: 'apply', confirmToken: 'token' };
describe('Deployment confirmation activation', () => {
  it('normalizes external optional fields', async () => {
    const { controller, edge, config } = fixture();
    const result = {
      applyId: 'apply',
      confirmToken: 'token',
      config,
      previousConfig: config,
      createdAt: 1_800_000_000_000,
      deadlineAt: 1_800_000_120_000,
    };
    edge.apply.mockResolvedValue(result);
    const response = await controller.applyEdge({
      config: {
        mode: 'bootstrap',
        httpsPort: 7667,
        tls: { mode: 'internal' },
        clientCerts: false,
        bootstrapPort: 7667,
        bootstrapAccess: 'all',
      },
    });
    expect(response).toEqual(result);
    expect(edge.apply).toHaveBeenCalledWith({
      config: {
        mode: 'bootstrap',
        httpsPort: 7667,
        tls: { mode: 'internal', acmeEmail: null, dnsProvider: null },
        clientCerts: false,
        bootstrapPort: 7667,
        bootstrapAccess: 'all',
        webDomain: null,
        lanDomain: null,
        adminLanOnly: false,
      },
      dnsCredentials: null,
    });
  });
  it('stages without activating', async () => {
    const { controller, deploymentIdentity, keypair } = fixture();
    await controller.bindIdentity({ domain: 'example.com', force: true });
    expect(deploymentIdentity.stageDomain).toHaveBeenCalledWith('example.com', {
      forceRebind: true,
    });
    expect(keypair.activateConfirmedIdentity).not.toHaveBeenCalled();
  });
  it('activates only after the complete confirmation commit', async () => {
    const { controller, edge, keypair, settings, config } = fixture();
    const order: string[] = [];
    edge.confirm.mockImplementation(async (_id, _token, activate) => {
      order.push('commit');
      await activate();
      return { config, identityCommitted: true };
    });
    keypair.activateConfirmedIdentity.mockImplementation(async () => {
      order.push('activate');
    });
    settings.onModuleInit.mockImplementation(async () => {
      order.push('settings');
    });
    expect(await controller.confirmEdge(confirmation)).toBe(config);
    expect(order).toEqual(['commit', 'activate', 'settings']);
  });
  it('never activates a failed database confirmation', async () => {
    const { controller, edge, keypair } = fixture();
    edge.confirm.mockRejectedValue(new Error('transaction failed'));
    await expect(controller.confirmEdge(confirmation)).rejects.toThrow(
      'transaction failed',
    );
    expect(keypair.activateConfirmedIdentity).not.toHaveBeenCalled();
  });
  it('does not activate for edge-only changes', async () => {
    const { controller, edge, keypair, config } = fixture();
    edge.confirm.mockResolvedValue({ config, identityCommitted: false });
    await controller.confirmEdge(confirmation);
    expect(keypair.activateConfirmedIdentity).not.toHaveBeenCalled();
  });
  it.each(['activation', 'settings'])(
    'propagates %s failure to the edge activation coordinator',
    async (phase) => {
      const { controller, keypair, settings, edge } = fixture();
      (phase === 'activation'
        ? keypair.activateConfirmedIdentity
        : settings.onModuleInit
      ).mockRejectedValue(new Error('private detail'));
      await expect(controller.confirmEdge(confirmation)).rejects.toThrow(
        'private detail',
      );
      expect(edge.rollback).not.toHaveBeenCalled();
    },
  );
});
