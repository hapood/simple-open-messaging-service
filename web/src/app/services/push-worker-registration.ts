/** Resolve only the notification registration, never a broader app-shell worker. */
export async function getPushWorkerRegistration(): Promise<
  ServiceWorkerRegistration | undefined
> {
  if (!navigator.serviceWorker) return undefined;
  const scope = new URL('/push/', location.href).href;
  // getRegistration matches the longest enclosing scope, not an exact scope.
  // Without a push registration it can return the root Angular service worker.
  const registration = await navigator.serviceWorker.getRegistration(scope);
  return registration?.scope === scope ? registration : undefined;
}

/** A blocked registration lookup is a missing capability, not a failed sync. */
export async function activePushWorker(): Promise<ServiceWorker | null> {
  const registration = await getPushWorkerRegistration().catch(() => undefined);
  const worker = registration?.active;
  return worker && worker.state !== 'redundant' ? worker : null;
}
