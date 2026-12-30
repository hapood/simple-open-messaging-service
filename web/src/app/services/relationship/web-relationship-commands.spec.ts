import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { WebRelationshipCommands } from './web-relationship-commands';
import { stubProfileWatchEngine } from '../profile-watch-engine.test-helper';

describe('WebRelationshipCommands routes', () => {
  let commands: WebRelationshipCommands;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        ...stubProfileWatchEngine().providers,
      ],
    });
    commands = TestBed.inject(WebRelationshipCommands);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  it('sends the revoke command with only the P2P thread id', () => {
    const done = commands.revokeRelationship({ threadId: 12 }).subscribe();
    const request = httpMock.expectOne(
      (req) => req.method === 'POST' && req.url.endsWith('/relationship/revoke'),
    );
    expect(request.request.body).toEqual({ threadId: 12 });
    request.flush({ code: 0, message: '', data: { threadId: 12, state: 'REVOKED' } });
    done.unsubscribe();
  });
});
