import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Cloud,
  HardDrive,
  HelpCircle,
  Network,
  Radio,
  Wrench,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  recognizeFederationPeerStream,
  type FederationRecognizeStage,
} from '@/api/federation';
import type { FederationRecognizeResult } from '@/types/api';
import { isFederationSetupComplete } from './deployment-landing-redirect';
import { DeploymentError, type DeploymentFailure } from './deployment-error';
import {
  applyEdgeConfig,
  bindDeploymentIdentity,
  confirmEdgeApply,
  getDeploymentStatus,
  preflightDeploymentDns,
  rollbackEdgeConfig,
  type DeploymentStatusResponse,
  type EdgeApplyResponse,
  type EdgeConfig,
  type EdgeDnsProvider,
  type EdgeMode,
  type EdgeTlsMode,
  type PreflightDnsResponse,
} from '@/api/deployment';

const DNS_PROVIDER_FIELDS = {
  cloudflare: [{ key: 'apiToken', labelKey: 'deployment.fieldApiToken' }],
  alidns: [
    { key: 'accessKeyId', labelKey: 'deployment.fieldAccessKeyId' },
    { key: 'accessKeySecret', labelKey: 'deployment.fieldAccessKeySecret' },
  ],
  dnspod: [{ key: 'apiToken', labelKey: 'deployment.fieldApiToken' }],
  route53: [
    { key: 'accessKeyId', labelKey: 'deployment.fieldAwsAccessKeyId' },
    { key: 'secretAccessKey', labelKey: 'deployment.fieldAwsSecret' },
    { key: 'region', labelKey: 'deployment.fieldAwsRegion' },
  ],
  duckdns: [{ key: 'apiToken', labelKey: 'deployment.fieldDuckToken' }],
} as const satisfies Record<
  EdgeDnsProvider,
  ReadonlyArray<{ key: string; labelKey: string }>
>;

const EDGE_MODE_OPTIONS = [
  {
    value: 'standard',
    titleKey: 'deployment.modeStandardTitle',
    descKey: 'deployment.modeStandardDesc',
    icon: Cloud,
  },
  {
    value: 'single-port',
    titleKey: 'deployment.modeSinglePortTitle',
    descKey: 'deployment.modeSinglePortDesc',
    icon: HardDrive,
  },
  {
    value: 'bootstrap',
    titleKey: 'deployment.modeBootstrapTitle',
    descKey: 'deployment.modeBootstrapDesc',
    icon: Wrench,
  },
  {
    value: 'behind-proxy',
    titleKey: 'deployment.modeBehindProxyTitle',
    descKey: 'deployment.modeBehindProxyDesc',
    icon: Network,
  },
] as const;

const VPS_TLS_OPTIONS = [
  {
    value: 'acme-http',
    titleKey: 'deployment.tlsAcmeHttpTitle',
    descKey: 'deployment.tlsAcmeHttpDesc',
  },
  {
    value: 'acme-dns',
    titleKey: 'deployment.tlsAcmeDnsTitle',
    descKey: 'deployment.tlsAcmeDnsDesc',
  },
] as const;

function InfoTip({ text }: { text: string }) {
  return (
    <span className="group/tip relative inline-flex items-center align-middle">
      <button
        type="button"
        aria-label={text}
        className="inline-flex size-4 items-center justify-center rounded-full text-muted-foreground/70 hover:text-foreground focus:outline-none cursor-help"
      >
        <HelpCircle className="size-3.5" />
      </button>
      <span
        role="tooltip"
        className="pointer-events-none invisible absolute bottom-full left-1/2 z-30 mb-1.5 w-64 -translate-x-1/2 rounded-lg border bg-popover px-2.5 py-2 text-xs font-normal leading-relaxed text-popover-foreground shadow-md opacity-0 transition-opacity group-hover/tip:visible group-hover/tip:opacity-100 group-focus-within/tip:visible group-focus-within/tip:opacity-100"
      >
        {text}
      </span>
    </span>
  );
}

function computeTargetOrigin(
  config: Omit<EdgeConfig, 'updatedAt'>,
  identityDomain: string | null,
): string | null {
  if (config.mode === 'bootstrap' || config.mode === 'behind-proxy') {
    return null;
  }
  const host =
    config.adminLanOnly && config.lanDomain
      ? config.lanDomain
      : ((config.webDomain?.trim() || identityDomain?.trim()) ?? '');
  if (!host) return null;
  if (config.mode === 'standard' || config.httpsPort === 443) {
    return `https://${host}`;
  }
  return `https://${host}:${config.httpsPort}`;
}

function formatOrigin(host: string, mode: EdgeMode, port: number): string {
  if (mode === 'standard' || port === 443) {
    return `https://${host}`;
  }
  return `https://${host}:${port}`;
}

