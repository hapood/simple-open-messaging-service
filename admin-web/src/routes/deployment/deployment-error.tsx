import { useTranslation } from 'react-i18next';
import { ApiError } from '@/lib/api-error';

export interface DeploymentFailure {
  messageKey:
    | 'deployment.loadFailed'
    | 'deployment.applyFailed'
    | 'deployment.confirmFailed'
    | 'deployment.rollbackFailed'
    | 'deployment.confirmExpired'
    | 'deployment.handshakeFailed';
  cause: unknown;
}

export function DeploymentError({ error }: { error: DeploymentFailure }) {
  const { t } = useTranslation();
  // Keep server diagnostics intact: validation and edge failures need their
  // specific details, not just a generic business-code translation.
  const detail = error.cause instanceof ApiError ? error.cause.message : null;
  return (
    <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm leading-[20px] text-destructive">
      <p>{t(error.messageKey)}</p>
      {detail && (
        <p className="mt-2 break-words">
          {t('deployment.serverDetail', { detail })}
        </p>
      )}
    </div>
  );
}
