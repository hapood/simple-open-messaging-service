import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { LocalDomainService } from './local-domain.service';
import { ProfileNamespaceRepository } from './profile-namespace-store.service';

it('keeps an unavailable domain readable and retries for a new dialog', () => {
  const resolve = vi.fn()
    .mockReturnValueOnce(throwError(() => new Error('namespace resolve failed')))
    .mockReturnValueOnce(of({ domain: 'chat.example.test', status: 'ACTIVE' }));
  TestBed.configureTestingModule({
    providers: [{ provide: ProfileNamespaceRepository, useValue: { resolve } }],
  });
  const open = () => TestBed.runInInjectionContext(() => new LocalDomainService());
  const first = open();
  expect(first.domain()).toBeNull();
  expect(first.domain()).toBeNull();
  expect(open().domain()).toBe('chat.example.test');
});
