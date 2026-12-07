import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { confirmEdgeApply } from '@/api/deployment';
import { DeploymentError, type DeploymentFailure } from './deployment-error';

function parseConfirmHash(hash: string): {
  applyId: string;
  confirmToken: string;
} | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const dot = raw.indexOf('.');
  if (dot <= 0 || dot === raw.length - 1) return null;
  const applyId = raw.slice(0, dot).trim();
  const confirmToken = raw.slice(dot + 1).trim();
  if (!applyId || !confirmToken) return null;
  return { applyId, confirmToken };
}

export function ConfirmEdgePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const parsed = useMemo(() => parseConfirmHash(window.location.hash), []);
  const [submitting, setSubmitting] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<DeploymentFailure | null>(null);

  async function handleConfirm() {
    if (!parsed) return;
    setError(null);
    setSubmitting(true);
    try {
      await confirmEdgeApply(parsed);
      setConfirmed(true);
      setTimeout(() => {
        navigate('/login', { replace: true });
      }, 1200);
    } catch (err) {
      setError({ messageKey: 'deployment.confirmExpired', cause: err });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <div className="w-full max-w-md rounded-xl border bg-background p-6 shadow-sm">
        <h1 className="text-xl font-semibold">{t('deployment.confirmPageTitle')}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {t('deployment.confirmPageDesc', { origin: window.location.origin })}
        </p>

        {!parsed ? (
          <div className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
            {t('deployment.confirmInvalid')}
          </div>
        ) : confirmed ? (
          <div className="mt-4 rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-700 dark:text-emerald-300">
            {t('deployment.confirmSuccess')}
          </div>
        ) : (
          <div className="mt-5 space-y-3">
            {error && <DeploymentError error={error} />}
            <button
              type="button"
              onClick={handleConfirm}
              disabled={submitting}
              className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {submitting ? t('deployment.confirming') : t('deployment.confirmAction')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
