import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { PersonalRequestQueryService } from './personal-request-query.service';
import type { PersonalRequestPage } from '../../../../shared/relationship-request';

function record(account: string, status = 'REQUESTED') {
  return {
    id: `request:${account}`,
    kind: 'FRIEND',
    author: { account: 'me', namespaceId: 0 },
    receiver: { id: 0, account, namespaceId: 7 },
    direction: 'OUTGOING',
    snapshot: { displayName: account, avatar: null },
    status,
    note: '',
    requestedAt: '2026-01-01T00:00:00Z',
    expiresAt: '2026-01-08T00:00:00Z',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

describe('PersonalRequestQueryService.hasPendingRound', () => {
  let service: PersonalRequestQueryService;
  let http: HttpTestingController;

  const page = (items: unknown[], hasMore: boolean, before: string | null) =>
    ({ code: 0, message: 'ok', data: { items, hasMore, before } });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(PersonalRequestQueryService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('matches transient users by exact Address across request pages', async () => {
    const pending = service.hasPendingRound(
      'SENT',
      { account: 'bob', namespaceId: 7 },
      'FRIEND',
    );
    http
      .expectOne(
        (req) =>
          req.method === 'POST' && req.url.endsWith('/relationship/requests'),
      )
      .flush(page([record('someone-else')], true, 'next-page'));
    await Promise.resolve();
    http
      .expectOne(
        (req) =>
          req.method === 'POST' && req.url.endsWith('/relationship/requests'),
      )
      .flush(page([record('bob')], false, null));
    await expect(pending).resolves.toBe(true);
  });

  it('never treats historical terminal rounds as pending', async () => {
    const pending = service.hasPendingRound(
      'SENT',
      { account: 'bob', namespaceId: 7 },
      'FRIEND',
    );
    http
      .expectOne(
        (req) =>
          req.method === 'POST' && req.url.endsWith('/relationship/requests'),
      )
      .flush(page([record('bob', 'REJECTED')], false, null));
    await expect(pending).resolves.toBe(false);
  });
});
