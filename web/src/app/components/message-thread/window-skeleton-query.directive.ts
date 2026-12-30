import { Directive, effect, input, output } from '@angular/core';
import type { CbSourceWindowRequest, SourceWindowResult } from '../../lib/chat-box/cb-source';
import type { HttpItemSource } from './http-item-source';

export interface SkeletonDemand {
  readonly source: Pick<HttpItemSource, 'queryWindow'>;
  readonly request: CbSourceWindowRequest;
  readonly signal: AbortSignal;
}

export type SkeletonChange = { demand: SkeletonDemand } & (
  | { kind: 'loaded'; result: SourceWindowResult }
  | { kind: 'failed'; error: unknown }
);

/** Only a mounted history skeleton owns a query. Presentation previews stay passive. */
@Directive({ selector: 'app-message-window-status[windowSkeletonQuery]' })
export class WindowSkeletonQueryDirective {
  readonly windowSkeletonQuery = input.required<SkeletonDemand>();
  readonly windowChange = output<SkeletonChange>();

  constructor() {
    effect(onCleanup => {
      const demand = this.windowSkeletonQuery();
      const owner = new AbortController();
      const signal = AbortSignal.any([owner.signal, demand.signal]);
      onCleanup(() => owner.abort());
      if (signal.aborted) return;
      void demand.source.queryWindow(demand.request, signal).then(
        result => {
          if (!signal.aborted) this.windowChange.emit({ kind: 'loaded', demand, result });
        },
        error => {
          if (!signal.aborted) this.windowChange.emit({ kind: 'failed', demand, error });
        },
      );
    });
  }
}
