import { Injectable } from '@angular/core';
import {
  HttpInterceptor,
  HttpRequest,
  HttpHandler,
  HttpEvent,
  HttpErrorResponse,
} from '@angular/common/http';
import { Observable, EMPTY, throwError, catchError } from 'rxjs';
import { AuthService } from './services/auth.service';
import { REQUEST_SCOPE, RequestScope } from './request-context';

/** HTTP authentication response policy only. Business request admission owns
 * cancellation; this interceptor neither captures work nor validates generations.
 * Browser cookies and native credentials remain owned by their transports. */
@Injectable()
export class AuthInterceptor implements HttpInterceptor {
  constructor(private readonly authService: AuthService) {}

  intercept(req: HttpRequest<unknown>, next: HttpHandler): Observable<HttpEvent<unknown>> {
    return next.handle(req).pipe(
      catchError((error) => {
        if (req.context.get(REQUEST_SCOPE) !== RequestScope.Session) {
          return throwError(() => error);
        }
        if (error instanceof HttpErrorResponse && error.status === 401) {
          this.authService.redoLoginAuth();
          return EMPTY;
        }
        return throwError(() => error);
      }),
    );
  }
}
