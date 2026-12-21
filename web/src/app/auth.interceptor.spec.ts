import {
  HTTP_INTERCEPTORS,
  HttpClient,
  HttpContext,
  HttpErrorResponse,
  provideHttpClient,
  withInterceptorsFromDi,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AuthInterceptor } from './auth.interceptor';
import { REQUEST_SCOPE, RequestScope } from './request-context';
import { AppDataLifetime } from './services/app-data-lifetime.service';
import { AuthService } from './services/auth.service';
import { BusinessHttp, BusinessHttpRequest } from './services/business-http';
import { SessionLifecycleService } from './services/session-lifecycle.service';
import { SessionSupersededError } from './services/session/session-identity';

/** Response policy belongs to the interceptor; cancellation and subscription-time
 * admission belong to BusinessHttp and the session binding, not the interceptor. */
describe('AuthInterceptor with business request admission', () => {
  let http: HttpClient;
  let requests: HttpTestingController;
  let business: BusinessHttp;
  let lifecycle: SessionLifecycleService;
  const auth = { redoLoginAuth: vi.fn() };

  beforeEach(() => {
    auth.redoLoginAuth.mockReset();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
        { provide: HTTP_INTERCEPTORS, useClass: AuthInterceptor, multi: true },
        { provide: AuthService, useValue: auth },
      ],
    });
    http = TestBed.inject(HttpClient);
    requests = TestBed.inject(HttpTestingController);
    business = TestBed.inject(BusinessHttp);
    lifecycle = TestBed.inject(SessionLifecycleService);
  });

  afterEach(() => {
    requests.verify();
    TestBed.resetTestingModule();
  });

  it('leaves credentials to the transport', () => {
    business.withWork((client) => client.get('/messages')).subscribe();
    const request = requests.expectOne('/messages');
    expect(request.request.headers.has('Authorization')).toBe(false);
    request.flush({});
  });

  it('terminates authentication on a current Session 401 without retrying', () => {
    const next = vi.fn();
    const error = vi.fn();
    const complete = vi.fn();
    business
      .withWork((client) => client.get('/messages'))
      .subscribe({ next, error, complete });
    requests
      .expectOne('/messages')
      .flush(null, { status: 401, statusText: 'Unauthorized' });
    expect(auth.redoLoginAuth).toHaveBeenCalledExactlyOnceWith();
    expect(next).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(complete).toHaveBeenCalledOnce();
    requests.expectNone('/messages');
  });

  it.each([RequestScope.Authentication, RequestScope.Server])(
    'leaves %s 401 failures to their owner',
    (scope) => {
      const error = vi.fn();
      http
        .get('/independent', {
          context: new HttpContext().set(REQUEST_SCOPE, scope),
        })
        .subscribe({ error });
      requests
        .expectOne('/independent')
        .flush(null, { status: 401, statusText: 'Unauthorized' });
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ status: 401 }),
      );
      expect(auth.redoLoginAuth).not.toHaveBeenCalled();
    },
  );

  it.each([200, 401, 500])(
    'cancels obsolete work before a late %i can affect its successor',
    (status) => {
      const next = vi.fn();
      const error = vi.fn();
      const complete = vi.fn();
      business
        .withWork((client) => client.get('/old'))
        .subscribe({ next, error, complete });
      const old = requests.expectOne('/old');
      lifecycle.invalidateSession();
      expect(old.cancelled).toBe(true);
      expect(error).toHaveBeenCalledWith(expect.any(SessionSupersededError));
      expect(next).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();

      business.withWork((client) => client.get('/successor')).subscribe();
      const successor = requests.expectOne('/successor');
      expect(() =>
        old.flush({}, { status, statusText: 'Late response' }),
      ).toThrow();
      expect(auth.redoLoginAuth).not.toHaveBeenCalled();
      expect(successor.cancelled).toBe(false);
      successor.flush({});
    },
  );

  it('unsubscribes canceled requests without triggering authentication policy', () => {
    const subscription = business
      .withWork((client) => client.get('/messages'))
      .subscribe();
    const request = requests.expectOne('/messages');
    subscription.unsubscribe();
    expect(request.cancelled).toBe(true);
    expect(() =>
      request.flush(null, { status: 401, statusText: 'Unauthorized' }),
    ).toThrow();
    expect(auth.redoLoginAuth).not.toHaveBeenCalled();
  });

  it('admits business work at subscription rather than observable construction', () => {
    const command = vi.fn((client: BusinessHttpRequest) =>
      client.get('/messages'),
    );
    const request = business.withWork(command);
    lifecycle.invalidateSession();
    const next = vi.fn();
    request.subscribe(next);
    requests.expectOne('/messages').flush({ ok: true });
    expect(command).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledWith({ ok: true });
  });

  it('never reopens root business admission after termination', () => {
    const command = vi.fn(() => http.get('/messages'));
    const request = business.withWork(command);
    TestBed.inject(AppDataLifetime).end();
    lifecycle.invalidateSession();
    const error = vi.fn();
    request.subscribe({ error });
    expect(error).toHaveBeenCalledWith(expect.any(SessionSupersededError));
    expect(command).not.toHaveBeenCalled();
    requests.expectNone('/messages');
    expect(auth.redoLoginAuth).not.toHaveBeenCalled();
  });

  it('propagates non-401 Session errors unchanged', () => {
    const error = vi.fn();
    business.withWork((client) => client.get('/messages')).subscribe({ error });
    requests
      .expectOne('/messages')
      .flush(
        { reason: 'unavailable' },
        { status: 500, statusText: 'Unavailable' },
      );
    expect(error).toHaveBeenCalledWith(expect.any(HttpErrorResponse));
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 500,
        error: { reason: 'unavailable' },
      }),
    );
    expect(auth.redoLoginAuth).not.toHaveBeenCalled();
  });
});
