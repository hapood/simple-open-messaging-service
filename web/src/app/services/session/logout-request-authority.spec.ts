import { HttpContext, HttpRequest } from '@angular/common/http';
import { REQUEST_SCOPE, RequestScope } from '../../request-context';
import { apiPrefix } from '../constants';
import { LogoutRequestAuthority } from './logout-request-authority';
import { SessionSupersededError } from './session-identity';

describe('LogoutRequestAuthority', () => {
  function logoutRequest() {
    return new HttpRequest(
      'POST',
      `${apiPrefix()}/auth/logout`,
      {},
      {
        context: new HttpContext().set(
          REQUEST_SCOPE,
          RequestScope.Authentication,
        ),
      },
    );
  }

  it('permits only the exact authentication-scoped logout POST', () => {
    const authority = new LogoutRequestAuthority(new AbortController().signal);
    const request = logoutRequest();
    expect(() => authority.assertRequest(request)).not.toThrow();
    for (const invalid of [
      request.clone({ method: 'GET' }),
      request.clone({ url: `${apiPrefix()}/auth/login` }),
      request.clone({ setParams: { extra: '1' } }),
      request.clone({
        context: new HttpContext().set(REQUEST_SCOPE, RequestScope.Session),
      }),
      request.clone({
        context: new HttpContext().set(REQUEST_SCOPE, RequestScope.Server),
      }),
    ]) {
      expect(() => authority.assertRequest(invalid)).toThrow(
        SessionSupersededError,
      );
    }
  });

  it('revokes permission when its independent owner aborts', () => {
    const owner = new AbortController();
    const authority = new LogoutRequestAuthority(owner.signal);
    authority.assertRequest(logoutRequest());
    owner.abort();
    expect(authority.signal.aborted).toBe(true);
    expect(() => authority.assertRequest(logoutRequest())).toThrow(
      SessionSupersededError,
    );
  });

  it('adds a fixed deadline to the owner signal', () => {
    const expired = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(expired.signal);
    try {
      const authority = new LogoutRequestAuthority(
        new AbortController().signal,
      );
      const request = new HttpRequest(
        'POST',
        `${apiPrefix()}/auth/logout`,
        {},
        {
          context: new HttpContext().set(
            REQUEST_SCOPE,
            RequestScope.Authentication,
          ),
        },
      );
      authority.assertRequest(request);
      expect(timeout).toHaveBeenCalledWith(10_000);
      expired.abort();
      expect(() => authority.assertRequest(request)).toThrow(
        SessionSupersededError,
      );
    } finally {
      timeout.mockRestore();
    }
  });
});
