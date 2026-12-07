import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';
import i18n, { changeAppLanguage, i18nReady } from '@/i18n';
import { ApiError } from '@/lib/api-error';
import * as api from '@/api/deployment';
import * as federationApi from '@/api/federation';
import { DeploymentPage } from './deployment-page';
import { ConfirmEdgePage } from './confirm-edge-page';

vi.mock('@/api/deployment', () => ({
  getDeploymentStatus: vi.fn(),
  bindDeploymentIdentity: vi.fn(),
  applyEdgeConfig: vi.fn(),
  confirmEdgeApply: vi.fn(),
  rollbackEdgeConfig: vi.fn(),
  preflightDeploymentDns: vi.fn(),
}));

vi.mock('@/api/federation', () => ({
  recognizeFederationPeerStream: vi.fn(),
}));

const config: api.EdgeConfig = {
  mode: 'bootstrap',
  webDomain: null,
  lanDomain: null,
  httpsPort: 7667,
  tls: { mode: 'internal', acmeEmail: null, dnsProvider: null },
  clientCerts: false,
  adminLanOnly: false,
  bootstrapPort: 7667,
  bootstrapAccess: 'all',
  updatedAt: 0,
};

function configureDeployed(mode: api.EdgeMode = 'standard') {
  vi.mocked(api.getDeploymentStatus).mockResolvedValue({
    identity: { bound: true, domain: 'chat.example.com' },
    edge: {
      config: {
        ...config,
        mode,
        webDomain: 'chat.example.com',
        httpsPort: mode === 'standard' ? 443 : 7667,
        tls: { mode: 'acme-http', acmeEmail: null, dnsProvider: null },
      },
      lastKnownGood: config,
      pendingApply: null,
      dnsCredentials: { configured: false, provider: null, fields: [] },
      caddyReachable: mode !== 'behind-proxy',
    },
    federation: { available: true, unbound: false, domain: 'chat.example.com' },
  });
}

function renderPage(page: React.ReactNode) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>{page}</MemoryRouter>
    </I18nextProvider>,
  );
}

beforeEach(async () => {
  vi.resetAllMocks();
  await i18nReady;
  await changeAppLanguage('en');
  window.location.hash = '';
  vi.mocked(api.getDeploymentStatus).mockResolvedValue({
    identity: { bound: false, domain: null },
    edge: {
      config,
      lastKnownGood: config,
      pendingApply: null,
      dnsCredentials: { configured: false, provider: null, fields: [] },
      caddyReachable: true,
    },
    federation: { available: false, unbound: true, domain: null },
  });
});

afterEach(() => {
  cleanup();
  window.location.hash = '';
});