export function DeploymentPage() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<DeploymentStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<DeploymentFailure | null>(null);

  // Domain configuration: simple (single primary domain) vs advanced (independent identity/web/lan)
  const [advancedDomains, setAdvancedDomains] = useState(false);
  const [domainInput, setDomainInput] = useState('');
  const [webDomainInput, setWebDomainInput] = useState('');
  const [lanDomainInput, setLanDomainInput] = useState('');
  const [lanEnabled, setLanEnabled] = useState(false);
  const [adminLanOnly, setAdminLanOnly] = useState(false);

  // Edge & TLS form
  const [mode, setMode] = useState<EdgeMode>('single-port');
  const [httpsPort, setHttpsPort] = useState(7667);
  const [tlsMode, setTlsMode] = useState<EdgeTlsMode>('acme-dns');
  const [acmeEmail, setAcmeEmail] = useState('');
  const [dnsProvider, setDnsProvider] = useState<EdgeDnsProvider>('cloudflare');
  const [dnsValues, setDnsValues] = useState<Record<string, string>>({});
  const [applying, setApplying] = useState(false);

  // Pending apply confirmation state
  const [pending, setPending] = useState<EdgeApplyResponse | null>(null);
  const [remainingSec, setRemainingSec] = useState(0);
  const [confirming, setConfirming] = useState(false);

  // Handshake modal state (qifa.ai SSE)
  const [handshakeModalOpen, setHandshakeModalOpen] = useState(false);
  const [handshaking, setHandshaking] = useState(false);
  const [handshakeStage, setHandshakeStage] =
    useState<FederationRecognizeStage | null>(null);
  const [handshakeResult, setHandshakeResult] =
    useState<FederationRecognizeResult | null>(null);
  const [handshakeError, setHandshakeError] =
    useState<DeploymentFailure | null>(null);
  const handshakeAbortRef = useRef<AbortController | null>(null);

  // Pre-apply confirmation & DNS/SRV preflight modal state
  const [preflightOpen, setPreflightOpen] = useState(false);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [preflightResult, setPreflightResult] =
    useState<PreflightDnsResponse | null>(null);
  const [preflightError, setPreflightError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      handshakeAbortRef.current?.abort();
      handshakeAbortRef.current = null;
    };
  }, []);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const data = await getDeploymentStatus();
      setStatus(data);
      const c = data.edge.config;
      const idDomain = data.identity.domain ?? c.webDomain ?? '';
      const hasCustomSplit =
        Boolean(
          c.webDomain &&
            data.identity.domain &&
            c.webDomain !== data.identity.domain,
        ) ||
        Boolean(c.lanDomain && idDomain && c.lanDomain !== `lan.${idDomain}`);
      setAdvancedDomains(hasCustomSplit);
      setDomainInput(idDomain);
      setWebDomainInput(c.webDomain ?? idDomain);
      setLanDomainInput(c.lanDomain ?? '');
      setLanEnabled(Boolean(c.lanDomain));
      setAdminLanOnly(Boolean(c.lanDomain && c.adminLanOnly));
      setMode(c.mode);
      setHttpsPort(c.httpsPort);
      setTlsMode(c.tls.mode);
      setAcmeEmail(c.tls.acmeEmail ?? '');
      if (c.tls.dnsProvider) setDnsProvider(c.tls.dnsProvider);
    } catch (err) {
      setError({ messageKey: 'deployment.loadFailed', cause: err });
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
      const ms = pending.deadlineAt - Date.now();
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

  const normalizedIdentityDomain = domainInput.trim().toLowerCase();
  const normalizedWebDomain = advancedDomains
    ? webDomainInput.trim().toLowerCase()
    : normalizedIdentityDomain;
  const derivedLanDomain = advancedDomains
    ? lanDomainInput.trim().toLowerCase() || null
    : lanEnabled && normalizedIdentityDomain
      ? `lan.${normalizedIdentityDomain}`
      : null;
  const effectivePort = mode === 'standard' ? 443 : Number(httpsPort);
  const edgeManaged = mode === 'standard' || mode === 'single-port';
  const effectiveTlsMode: EdgeTlsMode =
    mode === 'bootstrap'
      ? 'internal'
      : mode === 'single-port'
        ? 'acme-dns'
        : mode === 'standard'
          ? tlsMode === 'acme-dns'
            ? 'acme-dns'
            : 'acme-http'
          : 'internal';

  const configuredDomains = Array.from(
    new Set(
      [normalizedIdentityDomain, normalizedWebDomain, derivedLanDomain].filter(
        (d): d is string => Boolean(d),
      ),
    ),
  );

  function handleSelectMode(next: EdgeMode) {
    setMode(next);
    if (next === 'standard') {
      setHttpsPort(443);
      if (tlsMode !== 'acme-dns') setTlsMode('acme-http');
    } else if (next === 'single-port') {
      if (httpsPort === 443) setHttpsPort(7667);
      setTlsMode('acme-dns');
    } else if (next === 'bootstrap') {
      setTlsMode('internal');
    }
  }

  async function executeApply() {
    setApplying(true);
    setError(null);
    try {
      if (
        normalizedIdentityDomain &&
        normalizedIdentityDomain !== status?.identity.domain
      ) {
        await bindDeploymentIdentity({ domain: normalizedIdentityDomain });
      }
      const hasDnsInput =
        effectiveTlsMode === 'acme-dns' &&
        Object.values(dnsValues).some((v) => v.trim().length > 0);
      const res = await applyEdgeConfig({
        config: {
          mode,
          webDomain: normalizedWebDomain || null,
          lanDomain: derivedLanDomain,
          httpsPort: effectivePort,
          tls: {
            mode: effectiveTlsMode,
            acmeEmail: acmeEmail.trim() || null,
            dnsProvider: effectiveTlsMode === 'acme-dns' ? dnsProvider : null,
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
      setPreflightOpen(false);
      setPending(res);
    } catch (err) {
      setPreflightOpen(false);
      setError({ messageKey: 'deployment.applyFailed', cause: err });
    } finally {
      setApplying(false);
    }
  }

  async function handleApplyAll(e: React.FormEvent) {
    e.preventDefault();
    if (mode === 'bootstrap') {
      await executeApply();
      return;
    }
    setPreflightOpen(true);
    setPreflightLoading(true);
    setPreflightResult(null);
    setPreflightError(null);
    try {
      const res = await preflightDeploymentDns({
        domains: configuredDomains,
        identityDomain: normalizedIdentityDomain || undefined,
      });
      setPreflightResult(res);
    } catch (err) {
      setPreflightError(
        err instanceof Error ? err.message : t('deployment.domainCheckFailed'),
      );
    } finally {
      setPreflightLoading(false);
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
      setError({ messageKey: 'deployment.confirmFailed', cause: err });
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
      setError({ messageKey: 'deployment.rollbackFailed', cause: err });
    }
  }

  async function handleHandshakeTest() {
    handshakeAbortRef.current?.abort();
    const controller = new AbortController();
    handshakeAbortRef.current = controller;
    setHandshakeModalOpen(true);
    setHandshaking(true);
    setHandshakeStage('DISCOVERING');
    setHandshakeError(null);
    setHandshakeResult(null);
    try {
      const result = await recognizeFederationPeerStream('qifa.ai', {
        signal: controller.signal,
        onStage: (stage) => {
          if (!controller.signal.aborted) setHandshakeStage(stage);
        },
      });
      if (!controller.signal.aborted) setHandshakeResult(result);
    } catch (err) {
      if (!controller.signal.aborted) {
        setHandshakeError({
          messageKey: 'deployment.handshakeFailed',
          cause: err,
        });
      }
    } finally {
      if (handshakeAbortRef.current === controller) {
        handshakeAbortRef.current = null;
        setHandshaking(false);
        setHandshakeStage(null);
      }
    }
  }

  function closeHandshakeModal() {
    handshakeAbortRef.current?.abort();
    handshakeAbortRef.current = null;
    setHandshaking(false);
    setHandshakeStage(null);
    setHandshakeModalOpen(false);
  }

  function handshakeStageLabel(stage: FederationRecognizeStage) {
    switch (stage) {
      case 'DISCOVERING':
        return t('deployment.handshakeStageDiscovering');
      case 'VERIFYING_IDENTITY':
        return t('deployment.handshakeStageVerifying');
      case 'CONNECTING':
        return t('deployment.handshakeStageConnecting');
      case 'WAITING_PEER_VERIFICATION':
        return t('deployment.handshakeStageWaitingPeer');
    }
  }

  const setupComplete = status ? isFederationSetupComplete(status) : false;

  const draftTargetOrigin = computeTargetOrigin(
    {
      mode,
      webDomain: normalizedWebDomain || null,
      lanDomain: derivedLanDomain,
      httpsPort: effectivePort,
      tls: {
        mode: effectiveTlsMode,
        acmeEmail: acmeEmail.trim() || null,
        dnsProvider: effectiveTlsMode === 'acme-dns' ? dnsProvider : null,
      },
      clientCerts: status?.edge.config.clientCerts ?? false,
      adminLanOnly: Boolean(derivedLanDomain && adminLanOnly),
      bootstrapPort: status?.edge.config.bootstrapPort ?? 7667,
      bootstrapAccess: status?.edge.config.bootstrapAccess ?? 'all',
    },
    normalizedIdentityDomain || status?.identity.domain || null,
  );
  const draftOriginWillChange = Boolean(
    draftTargetOrigin && draftTargetOrigin !== window.location.origin,
  );

  const previewUserUrl =
    mode === 'behind-proxy'
      ? t('deployment.previewProxyManaged')
      : mode === 'bootstrap'
        ? window.location.origin
        : normalizedWebDomain
          ? formatOrigin(normalizedWebDomain, mode, effectivePort)
          : t('deployment.previewNotSet');

  const previewAdminUrl =
    mode === 'behind-proxy'
      ? t('deployment.previewProxyManaged')
      : mode === 'bootstrap'
        ? `${window.location.origin}/admin/`
        : draftTargetOrigin
          ? `${draftTargetOrigin}/admin/`
          : t('deployment.previewNotSet');

  const targetOrigin = pending
    ? computeTargetOrigin(
        pending.config,
        normalizedIdentityDomain || status?.identity.domain || null,
      )
    : null;
  const originChanged = Boolean(
    targetOrigin && targetOrigin !== window.location.origin,
  );
  const confirmUrl =
    pending && targetOrigin
      ? `${targetOrigin}/admin/confirm-edge#${pending.applyId}.${pending.confirmToken}`
      : null;

  if (loading && !status) {
    return (
      <div className="p-6 text-sm text-muted-foreground">
        {t('deployment.loading')}
      </div>
    );
  }

  const activeModeOption =
    EDGE_MODE_OPTIONS.find((opt) => opt.value === mode) ?? EDGE_MODE_OPTIONS[0];

  return (
    <div className="mx-auto max-w-4xl space-y-5 pb-8">
      {/* Header Row: Title + Guide Link on Left, Handshake Test Action on Right */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">
            {t('deployment.title')}
          </h1>
          <Link
            to="/deployment/dns-guide"
            className="ai-shimmer-border group transition-shadow"
          >
            <span className="inline-flex items-center gap-1.5 rounded-full bg-card px-3 py-1 text-xs font-medium text-foreground transition-colors group-hover:bg-muted/80">
              <BookOpen className="size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
              <span>{t('deployment.dnsGuideLink')}</span>
            </span>
          </Link>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleHandshakeTest}
            disabled={handshaking || !setupComplete}
            title={
              !setupComplete ? t('deployment.handshakeNeedSetup') : undefined
            }
            className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-500/15 disabled:cursor-not-allowed disabled:opacity-45 dark:text-sky-200 cursor-pointer"
          >
            <Radio className="size-3.5 shrink-0" />
            <span>
              {handshaking
                ? t('deployment.handshakeRunning')
                : t('deployment.handshakeAction')}
            </span>
          </button>
        </div>
      </div>

      {/* Show Caddy alert only when unreachable */}
      {status && !status.edge.caddyReachable && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
        >
          <AlertTriangle className="size-4 shrink-0" />
          <span>{t('deployment.caddyUnreachable')}</span>
        </div>
      )}

      {error && !pending && <DeploymentError error={error} />}

      <form onSubmit={handleApplyAll} className="space-y-3">
        {/* Scenario Tabs (Icon + Title only) + Plain 1-line explanation below */}
        <div className="space-y-2">
          <div
            role="radiogroup"
            aria-label={t('deployment.edgeMode')}
            className="grid grid-cols-2 gap-2.5 lg:grid-cols-4"
          >
            {EDGE_MODE_OPTIONS.map((option) => {
              const selected = mode === option.value;
              const Icon = option.icon;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => handleSelectMode(option.value)}
                  className={cn(
                    'flex items-center gap-2.5 rounded-xl border px-3.5 py-3 text-left transition-all cursor-pointer',
                    selected
                      ? 'border-sky-500/60 bg-sky-500/10 ring-1 ring-sky-500/30 shadow-2xs'
                      : 'border-border bg-card hover:bg-muted/40',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors',
                      selected
                        ? 'bg-sky-600 text-white dark:bg-sky-500'
                        : 'bg-muted text-muted-foreground',
                    )}
                  >
                    <Icon className="size-4" />
                  </span>
                  <span className="min-w-0 truncate text-sm font-semibold">
                    {t(option.titleKey)}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="px-1 text-xs leading-relaxed text-muted-foreground">
            {t(activeModeOption.descKey)}
          </p>
        </div>

        {/* Unified Configuration Card */}
        <section className="rounded-xl border bg-card">
          <div className="divide-y divide-border">
            {/* Domain & Access Policy (hidden in local-only bootstrap mode) */}
            {mode !== 'bootstrap' && (
              <div className="p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="flex items-center gap-1.5 text-sm font-semibold">
                    <span>{t('deployment.sectionDomainTitle')}</span>
                    <InfoTip text={t('deployment.sectionDomainDesc')} />
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      if (!advancedDomains) {
                        if (!webDomainInput && domainInput) {
                          setWebDomainInput(domainInput);
                        }
                        if (!lanDomainInput && lanEnabled && domainInput) {
                          setLanDomainInput(
                            `lan.${domainInput.trim().toLowerCase()}`,
                          );
                        }
                        setAdvancedDomains(true);
                      } else {
                        setAdvancedDomains(false);
                      }
                    }}
                    className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400 cursor-pointer"
                  >
                    {!advancedDomains
                      ? t('deployment.domainModeAdvanced')
                      : t('deployment.domainModeSimple')}
                  </button>
                </div>

                <div className="mt-4 space-y-3">
                  {!advancedDomains ? (
                    <div className="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-[150px_1fr] sm:gap-4">
                      <label
                        htmlFor="deploy-identity-domain"
                        className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground"
                      >
                        <span>{t('deployment.identityDomain')}</span>
                        <InfoTip text={t('deployment.domainHint')} />
                      </label>
                      <input
                        id="deploy-identity-domain"
                        type="text"
                        value={domainInput}
                        onChange={(e) => setDomainInput(e.target.value)}
                        placeholder="example.com"
                        className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm"
                        required
                      />
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-[150px_1fr] sm:gap-4">
                        <label
                          htmlFor="deploy-identity-domain"
                          className="text-sm font-medium text-muted-foreground"
                        >
                          {t('deployment.identityDomain')}
                        </label>
                        <input
                          id="deploy-identity-domain"
                          type="text"
                          value={domainInput}
                          onChange={(e) => setDomainInput(e.target.value)}
                          placeholder="example.com"
                          className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm"
                          required
                        />
                      </div>
                      <div className="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-[150px_1fr] sm:gap-4">
                        <label
                          htmlFor="deploy-web-domain"
                          className="text-sm font-medium text-muted-foreground"
                        >
                          {t('deployment.webDomain')}
                        </label>
                        <input
                          id="deploy-web-domain"
                          type="text"
                          value={webDomainInput}
                          onChange={(e) => setWebDomainInput(e.target.value)}
                          placeholder="chat.example.com"
                          className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm"
                          required
                        />
                      </div>
                      <div className="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-[150px_1fr] sm:gap-4">
                        <label
                          htmlFor="deploy-lan-domain"
                          className="text-sm font-medium text-muted-foreground"
                        >
                          {t('deployment.lanDomainCustom')}
                        </label>
                        <input
                          id="deploy-lan-domain"
                          type="text"
                          value={lanDomainInput}
                          onChange={(e) => {
                            setLanDomainInput(e.target.value);
                            if (!e.target.value.trim()) setAdminLanOnly(false);
                          }}
                          placeholder="lan.example.com"
                          className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm"
                        />
                      </div>
                    </>
                  )}

                  {/* Flat, non-nested LAN & Admin isolation toggles */}
                  {edgeManaged && (
                    <div className="grid grid-cols-1 items-center gap-1.5 pt-1 sm:grid-cols-[150px_1fr] sm:gap-4">
                      <span className="text-sm font-medium text-muted-foreground">
                        {t('deployment.lanAccessTitle')}
                      </span>
                      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                        {!advancedDomains && (
                          <label
                            className={cn(
                              'flex items-center gap-2',
                              !normalizedIdentityDomain && 'opacity-50',
                            )}
                          >
                            <input
                              type="checkbox"
                              disabled={!normalizedIdentityDomain}
                              checked={
                                lanEnabled && Boolean(normalizedIdentityDomain)
                              }
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setLanEnabled(checked);
                                if (!checked) setAdminLanOnly(false);
                              }}
                            />
                            <span>
                              {t('deployment.lanEnable', {
                                domain: normalizedIdentityDomain
                                  ? `lan.${normalizedIdentityDomain}`
                                  : 'lan.example.com',
                              })}
                            </span>
                          </label>
                        )}

                        <label
                          className={cn(
                            'flex items-center gap-2',
                            !derivedLanDomain && 'opacity-50',
                          )}
                        >
                          <input
                            type="checkbox"
                            disabled={!derivedLanDomain}
                            checked={adminLanOnly && Boolean(derivedLanDomain)}
                            onChange={(e) => setAdminLanOnly(e.target.checked)}
                          />
                          <span>
                            {t('deployment.adminLanOnly', {
                              domain:
                                normalizedWebDomain ||
                                normalizedIdentityDomain ||
                                'example.com',
                            })}
                          </span>
                          <InfoTip
                            text={t('deployment.adminLanOnlyHint', {
                              domain: derivedLanDomain ?? 'lan.example.com',
                            })}
                          />
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Port Policy (hidden in local-only bootstrap mode) */}
            {mode !== 'bootstrap' && (
              <div className="p-5">
                <div className="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-[150px_1fr] sm:gap-4">
                  <label
                    htmlFor="deploy-https-port"
                    className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground"
                  >
                    <span>
                      {mode === 'behind-proxy'
                        ? t('deployment.portBehindProxyLabel')
                        : t('deployment.httpsPort')}
                    </span>
                    <InfoTip
                      text={
                        mode === 'standard'
                          ? t('deployment.portStandardNote')
                          : mode === 'single-port'
                            ? t('deployment.portSinglePortNote')
                            : t('deployment.portBehindProxyNote')
                      }
                    />
                  </label>
                  <input
                    id="deploy-https-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={effectivePort}
                    disabled={mode === 'standard'}
                    onChange={(e) => setHttpsPort(Number(e.target.value))}
                    className="w-full max-w-[200px] rounded-md border bg-background px-3 py-2 font-mono text-sm disabled:opacity-60"
                  />
                </div>
              </div>
            )}

            {/* Certificate Policy (only for VPS & NAS; no Internal option) */}
            {edgeManaged && (
              <div className="p-5">
                <h2 className="text-sm font-semibold">
                  {t('deployment.sectionTlsTitle')}
                </h2>

                <div className="mt-4 space-y-3">
                  {mode === 'standard' && (
                    <div className="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-[150px_1fr] sm:gap-4">
                      <span className="text-sm font-medium text-muted-foreground">
                        {t('deployment.certMode')}
                      </span>
                      <div
                        role="radiogroup"
                        aria-label={t('deployment.certMode')}
                        className="flex flex-wrap gap-2.5"
                      >
                        {VPS_TLS_OPTIONS.map((option) => {
                          const selected = effectiveTlsMode === option.value;
                          return (
                            <div
                              key={option.value}
                              className={cn(
                                'inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition-all',
                                selected
                                  ? 'border-sky-500/60 bg-sky-500/8 ring-1 ring-sky-500/25'
                                  : 'border-border bg-background hover:bg-muted/40',
                              )}
                            >
                              <button
                                type="button"
                                role="radio"
                                aria-checked={selected}
                                onClick={() => setTlsMode(option.value)}
                                className="inline-flex items-center gap-2 font-medium cursor-pointer"
                              >
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    'flex size-4 items-center justify-center rounded-full border',
                                    selected
                                      ? 'border-sky-600 dark:border-sky-400'
                                      : 'border-muted-foreground/50',
                                  )}
                                >
                                  {selected && (
                                    <span className="size-2 rounded-full bg-sky-600 dark:bg-sky-400" />
                                  )}
                                </span>
                                <span>{t(option.titleKey)}</span>
                              </button>
                              <InfoTip text={t(option.descKey)} />
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {effectiveTlsMode === 'acme-dns' && (
                    <>
                      <div className="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-[150px_1fr] sm:gap-4">
                        <label
                          htmlFor="deploy-dns-provider"
                          className="text-sm font-medium text-muted-foreground"
                        >
                          {t('deployment.dnsProvider')}
                        </label>
                        <select
                          id="deploy-dns-provider"
                          value={dnsProvider}
                          onChange={(e) => {
                            setDnsProvider(e.target.value as EdgeDnsProvider);
                            setDnsValues({});
                          }}
                          className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                        >
                          <option value="cloudflare">
                            {t('deployment.dnsCloudflare')}
                          </option>
                          <option value="alidns">
                            {t('deployment.dnsAlidns')}
                          </option>
                          <option value="dnspod">
                            {t('deployment.dnsDnspod')}
                          </option>
                          <option value="route53">
                            {t('deployment.dnsRoute53')}
                          </option>
                          <option value="duckdns">
                            {t('deployment.dnsDuckdns')}
                          </option>
                        </select>
                      </div>

                      {status?.edge.dnsCredentials.configured &&
                        status.edge.dnsCredentials.provider === dnsProvider && (
                          <div className="grid grid-cols-1 sm:grid-cols-[150px_1fr] sm:gap-4">
                            <span />
                            <p className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400">
                              <CheckCircle2 className="size-3.5 shrink-0" />
                              <span>
                                {t('deployment.dnsSaved', {
                                  fields:
                                    status.edge.dnsCredentials.fields.join(
                                      ', ',
                                    ),
                                })}
                              </span>
                            </p>
                          </div>
                        )}

                      {DNS_PROVIDER_FIELDS[dnsProvider].map((field) => (
                        <div
                          key={field.key}
                          className="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-[150px_1fr] sm:gap-4"
                        >
                          <label
                            htmlFor={`deploy-dns-${field.key}`}
                            className="text-sm font-medium text-muted-foreground"
                          >
                            {t(field.labelKey)}
                          </label>
                          <input
                            id={`deploy-dns-${field.key}`}
                            type="password"
                            autoComplete="off"
                            value={dnsValues[field.key] ?? ''}
                            onChange={(e) =>
                              setDnsValues((prev) => ({
                                ...prev,
                                [field.key]: e.target.value,
                              }))
                            }
                            className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                          />
                        </div>
                      ))}
                    </>
                  )}

                  <div className="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-[150px_1fr] sm:gap-4">
                    <label
                      htmlFor="deploy-acme-email"
                      className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground"
                    >
                      <span>{t('deployment.acmeEmail')}</span>
                      <InfoTip text={t('deployment.acmeEmailHint')} />
                    </label>
                    <input
                      id="deploy-acme-email"
                      type="email"
                      value={acmeEmail}
                      onChange={(e) => setAcmeEmail(e.target.value)}
                      placeholder="ops@example.com"
                      className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Footer: Submit */}
            <div className="flex items-center justify-end rounded-b-xl bg-muted/20 px-5 py-4">
              <button
                type="submit"
                disabled={applying}
                className="shrink-0 rounded-md bg-primary px-5 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {applying ? t('deployment.applying') : t('deployment.apply')}
              </button>
            </div>
          </div>
        </section>
      </form>

      {/* Federation Handshake SSE Modal */}
      {handshakeModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="handshake-modal-title"
            className="w-full max-w-md rounded-xl border bg-background p-6 shadow-lg"
          >
            <div className="flex items-center justify-between gap-2">
              <h3
                id="handshake-modal-title"
                className="flex items-center gap-2 text-base font-semibold"
              >
                <Radio className="size-4 text-sky-600 dark:text-sky-400" />
                <span>{t('deployment.handshakeModalTitle')}</span>
              </h3>
              <button
                type="button"
                onClick={closeHandshakeModal}
                aria-label={t('deployment.close')}
                className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              {handshaking && handshakeStage && (
                <div className="flex items-center gap-2.5 rounded-lg border border-sky-500/30 bg-sky-500/8 px-3.5 py-3 text-sm text-sky-800 dark:text-sky-200">
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 animate-pulse rounded-full bg-sky-500"
                  />
                  <span>{handshakeStageLabel(handshakeStage)}</span>
                </div>
              )}

              {handshakeResult && (
                <div
                  role="status"
                  className={cn(
                    'space-y-2 rounded-lg border px-3.5 py-3 text-sm',
                    handshakeResult.status === 'recognized'
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200',
                  )}
                >
                  <div className="flex items-center gap-2 font-medium">
                    {handshakeResult.status === 'recognized' ? (
                      <CheckCircle2 className="size-4 shrink-0" />
                    ) : (
                      <AlertTriangle className="size-4 shrink-0" />
                    )}
                    <span>
                      {handshakeResult.status === 'recognized'
                        ? t('deployment.handshakeSuccess', {
                            status: handshakeResult.status,
                          })
                        : t('deployment.handshakePending')}
                    </span>
                  </div>
                  {handshakeResult.status === 'pending' && (
                    <>
                      <p>
                        {handshakeResult.message === 'verification in progress'
                          ? t('deployment.handshakeWaitEnded')
                          : handshakeResult.message ===
                              'waiting for administrator approval'
                            ? t('deployment.handshakeApprovalPending')
                            : t('deployment.handshakePendingHint')}
                      </p>
                      {handshakeResult.message && (
                        <p className="break-words font-mono text-xs">
                          {handshakeResult.message}
                        </p>
                      )}
                    </>
                  )}
                  <Link
                    to="/federation/qifa.ai"
                    onClick={closeHandshakeModal}
                    className="inline-block text-xs font-semibold underline underline-offset-4"
                  >
                    {t('deployment.handshakeViewPeer')} →
                  </Link>
                </div>
              )}

              {handshakeError && <DeploymentError error={handshakeError} />}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              {!handshaking &&
                (handshakeResult?.status === 'pending' || handshakeError) && (
                  <button
                    type="button"
                    onClick={() => void handleHandshakeTest()}
                    className="rounded-md bg-primary px-3.5 py-1.5 text-sm text-primary-foreground hover:opacity-90 cursor-pointer"
                  >
                    {t('deployment.handshakeRetry')}
                  </button>
                )}
              <button
                type="button"
                onClick={closeHandshakeModal}
                className="rounded-md border px-3.5 py-1.5 text-sm hover:bg-muted cursor-pointer"
              >
                {t('deployment.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pre-Apply Confirmation & DNS/SRV Preflight Modal */}
      {preflightOpen &&
        (() => {
          const expectedHost = normalizedWebDomain || normalizedIdentityDomain;
          // Only managed Caddy modes supply evidence of the public listener port.
          // A reverse proxy can publish a different host and port independently.
          const needsSrv = edgeManaged && Boolean(normalizedIdentityDomain);
          const srvMatched = Boolean(
            preflightResult?.srv?.records.some(
              (r) =>
                r.host.toLowerCase().replace(/\.+$/, '') === expectedHost &&
                r.port === effectivePort,
            ),
          );
          const warnings: string[] = [];
          if (preflightResult && edgeManaged) {
            for (const d of preflightResult.domains) {
              if (
                d.a.length === 0 &&
                d.aaaa.length === 0 &&
                d.cname.length === 0
              ) {
                warnings.push(
                  t('deployment.preflightWarnNoDns', { domain: d.domain }),
                );
              }
            }
            if (needsSrv && !srvMatched) {
              warnings.push(
                t('deployment.preflightWarnSrvMismatch', {
                  identity: normalizedIdentityDomain,
                  host: expectedHost,
                  port: effectivePort,
                }),
              );
            }
          }

          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="preflight-modal-title"
                className="w-full max-w-xl rounded-xl border bg-background p-6 shadow-lg"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3
                    id="preflight-modal-title"
                    className="text-base font-semibold"
                  >
                    {t('deployment.preflightTitle')}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setPreflightOpen(false)}
                    aria-label={t('deployment.close')}
                    className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                  >
                    <X className="size-4" />
                  </button>
                </div>

                <div className="mt-4 max-h-[65vh] space-y-4 overflow-y-auto">
                  {/* Access URLs Summary */}
                  <div className="space-y-1.5 rounded-lg border bg-muted/25 p-3.5 text-xs">
                    <div className="flex justify-between gap-3">
                      <span className="text-muted-foreground">
                        {t('deployment.previewUserUrl')}
                      </span>
                      <span className="truncate font-mono font-medium">
                        {previewUserUrl}
                      </span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-muted-foreground">
                        {t('deployment.previewAdminUrl')}
                      </span>
                      <span className="truncate font-mono font-medium">
                        {previewAdminUrl}
                      </span>
                    </div>
                    {draftOriginWillChange && (
                      <p className="pt-1 text-amber-700 dark:text-amber-300">
                        {t('deployment.previewOriginChangeHint')}
                      </p>
                    )}
                  </div>

                  {/* DNS & SRV Preflight Results */}
                  {preflightLoading ? (
                    <div className="flex items-center gap-2 rounded-lg border px-3.5 py-3 text-xs text-muted-foreground">
                      <span
                        aria-hidden="true"
                        className="size-2 animate-pulse rounded-full bg-sky-500"
                      />
                      <span>{t('deployment.preflightRunning')}</span>
                    </div>
                  ) : preflightError ? (
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
                      {preflightError}
                    </div>
                  ) : preflightResult ? (
                    <div className="space-y-2.5">
                      {preflightResult.domains.map((item) => (
                        <div
                          key={item.domain}
                          className="rounded-lg border bg-card p-3 text-xs"
                        >
                          <div className="font-mono font-semibold">
                            {item.domain}
                          </div>
                          <div className="mt-1.5 space-y-1 font-mono text-[11px] text-muted-foreground">
                            {item.a.length > 0 && (
                              <div>A: {item.a.join(', ')}</div>
                            )}
                            {item.aaaa.length > 0 && (
                              <div>AAAA: {item.aaaa.join(', ')}</div>
                            )}
                            {item.cname.length > 0 && (
                              <div>CNAME: {item.cname.join(', ')}</div>
                            )}
                            {item.a.length === 0 &&
                              item.aaaa.length === 0 &&
                              item.cname.length === 0 && (
                                <div>{t('deployment.preflightNoRecords')}</div>
                              )}
                          </div>
                        </div>
                      ))}

                      {preflightResult.srv && (
                        <div className="rounded-lg border bg-card p-3 text-xs">
                          <div className="font-mono font-semibold">
                            SRV · {preflightResult.srv.query}
                          </div>
                          <div className="mt-1.5 space-y-1 font-mono text-[11px] text-muted-foreground">
                            {preflightResult.srv.records.length > 0 ? (
                              preflightResult.srv.records.map((r, i) => (
                                <div key={i}>
                                  {r.host}:{r.port} (prio {r.priority}, weight{' '}
                                  {r.weight})
                                </div>
                              ))
                            ) : (
                              <div>{t('deployment.preflightNoRecords')}</div>
                            )}
                          </div>
                        </div>
                      )}

                      {warnings.length > 0 && (
                        <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-900 dark:text-amber-200">
                          <div className="flex items-start gap-2">
                            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                            <div className="space-y-1">
                              {warnings.map((w, idx) => (
                                <p key={idx}>{w}</p>
                              ))}
                              <p className="text-amber-800/80 dark:text-amber-300/80">
                                {t('deployment.preflightWarnNote')}
                              </p>
                            </div>
                          </div>
                          <div className="pl-6">
                            <Link
                              to="/deployment/dns-guide"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-semibold underline underline-offset-4"
                            >
                              <span>{t('deployment.dnsGuideLink')}</span>
                              <span>↗</span>
                            </Link>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>

                <div className="mt-5 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPreflightOpen(false)}
                    className="rounded-md border px-3.5 py-1.5 text-sm hover:bg-muted cursor-pointer"
                  >
                    {t('deployment.preflightCancel')}
                  </button>
                  <button
                    type="button"
                    disabled={preflightLoading || applying}
                    onClick={() => void executeApply()}
                    className="rounded-md bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  >
                    {applying
                      ? t('deployment.applying')
                      : t('deployment.preflightConfirm')}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

      {/* Step 2 Confirmation Modal */}
      {pending && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="edge-confirm-title"
            className="w-full max-w-md rounded-xl border bg-background p-6 shadow-lg"
          >
            <h3 id="edge-confirm-title" className="text-lg font-semibold">
              {t('deployment.confirmTitle')}
            </h3>
            {error && <DeploymentError error={error} />}
            <p className="mt-2 text-sm text-muted-foreground">
              {t('deployment.rollbackIn', { seconds: remainingSec })}
            </p>

            {originChanged && confirmUrl ? (
              <div className="mt-4 space-y-3">
                <p className="text-sm">{t('deployment.originChanged')}</p>
                <a
                  href={confirmUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block w-full rounded-md bg-primary px-4 py-2 text-center text-sm font-medium text-primary-foreground hover:opacity-90"
                >
                  {t('deployment.openNew')} ↗
                </a>
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                <p className="text-sm">{t('deployment.originSame')}</p>
                <button
                  type="button"
                  onClick={handleInlineConfirm}
                  disabled={confirming}
                  className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {confirming
                    ? t('deployment.confirming')
                    : t('deployment.confirmNow')}
                </button>
              </div>
            )}

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={handleRollback}
                className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
              >
                {t('deployment.rollback')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
