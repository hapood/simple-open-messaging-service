import { Observable, distinctUntilChanged } from 'rxjs';
import { listenEvent, tauriInvoke } from './internal/native-ipc';

export const browserForeground$ = new Observable<boolean>(subscriber => {
  if (typeof document === 'undefined') return;
  const update = () => subscriber.next(document.visibilityState === 'visible' && document.hasFocus());
  const blur = () => subscriber.next(false);
  window.addEventListener('focus', update);
  window.addEventListener('blur', blur);
  document.addEventListener('visibilitychange', update);
  update();
  return () => {
    window.removeEventListener('focus', update);
    window.removeEventListener('blur', blur);
    document.removeEventListener('visibilitychange', update);
  };
}).pipe(distinctUntilChanged());

// Subscribe before sampling. A late snapshot cannot undo a newer focus loss.
export const nativeForeground$ = new Observable<boolean>(subscriber => {
  let revision = 0;
  let remove: (() => void) | undefined;
  const refresh = () => {
    const request = ++revision;
    if (document.visibilityState !== 'visible') {
      subscriber.next(false);
      return;
    }
    void tauriInvoke<boolean>('host_window_focused').then(
      focused => { if (request === revision) subscriber.next(focused === true); },
      () => { if (request === revision) subscriber.next(false); },
    );
  };
  void listenEvent<boolean>('host-window-focus', ({ payload }) => {
    if (payload === true) refresh();
    else {
      ++revision;
      subscriber.next(false);
    }
  }).then(unlisten => {
    if (subscriber.closed) return unlisten();
    remove = unlisten;
    document.addEventListener('visibilitychange', refresh);
    refresh();
  }, error => console.error('[foreground] cannot observe host focus', error));
  return () => {
    ++revision;
    document.removeEventListener('visibilitychange', refresh);
    remove?.();
  };
}).pipe(distinctUntilChanged());
