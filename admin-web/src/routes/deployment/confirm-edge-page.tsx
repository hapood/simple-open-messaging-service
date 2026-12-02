import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { confirmEdgeApply } from '@/api/deployment';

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
  const navigate = useNavigate();
  const parsed = useMemo(() => parseConfirmHash(window.location.hash), []);
  const [submitting, setSubmitting] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      setError(
        err instanceof Error ? err.message : 'Confirmation failed or expired.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <div className="w-full max-w-md rounded-xl border bg-background p-6 shadow-sm">
        <h1 className="text-xl font-semibold">Confirm New Edge Address</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          You have reached this server at{' '}
          <span className="font-mono font-medium text-foreground">
            {window.location.origin}
          </span>
          . Confirm within the countdown window to make this configuration
          permanent.
        </p>

        {!parsed ? (
          <div className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
            Missing or invalid confirmation link. Return to the previous tab to
            re-apply or wait for automatic rollback.
          </div>
        ) : confirmed ? (
          <div className="mt-4 rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-700 dark:text-emerald-300">
            Configuration confirmed! Redirecting to the login page…
          </div>
        ) : (
          <div className="mt-5 space-y-3">
            {error && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                {error}
              </div>
            )}
            <button
              type="button"
              onClick={handleConfirm}
              disabled={submitting}
              className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {submitting ? 'Confirming…' : 'Confirm New Configuration'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
