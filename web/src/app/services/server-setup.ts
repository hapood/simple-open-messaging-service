import {
  Observable,
  Subscription,
  catchError,
  defer,
  firstValueFrom,
  map,
  of,
  switchMap,
  tap,
} from 'rxjs';
import type {
  PlatformOrigin,
  ServerSetupProbe,
  ServerSetupResult,
} from './platform/origin';

/** Admission for one signed-out setup operation. */
export function beginServerSetup(
  capability: PlatformOrigin,
): Observable<string> {
  return defer(() => capability.beginServerSetup());
}

/** Cancellable verification (compat + certificate) against one origin. */
export function checkServerSetup(
  capability: PlatformOrigin,
  id: string,
  origin: string,
): Observable<ServerSetupProbe> {
  return defer(() => capability.checkServerSetup(id, origin));
}

/**
 * The commit point. Once Rust admits it, the save runs to success or failure and
 * is never cancelled by this side. UI dismissal can be disabled during save, but
 * owner destruction still detaches its consumer and does not roll back the commit.
 * TODO: Publish committed origin state through the native runtime observation path,
 * independent of this subscription. The tap below is skipped on early teardown;
 * neither stale renderer state nor a detached JS promise may become the authority.
 */
export function commitServerSetup(
  capability: PlatformOrigin,
  id: string,
  useAdvertised: boolean,
): Observable<ServerSetupResult> {
  return defer(() => capability.commitServerSetup(id, useAdvertised)).pipe(
    tap((result) =>
      capability.syncServerOrigins(
        result.origins.primary,
        result.origins.secondary,
        result.active,
      ),
    ),
  );
}

/** Own verification and confirmation as one cancellable resource. A late admission is
 * cancelled even if its observer disappeared before Rust returned the operation ID.
 * Emitting the decision transfers ownership to the non-cancellable commit stage. */
export function prepareServerSetup(
  capability: PlatformOrigin,
  origin: string,
  decide: (probe: ServerSetupProbe) => Observable<boolean>,
): Observable<{ id: string; probe: ServerSetupProbe; useAdvertised: boolean }> {
  return new Observable((subscriber) => {
    const work = new Subscription();
    let id: string | undefined;
    let transferred = false;
    const cancel = (id: string) =>
      cancelServerSetup(capability, id).subscribe();
    // Do not unsubscribe admission: its eventual ID is needed to cancel native work.
    void firstValueFrom(beginServerSetup(capability)).then(
      (admitted) => {
        id = admitted;
        if (subscriber.closed) {
          cancel(id);
          return;
        }
        work.add(
          checkServerSetup(capability, id, origin)
            .pipe(
              switchMap((probe) =>
                decide(probe).pipe(
                  map((useAdvertised) => ({
                    id: admitted,
                    probe,
                    useAdvertised,
                  })),
                ),
              ),
            )
            .subscribe({
              next: (result) => {
                transferred = true;
                subscriber.next(result);
                subscriber.complete();
              },
              error: (error: unknown) => subscriber.error(error),
            }),
        );
      },
      (error: unknown) => subscriber.error(error),
    );
    return () => {
      work.unsubscribe();
      if (id !== undefined && !transferred) cancel(id);
    };
  });
}

/** Best-effort cancellation of a verification that never reached commit. */
export function cancelServerSetup(
  capability: PlatformOrigin,
  id: string,
): Observable<void> {
  return defer(() => capability.cancelServerSetup(id)).pipe(
    catchError(() => of(undefined)),
  );
}
