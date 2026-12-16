import { HttpClient, HttpContext } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, defer } from 'rxjs';
import { SessionLifecycleService } from './session-lifecycle.service';
import { abortWork } from './session/abort-work';

/** A transport view for one admitted command. It never captures another work scope.
 * Independent requests deliberately have no app-work owner. Do not retain a bound
 * view beyond its command subscription or substitute a fresh scope after await. */
export class BusinessHttpRequest {
  constructor(private readonly client: HttpClient) {}

  private context(source?: HttpContext): HttpContext {
    const context = new HttpContext();
    if (source) for (const key of source.keys()) context.set(key, source.get(key));
    return context;
  }

  post<T>(url: string, body: unknown, context?: HttpContext): Observable<T> {
    return defer(() => this.client.post<T>(url, body, { context: this.context(context) }));
  }

  put<T>(url: string, body: unknown, context?: HttpContext): Observable<T> {
    return defer(() => this.client.put<T>(url, body, { context: this.context(context) }));
  }

  get<T>(url: string, context?: HttpContext): Observable<T> {
    return defer(() => this.client.get<T>(url, { context: this.context(context) }));
  }

  blob(url: string, context?: HttpContext): Observable<Blob> {
    return defer(() => this.client.get(url, { responseType: 'blob', context: this.context(context) }));
  }
}

/** Public RxJS admission boundary. Commands use withWork for the entire chain,
 * including preparation, retries and HTTP. Independent authentication/server work
 * uses withoutWork and owns its own cancellation. Neither returns a Promise. */
@Injectable({ providedIn: 'root' })
export class BusinessHttp {
  private readonly client = inject(HttpClient);
  private readonly lifecycle = inject(SessionLifecycleService);

  withWork<T>(command: (http: BusinessHttpRequest) => Observable<T>): Observable<T> {
    return defer(() => {
      const { signal } = this.lifecycle.capture();
      return defer(() => command(new BusinessHttpRequest(this.client))).pipe(abortWork(signal));
    });
  }

  withoutWork<T>(request: (http: BusinessHttpRequest) => Observable<T>): Observable<T> {
    return defer(() => request(new BusinessHttpRequest(this.client)));
  }
}