describe('deployment confirmation failures', () => {
  it('keeps server diagnostics visible inside the confirmation dialog', async () => {
    vi.mocked(api.applyEdgeConfig).mockResolvedValue({
      applyId: 'test',
      confirmToken: 'token',
      config,
      previousConfig: config,
      createdAt: Date.now(),
      deadlineAt: Date.now() + 60000,
    });
    vi.mocked(api.confirmEdgeApply).mockRejectedValue(
      new ApiError(10000, 'apply expired', 200),
    );
    renderPage(<DeploymentPage />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Apply & Verify' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Confirm New Edge Configuration',
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Confirm Now' }),
    );
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'apply expired',
    );
    expect(api.confirmEdgeApply).toHaveBeenCalledWith({
      applyId: 'test',
      confirmToken: 'token',
    });
  });

  it('submits the link token and preserves server diagnostics on the standalone page', async () => {
    window.location.hash = '#apply.token';
    vi.mocked(api.confirmEdgeApply).mockRejectedValue(
      new ApiError(10000, 'apply expired', 200),
    );
    renderPage(<ConfirmEdgePage />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm New Configuration' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('apply expired');
    expect(api.confirmEdgeApply).toHaveBeenCalledWith({
      applyId: 'apply',
      confirmToken: 'token',
    });
  });

  it('adapts port and certificate options when switching network scenarios', async () => {
    renderPage(<DeploymentPage />);
    const standardCard = await screen.findByRole('radio', {
      name: /VPS \(Cloud Server\)/i,
    });
    fireEvent.click(standardCard);

    const httpRadio = screen.getByRole('radio', {
      name: /ACME HTTP-01/i,
    });
    expect(httpRadio).toHaveAttribute('aria-checked', 'true');

    // Switching to NAS hides HTTP-01 selector and directly shows DNS provider config
    fireEvent.click(
      screen.getByRole('radio', { name: /NAS \(Home Network\)/i }),
    );
    expect(
      screen.queryByRole('radio', { name: /ACME HTTP-01/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText(/DNS Provider/i)).toBeInTheDocument();
  });

  it('shows pending without success and only starts another bounded attempt on explicit retry', async () => {
    configureDeployed();
    vi.mocked(federationApi.recognizeFederationPeerStream)
      .mockResolvedValueOnce({
        domain: 'qifa.ai',
        status: 'pending',
        message: 'verification in progress',
      })
      .mockResolvedValueOnce({ domain: 'qifa.ai', status: 'recognized' });
    renderPage(<DeploymentPage />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Test Handshake with qifa.ai',
      }),
    );
    const result = await screen.findByRole('status');
    expect(result).toHaveTextContent('still pending');
    expect(result).toHaveTextContent('bounded wait has ended');
    expect(result).not.toHaveClass('border-emerald-500/30');
    expect(screen.queryByText(/succeeded/i)).not.toBeInTheDocument();
    expect(federationApi.recognizeFederationPeerStream).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Retry Handshake' }));
    expect(
      await screen.findByText(/Handshake with qifa.ai succeeded/),
    ).toBeInTheDocument();
    expect(federationApi.recognizeFederationPeerStream).toHaveBeenCalledTimes(
      2,
    );
  });

  it('explains administrator approval instead of treating it as verification timeout', async () => {
    configureDeployed();
    vi.mocked(federationApi.recognizeFederationPeerStream).mockResolvedValue({
      domain: 'qifa.ai',
      status: 'pending',
      message: 'waiting for administrator approval',
    });
    renderPage(<DeploymentPage />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Test Handshake with qifa.ai',
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'requires administrator approval',
    );
    expect(
      screen.queryByText(/bounded wait has ended/),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/succeeded/i)).not.toBeInTheDocument();
  });

  it('aborts a closed handshake and ignores its late result during a new attempt', async () => {
    configureDeployed();
    let finishOld!: (result: { domain: string; status: 'recognized' }) => void;
    vi.mocked(federationApi.recognizeFederationPeerStream)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishOld = resolve;
          }),
      )
      .mockImplementationOnce(async (_domain, opts) => {
        opts?.onStage?.('WAITING_PEER_VERIFICATION');
        return new Promise(() => {});
      });
    const view = renderPage(<DeploymentPage />);
    const start = await screen.findByRole('button', {
      name: 'Test Handshake with qifa.ai',
    });
    fireEvent.click(start);
    const signal = vi.mocked(federationApi.recognizeFederationPeerStream).mock
      .calls[0][1]?.signal;
    fireEvent.click(
      within(screen.getByRole('dialog')).getAllByRole('button', {
        name: 'Close',
      })[0],
    );
    expect(signal?.aborted).toBe(true);
    // A new attempt can start before the old transport settles.
    fireEvent.click(
      screen.getByRole('button', { name: 'Test Handshake with qifa.ai' }),
    );
    await act(async () =>
      finishOld({ domain: 'qifa.ai', status: 'recognized' }),
    );
    expect(screen.queryByText(/succeeded/i)).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'Waiting for qifa.ai to verify our domain & certificate…',
      ),
    ).toBeInTheDocument();
    view.unmount();
    expect(
      vi.mocked(federationApi.recognizeFederationPeerStream).mock.calls[1][1]
        ?.signal?.aborted,
    ).toBe(true);
  });

  it.each([
    { records: [] },
    {
      records: [
        { host: 'public.example.com', port: 443, priority: 0, weight: 0 },
      ],
    },
  ])(
    'shows reverse-proxy DNS evidence without inferring an external port or blocking apply: %j',
    async ({ records }) => {
      configureDeployed('behind-proxy');
      vi.mocked(api.preflightDeploymentDns).mockResolvedValue({
        domains: [{ domain: 'chat.example.com', a: [], aaaa: [], cname: [] }],
        srv: { query: '_somfp._tcp.chat.example.com', records },
      });
      renderPage(<DeploymentPage />);
      fireEvent.click(
        await screen.findByRole('button', { name: 'Apply & Verify' }),
      );
      const dialog = await screen.findByRole('dialog', {
        name: 'Confirm Configuration Apply',
      });
      await within(dialog).findByText('SRV · _somfp._tcp.chat.example.com');
      if (records.length)
        expect(
          within(dialog).getByText(/public.example.com:443/),
        ).toBeInTheDocument();
      else
        expect(within(dialog).getAllByText('No records found')).toHaveLength(2);
      expect(
        within(dialog).queryByText(/configured Caddy endpoint/),
      ).not.toBeInTheDocument();
      expect(within(dialog).queryByText(/has no A/)).not.toBeInTheDocument();
      const apply = within(dialog).getByRole('button', {
        name: 'Confirm & Apply',
      });
      expect(apply).not.toBeDisabled();
      fireEvent.click(apply);
      await waitFor(() => expect(api.applyEdgeConfig).toHaveBeenCalledOnce());
      expect(api.applyEdgeConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({
            mode: 'behind-proxy',
            httpsPort: 7667,
          }),
        }),
      );
    },
  );

  it.each([
    { host: 'other.example.com', port: 443, warning: true },
    { host: 'CHAT.EXAMPLE.COM.', port: 443, warning: false },
  ])(
    'compares managed Caddy SRV evidence using DNS name semantics: %j',
    async ({ host, port, warning }) => {
      configureDeployed();
      vi.mocked(api.preflightDeploymentDns).mockResolvedValue({
        domains: [],
        srv: {
          query: '_somfp._tcp.chat.example.com',
          records: [{ host, port, priority: 0, weight: 0 }],
        },
      });
      renderPage(<DeploymentPage />);
      fireEvent.click(
        await screen.findByRole('button', { name: 'Apply & Verify' }),
      );
      const dialog = await screen.findByRole('dialog', {
        name: 'Confirm Configuration Apply',
      });
      await within(dialog).findByText('SRV · _somfp._tcp.chat.example.com');
      expect(
        Boolean(within(dialog).queryByText(/configured Caddy endpoint/)),
      ).toBe(warning);
      expect(
        within(dialog).getByRole('button', { name: 'Confirm & Apply' }),
      ).not.toBeDisabled();
    },
  );

  it('triggers federation handshake with qifa.ai once domain and certificate are configured', async () => {
    vi.mocked(api.getDeploymentStatus).mockResolvedValue({
      identity: { bound: true, domain: 'chat.example.com' },
      edge: {
        config: {
          ...config,
          mode: 'standard',
          webDomain: 'chat.example.com',
          httpsPort: 443,
          tls: { mode: 'acme-http', acmeEmail: null, dnsProvider: null },
        },
        lastKnownGood: config,
        pendingApply: null,
        dnsCredentials: { configured: false, provider: null, fields: [] },
        caddyReachable: true,
      },
      federation: {
        available: true,
        unbound: false,
        domain: 'chat.example.com',
      },
    });
    vi.mocked(federationApi.recognizeFederationPeerStream).mockImplementation(
      async (_domain, opts) => {
        opts?.onStage?.('WAITING_PEER_VERIFICATION');
        return {
          domain: 'qifa.ai',
          status: 'recognized',
        } as never;
      },
    );

    renderPage(<DeploymentPage />);
    const handshakeBtn = await screen.findByRole('button', {
      name: 'Test Handshake with qifa.ai',
    });
    expect(handshakeBtn).not.toBeDisabled();
    fireEvent.click(handshakeBtn);

    expect(
      await screen.findByText(/Handshake with qifa\.ai succeeded/i),
    ).toBeInTheDocument();
    expect(federationApi.recognizeFederationPeerStream).toHaveBeenCalledWith(
      'qifa.ai',
      expect.objectContaining({
        onStage: expect.any(Function),
      }),
    );
  });
});
