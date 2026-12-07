import { request } from '@/api/client';
import { forceLogout } from '@/auth/force-logout';
import { ApiError } from '@/lib/api-error';
import { API_BASE } from '@/lib/constants';
import { consumeAdminSse } from '@/lib/sse-client';
import type {
  FederationIdentityReview,
  FederationPeerNamespacesResult,
  FederationPeerState,
  FederationPeerStateListResult,
  FederationReviewDecisionResult,
  FederationRecognizeResult,
  LocalFederationRootEpoch,
  LocalFederationRootRotationResult,
  LocalFederationRootUnpublishResult,
} from '@/types/api';

export function probeFederationHealth(
  namespaceId: number,
): Promise<FederationPeerState> {
  return request<FederationPeerState>('/admin/federation/health/probe', {
    namespaceId,
  });
}

export interface FederationPeersQuery {
  skip?: number;
  take?: number;
  search?: string;
  status?: string; // Federation v1 recognition lifecycle filter
  namespaceId?: number;
}

export function localFederationRootEpochs(): Promise<
  LocalFederationRootEpoch[]
> {
  return request<LocalFederationRootEpoch[]>(
    '/admin/federation/local-root-epochs',
  );
}

export function rotateLocalFederationRoot(): Promise<LocalFederationRootRotationResult> {
  return request<LocalFederationRootRotationResult>(
    '/admin/federation/local-root-epochs/rotate',
    {},
  );
}

export function unpublishLocalFederationRoot(
  rootId: number,
): Promise<LocalFederationRootUnpublishResult> {
  return request<LocalFederationRootUnpublishResult>(
    `/admin/federation/local-root-epochs/${rootId}/unpublish`,
    {},
  );
}

export function listFederationPeers(
  q: FederationPeersQuery,
): Promise<FederationPeerStateListResult> {
  return request<FederationPeerStateListResult>('/admin/federation/peers', q);
}

/** Single peer's current lifecycle state (the routed detail page's source — deep-linkable by domain). */
export function getFederationPeer(
  domain: string,
): Promise<FederationPeerState> {
  return request<FederationPeerState>(
    `/admin/federation/peers/${encodeURIComponent(domain)}`,
  );
}

export function federationPeerNamespaces(
  domain: string,
): Promise<FederationPeerNamespacesResult> {
  return request<FederationPeerNamespacesResult>(
    `/admin/federation/peers/${encodeURIComponent(domain)}/namespaces`,
  );
}

export function federationPendingIdentityReviews(): Promise<
  FederationIdentityReview[]
> {
  return request<FederationIdentityReview[]>(
    '/admin/federation/identity-reviews',
  );
}

export function approveFederationIdentityReview(
  reviewId: number,
  resolution?: 'new-peer' | 'replace-identity',
): Promise<FederationReviewDecisionResult> {
  return request<FederationReviewDecisionResult>(
    `/admin/federation/identity-reviews/${reviewId}/approve`,
    resolution ? { resolution } : {},
  );
}

export function rejectFederationIdentityReview(
  reviewId: number,
): Promise<FederationReviewDecisionResult> {
  return request<FederationReviewDecisionResult>(
    `/admin/federation/identity-reviews/${reviewId}/reject`,
    {},
  );
}

export function blockFederationPeer(
  domain: string,
  note?: string,
): Promise<void> {
  return request<void>(
    `/admin/federation/peers/${encodeURIComponent(domain)}/block`,
    { note },
  );
}

export function unblockFederationPeer(domain: string): Promise<void> {
  return request<void>(
    `/admin/federation/peers/${encodeURIComponent(domain)}/unblock`,
  );
}

export function recognizeFederationPeer(
  domain: string,
): Promise<FederationRecognizeResult> {
  return request<FederationRecognizeResult>(
    `/admin/federation/peers/${encodeURIComponent(domain)}/recognize`,
  );
}

export type FederationRecognizeStage =
  | 'DISCOVERING'
  | 'VERIFYING_IDENTITY'
  | 'CONNECTING'
  | 'WAITING_PEER_VERIFICATION';

export async function recognizeFederationPeerStream(
  domain: string,
  options: {
    signal?: AbortSignal;
    onStage?: (stage: FederationRecognizeStage) => void;
  } = {},
): Promise<FederationRecognizeResult> {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) {
    controller.abort(options.signal.reason);
  } else {
    options.signal?.addEventListener('abort', forwardAbort, { once: true });
  }

  let result: FederationRecognizeResult | null = null;
  let streamError: string | null = null;

  try {
    await consumeAdminSse(
      `${API_BASE}/admin/federation/peers/${encodeURIComponent(domain)}/recognize/stream`,
      {
        signal: controller.signal,
        onResponse: (response) => {
          if (response.status === 401) {
            controller.abort();
            forceLogout();
          }
        },
        onFrame: ({ event, data }) => {
          if (!data) return;
          const payload = JSON.parse(data) as Record<string, unknown>;
          if (event === 'stage' && typeof payload.stage === 'string') {
            options.onStage?.(payload.stage as FederationRecognizeStage);
          } else if (event === 'done') {
            if (
              typeof payload.domain !== 'string' ||
              (payload.status !== 'pending' && payload.status !== 'recognized') ||
              (payload.message !== undefined && typeof payload.message !== 'string')
            ) {
              throw new Error('Invalid federation handshake result');
            }
            result = payload as unknown as FederationRecognizeResult;
            controller.abort();
          } else if (event === 'error') {
            streamError =
              typeof payload.message === 'string'
                ? payload.message
                : 'Federation handshake failed';
            controller.abort();
          }
        },
      },
    );
  } catch (err) {
    if (!result && !streamError) {
      throw err;
    }
  } finally {
    options.signal?.removeEventListener('abort', forwardAbort);
  }

  options.signal?.throwIfAborted();
  if (streamError) {
    throw new ApiError(10000, streamError, 200);
  }
  if (!result) {
    throw new Error('Federation handshake stream closed without a result');
  }
  return result;
}
