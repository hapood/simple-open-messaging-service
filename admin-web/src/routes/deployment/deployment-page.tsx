import { useEffect, useState } from 'react';
import {
  applyEdgeConfig,
  bindDeploymentIdentity,
  confirmEdgeApply,
  getDeploymentStatus,
  rollbackEdgeConfig,
  type DeploymentStatusResponse,
  type EdgeApplyResponse,
  type EdgeConfig,
  type EdgeDnsProvider,
  type EdgeMode,
  type EdgeTlsMode,
} from '@/api/deployment';

const DNS_PROVIDER_FIELDS: Record<
  EdgeDnsProvider,
  Array<{ key: string; label: string }>
> = {
  cloudflare: [{ key: 'apiToken', label: 'Cloudflare API Token' }],
  alidns: [
    { key: 'accessKeyId', label: 'Aliyun AccessKey ID' },
    { key: 'accessKeySecret', label: 'Aliyun AccessKey Secret' },
  ],
  dnspod: [{ key: 'apiToken', label: 'DNSPod API Token' }],
  route53: [
    { key: 'accessKeyId', label: 'AWS Access Key ID' },
    { key: 'secretAccessKey', label: 'AWS Secret Access Key' },
    { key: 'region', label: 'AWS Region (optional)' },
  ],
  duckdns: [{ key: 'apiToken', label: 'DuckDNS Token' }],
};

function computeTargetOrigin(
  config: Omit<EdgeConfig, 'updatedAt'>,
  identityDomain: string | null,
): string | null {
  if (config.mode === 'bootstrap' || config.mode === 'behind-proxy') {
    return null;
  }
  const host = config.adminLanOnly && config.lanDomain
    ? config.lanDomain
    : (config.webDomain?.trim() || identityDomain?.trim()) ?? '';
  if (!host) return null;
  if (config.mode === 'standard' || config.httpsPort === 443) {
    return `https://${host}`;
  }
  return `https://${host}:${config.httpsPort}`;
}

