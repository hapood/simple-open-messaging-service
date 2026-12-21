import { HttpClient } from '@angular/common/http';
import { inject } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { ToastService } from '../toast.service';
import type { PlatformBridge } from '../platform-bridge';
import {
  AndroidCallAdapter,
  UnsupportedCallAdapter,
  IDLE_CALL,
  type CallAdapterChoice,
} from '../call-adapter';
import { WebCallAdapter } from '../web-call.adapter';

/** Resolve renderer dependencies only when this host actually owns call media. */
export function createCallAdapterChoice(
  platform: Pick<PlatformBridge, 'kind' | 'call'>,
): CallAdapterChoice {
  if (platform.kind === 'android')
    return {
      adapter: new AndroidCallAdapter(platform.call),
      supported: true,
      videoSupported: true,
      rendererOwnsVideo: false,
    };
  const supported =
    typeof RTCPeerConnection !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia;
  if (!supported)
    return {
      adapter: new UnsupportedCallAdapter(),
      supported: false,
      videoSupported: false,
      rendererOwnsVideo: false,
    };
  const http = inject(HttpClient);
  const toast = inject(ToastService);
  const transloco = inject(TranslocoService);
  return {
    adapter: new WebCallAdapter(http, IDLE_CALL, (step) =>
      toast.warn(transloco.translate(`call.${step}`)),
    ),
    supported: true,
    videoSupported: true,
    rendererOwnsVideo: true,
  };
}