export function DeploymentPage() {
  const [status, setStatus] = useState<DeploymentStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Single primary domain (bound as identity domain & used as service domain)
  const [domainInput, setDomainInput] = useState('');
  const [lanEnabled, setLanEnabled] = useState(false);
  const [adminLanOnly, setAdminLanOnly] = useState(false);

  // Edge & TLS form
  const [mode, setMode] = useState<EdgeMode>('single-port');
  const [httpsPort, setHttpsPort] = useState(7667);
  const [tlsMode, setTlsMode] = useState<EdgeTlsMode>('internal');
  const [acmeEmail, setAcmeEmail] = useState('');
  const [dnsProvider, setDnsProvider] = useState<EdgeDnsProvider>('cloudflare');
  const [dnsValues, setDnsValues] = useState<Record<string, string>>({});
  const [applying, setApplying] = useState(false);

  // Pending apply confirmation state
  const [pending, setPending] = useState<EdgeApplyResponse | null>(null);
  const [remainingSec, setRemainingSec] = useState(0);
  const [confirming, setConfirming] = useState(false);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const data = await getDeploymentStatus();
      setStatus(data);
      const c = data.edge.config;
      setDomainInput(data.identity.domain ?? c.webDomain ?? '');
      setLanEnabled(Boolean(c.lanDomain));
      setAdminLanOnly(Boolean(c.lanDomain && c.adminLanOnly));
      setMode(c.mode);
      setHttpsPort(c.httpsPort);
      setTlsMode(c.tls.mode);
      setAcmeEmail(c.tls.acmeEmail ?? '');
      if (c.tls.dnsProvider) setDnsProvider(c.tls.dnsProvider);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load status');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    if (!pending) return;
    const tick = () => {
      const ms = new Date(pending.deadlineAt).getTime() - Date.now();
      const sec = Math.max(0, Math.ceil(ms / 1000));
      setRemainingSec(sec);
      if (sec === 0) {
        setPending(null);
        void refresh();
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [pending]);

  const normalizedDomain = domainInput.trim().toLowerCase();
  const derivedLanDomain =
    lanEnabled && normalizedDomain ? `lan.${normalizedDomain}` : null;

  async function handleApplyAll(e: React.FormEvent) {
    e.preventDefault();
    setApplying(true);
    setError(null);
    try {
      if (normalizedDomain && normalizedDomain !== status?.identity.domain) {
        await bindDeploymentIdentity({ domain: normalizedDomain });
      }
      const effectivePort = mode === 'standard' ? 443 : Number(httpsPort);
      const hasDnsInput =
        tlsMode === 'acme-dns' &&
        Object.values(dnsValues).some((v) => v.trim().length > 0);
      const res = await applyEdgeConfig({
        config: {
          mode,
          webDomain: normalizedDomain || null,
          lanDomain: derivedLanDomain,
          httpsPort: effectivePort,
          tls: {
            mode: tlsMode,
            acmeEmail: acmeEmail.trim() || null,
            dnsProvider: tlsMode === 'acme-dns' ? dnsProvider : null,
          },
          clientCerts: status?.edge.config.clientCerts ?? false,
          adminLanOnly: Boolean(derivedLanDomain && adminLanOnly),
          bootstrapPort: status?.edge.config.bootstrapPort ?? 7667,
          bootstrapAccess: status?.edge.config.bootstrapAccess ?? 'all',
        },
        dnsCredentials: hasDnsInput
          ? { provider: dnsProvider, values: dnsValues }
          : null,
      });
      setPending(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply configuration');
    } finally {
      setApplying(false);
    }
  }

  async function handleInlineConfirm() {
    if (!pending) return;
    setConfirming(true);
    setError(null);
    try {
      await confirmEdgeApply({
        applyId: pending.applyId,
        confirmToken: pending.confirmToken,
      });
      setPending(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Confirmation failed');
    } finally {
      setConfirming(false);
    }
  }

  async function handleRollback() {
    setError(null);
    try {
      await rollbackEdgeConfig();
      setPending(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rollback failed');
    }
  }

  const targetOrigin = pending
    ? computeTargetOrigin(pending.config, normalizedDomain || status?.identity.domain || null)
    : null;
  const originChanged = Boolean(
    targetOrigin && targetOrigin !== window.location.origin,
  );
  const confirmUrl =
    pending && targetOrigin
      ? `${targetOrigin}/admin/confirm-edge#${pending.applyId}.${pending.confirmToken}`
      : null;

  if (loading && !status) {
    return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold">Deployment &amp; Edge</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Configure your server domain, port, LAN access, and HTTPS certificates
          in one step.
        </p>
      </div>

      {error && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </div>
      )}

      <section className="rounded-xl border bg-card p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">
            Domain, Port &amp; Certificates
          </h2>
          <span className="text-xs text-muted-foreground">
            Caddy: {status?.edge.caddyReachable ? 'Connected' : 'Not reachable'}
          </span>
        </div>

        <form onSubmit={handleApplyAll} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block space-y-1 text-sm sm:col-span-2">
              <span className="font-medium">Domain</span>
              <input
                type="text"
                value={domainInput}
                onChange={(e) => setDomainInput(e.target.value)}
                placeholder="chat.example.com"
                className="w-full rounded-md border bg-background px-3 py-2"
                required={mode !== 'bootstrap'}
              />
            </label>

            <label className="block space-y-1 text-sm">
              <span className="font-medium">Edge Mode</span>
              <select
                value={mode}
                onChange={(e) => {
                  const next = e.target.value as EdgeMode;
                  setMode(next);
                  if (next === 'standard') setHttpsPort(443);
                  if (next === 'single-port' && httpsPort === 443) {
                    setHttpsPort(7667);
                  }
                }}
                className="w-full rounded-md border bg-background px-3 py-2"
              >
                <option value="single-port">Single-port (NAS / custom port)</option>
                <option value="standard">Standard (443)</option>
                <option value="behind-proxy">Behind reverse proxy</option>
                <option value="bootstrap">Bootstrap (self-signed)</option>
              </select>
            </label>

            <label className="block space-y-1 text-sm">
              <span className="font-medium">HTTPS Port</span>
              <input
                type="number"
                min={1}
                max={65535}
                value={mode === 'standard' ? 443 : httpsPort}
                disabled={mode === 'standard'}
                onChange={(e) => setHttpsPort(Number(e.target.value))}
                className="w-full rounded-md border bg-background px-3 py-2 disabled:opacity-60"
              />
            </label>
          </div>

          {normalizedDomain && mode !== 'bootstrap' && mode !== 'behind-proxy' && (
            <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={lanEnabled}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setLanEnabled(checked);
                    if (!checked) setAdminLanOnly(false);
                  }}
                />
                <span>
                  Enable LAN domain (
                  <span className="font-mono">lan.{normalizedDomain}</span>)
                </span>
              </label>

              {lanEnabled && (
                <label className="flex items-center gap-2 pl-6 text-sm">
                  <input
                    type="checkbox"
                    checked={adminLanOnly}
                    onChange={(e) => setAdminLanOnly(e.target.checked)}
                  />
                  <span>
                    Restrict Admin Console to LAN domain only (block{' '}
                    <span className="font-mono">/admin</span> on{' '}
                    <span className="font-mono">{normalizedDomain}</span>)
                  </span>
                </label>
              )}
            </div>
          )}

          {mode !== 'bootstrap' && mode !== 'behind-proxy' && (
            <div className="space-y-4 border-t pt-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="block space-y-1 text-sm">
                  <span className="font-medium">Certificate Mode</span>
                  <select
                    value={tlsMode}
                    onChange={(e) => setTlsMode(e.target.value as EdgeTlsMode)}
                    className="w-full rounded-md border bg-background px-3 py-2"
                  >
                    <option value="internal">Internal (self-signed)</option>
                    {mode === 'standard' && (
                      <option value="acme-http">ACME HTTP-01 (Automatic)</option>
                    )}
                    <option value="acme-dns">ACME DNS-01 (DNS Provider)</option>
                  </select>
                </label>

                {tlsMode !== 'internal' && (
                  <label className="block space-y-1 text-sm">
                    <span className="font-medium">ACME Email (optional)</span>
                    <input
                      type="email"
                      value={acmeEmail}
                      onChange={(e) => setAcmeEmail(e.target.value)}
                      placeholder="ops@example.com"
                      className="w-full rounded-md border bg-background px-3 py-2"
                    />
                  </label>
                )}
              </div>

              {tlsMode === 'acme-dns' && (
                <div className="space-y-3 rounded-lg border bg-muted/30 p-4">
                  <label className="block space-y-1 text-sm">
                    <span className="font-medium">DNS Provider</span>
                    <select
                      value={dnsProvider}
                      onChange={(e) => {
                        setDnsProvider(e.target.value as EdgeDnsProvider);
                        setDnsValues({});
                      }}
                      className="w-full rounded-md border bg-background px-3 py-2"
                    >
                      <option value="cloudflare">Cloudflare</option>
                      <option value="alidns">Aliyun DNS (AliDNS)</option>
                      <option value="dnspod">DNSPod (Tencent Cloud)</option>
                      <option value="route53">AWS Route 53</option>
                      <option value="duckdns">DuckDNS</option>
                    </select>
                  </label>

                  {status?.edge.dnsCredentials.configured &&
                    status.edge.dnsCredentials.provider === dnsProvider && (
                      <p className="text-xs text-muted-foreground">
                        Credentials already saved (
                        {status.edge.dnsCredentials.fields.join(', ')}). Leave
                        blank to keep existing values.
                      </p>
                    )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {DNS_PROVIDER_FIELDS[dnsProvider].map((field) => (
                      <label key={field.key} className="block space-y-1 text-sm">
                        <span className="font-medium">{field.label}</span>
                        <input
                          type="password"
                          autoComplete="off"
                          value={dnsValues[field.key] ?? ''}
                          onChange={(e) =>
                            setDnsValues((prev) => ({
                              ...prev,
                              [field.key]: e.target.value,
                            }))
                          }
                          className="w-full rounded-md border bg-background px-3 py-2"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={applying}
              className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {applying ? 'Applying…' : 'Apply & Verify'}
            </button>
          </div>
        </form>
      </section>

      {/* Step 2 Confirmation Modal */}
      {pending && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border bg-background p-6 shadow-lg">
            <h3 className="text-lg font-semibold">
              Confirm New Edge Configuration
            </h3>
            <p className="mt-2 text-sm text-muted-foreground">
              Auto-rollback in{' '}
              <span className="font-mono font-semibold text-foreground">
                {remainingSec}s
              </span>{' '}
              unless confirmed.
            </p>

            {originChanged && confirmUrl ? (
              <div className="mt-4 space-y-3">
                <p className="text-sm">
                  The admin address has changed. Keep this tab open and open the
                  new address in a new tab to verify connectivity and confirm:
                </p>
                <a
                  href={confirmUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block w-full rounded-md bg-primary px-4 py-2 text-center text-sm font-medium text-primary-foreground hover:opacity-90"
                >
                  Open New Address to Confirm ↗
                </a>
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                <p className="text-sm">
                  The admin address did not change. Confirm now to make this
                  configuration permanent.
                </p>
                <button
                  type="button"
                  onClick={handleInlineConfirm}
                  disabled={confirming}
                  className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {confirming ? 'Confirming…' : 'Confirm Now'}
                </button>
              </div>
            )}

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={handleRollback}
                className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
              >
                Rollback Immediately
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
