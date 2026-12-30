import { signal } from '@angular/core';
import { of } from 'rxjs';
import { GroupInfoComponent } from './group-info.component';
import type {
  ResolvedMemberProfile,
  ResolvedMemberPage,
} from '../../services/member-profile-store.service';

describe('GroupInfoComponent dissolution acknowledgement', () => {
  it('closes the panel and synchronizes server state without inventing a local lifecycle result', async () => {
    const component = Object.create(GroupInfoComponent.prototype);
    const applyThreadMeta = vi.fn();
    const applyGroupUpdate = vi.fn();
    const refreshAfterMutation = vi.fn().mockResolvedValue(undefined);
    const closeDialog = vi.fn();
    Object.assign(component, {
      groupId: () => 42,
      isOwner: () => true,
      readOnly: () => false,
      busy: signal(false),
      groupService: {
        dissolveGroup: vi.fn(() =>
          of({ code: 0, data: { status: 'PENDING' } }),
        ),
      },
      convList: {
        applyThreadMeta,
        applyGroupUpdate,
        refreshAfterMutation,
        load: vi.fn(),
      },
      dialogRef: {
        close: closeDialog,
        signal: new AbortController().signal,
      },
    });
    await component['dissolve']();
    expect(closeDialog).toHaveBeenCalledOnce();
    // PENDING acknowledgement only closes the panel; the committed conversation
    // facts arrive through the normal feed, never a local mutation.
    expect(refreshAfterMutation).not.toHaveBeenCalled();
    expect(applyThreadMeta).not.toHaveBeenCalled();
    expect(applyGroupUpdate).not.toHaveBeenCalled();
    expect(component.busy()).toBe(false);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function harness() {
  const queryRosterPage = vi.fn();
  const state = {
    rosterRequest: 0,
    rosterCursor: 'page-2' as string | null,
    threadId: signal(42),
    memberQuery: signal(''),
    loading: signal(false),
    loadingMore: signal(false),
    readOnly: () => false,
    roster: signal<ResolvedMemberProfile[]>([]),
    rosterHasMore: signal(true),
    rosterError: signal(false),
    rosterReset: signal(0),
    showNetworkError: vi.fn(),
    memberProfiles: { queryRosterPage },
    // Work admission reads the dialog lifetime signal.
    dialogRef: { close: vi.fn(), signal: new AbortController().signal },
  };
  return {
    state,
    queryRosterPage,
    component: state as unknown as GroupInfoComponent,
  };
}

const member = (name: string) =>
  ({ identityKey: '[0,"local","alice"]', name }) as ResolvedMemberProfile;

describe('GroupInfoComponent roster query ordering', () => {
  it('does not query the member roster after membership becomes read-only', async () => {
    const { state, component, queryRosterPage } = harness();
    (component as unknown as { readOnly: () => boolean }).readOnly = () => true;

    await GroupInfoComponent.prototype.loadMembers.call(component);

    expect(queryRosterPage).not.toHaveBeenCalled();
    expect(state.loading()).toBe(false);
  });

  it('clears loaded pages immediately for a new search and rejects the old page', async () => {
    const { state, component, queryRosterPage } = harness();
    state.roster.set([member('Old')]);
    const oldPage = deferred<ResolvedMemberPage>();
    const newPage = deferred<ResolvedMemberPage>();
    queryRosterPage
      .mockReturnValueOnce(oldPage.promise)
      .mockReturnValueOnce(newPage.promise);
    const append = GroupInfoComponent.prototype.loadMoreMembers.call(component);
    state.memberQuery.set('New');
    const reset = GroupInfoComponent.prototype.loadMembers.call(component);
    expect(state.roster()).toEqual([]);
    expect(state.rosterHasMore()).toBe(false);
    expect(state.rosterReset()).toBe(1);
    expect(queryRosterPage).toHaveBeenLastCalledWith(42, {
      take: 50,
      search: 'New',
    });
    oldPage.resolve({ items: [member('Old page')], nextCursor: null });
    await append;
    expect(state.roster()).toEqual([]);
    newPage.resolve({ items: [member('New')], nextCursor: null });
    await reset;
    expect(state.roster().map((row) => row.name)).toEqual(['New']);
  });

  it('prevents duplicate next-page requests and retains rows on failure', async () => {
    const { state, component, queryRosterPage } = harness();
    state.roster.set([member('Current')]);
    let reject!: (reason: Error) => void;
    queryRosterPage.mockReturnValue(
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
    );
    const pending =
      GroupInfoComponent.prototype.loadMoreMembers.call(component);
    await GroupInfoComponent.prototype.loadMoreMembers.call(component);
    expect(queryRosterPage).toHaveBeenCalledOnce();
    reject(new Error('offline'));
    await pending;
    expect(state.roster()[0].name).toBe('Current');
    expect(state.rosterError()).toBe(true);
    expect(state.loadingMore()).toBe(false);
    expect(state.showNetworkError).toHaveBeenCalledOnce();
  });

  it('does not let an older query overwrite a refreshed roster', async () => {
    const { state, component, queryRosterPage } = harness();
    const old = deferred<ResolvedMemberPage>();
    queryRosterPage
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ items: [member('New')], nextCursor: null });
    const pending = GroupInfoComponent.prototype.loadMembers.call(component);
    await GroupInfoComponent.prototype.loadMembers.call(component);
    old.resolve({ items: [member('Old')], nextCursor: null });
    await pending;
    expect(state.roster()[0].name).toBe('New');
    expect(state.loading()).toBe(false);
  });

  it('discards an old next page when a profile notification refreshes the roster', async () => {
    const { state, component, queryRosterPage } = harness();
    state.roster.set([member('Old')]);
    const oldPage = deferred<ResolvedMemberPage>();
    queryRosterPage
      .mockReturnValueOnce(oldPage.promise)
      .mockResolvedValueOnce({ items: [member('New')], nextCursor: null });
    const pending =
      GroupInfoComponent.prototype.loadMoreMembers.call(component);
    await GroupInfoComponent.prototype.loadMembers.call(component);
    oldPage.resolve({ items: [member('Old page')], nextCursor: null });
    await pending;
    expect(state.roster().map((row) => row.name)).toEqual(['New']);
    expect(state.loadingMore()).toBe(false);
  });
});

describe('GroupInfoComponent privileged-role action gating', () => {
  const localMember = {
    identityKey: '[0,"local","bob"]',
    name: 'Bob',
    account: 'bob',
    namespaceId: 0,
    publisherNamespaceId: 0,
    role: 'MEMBER' as const,
    isOwner: false,
    bio: '',
    profileRev: 0,
    profileResolved: false,
  } as ResolvedMemberProfile;
  const federatedMember = {
    identityKey: '[12,"bravo.test","charlie"]',
    name: 'Charlie',
    account: 'charlie',
    namespaceId: 12,
    publisherNamespaceId: 0,
    role: 'MEMBER' as const,
    isOwner: false,
    bio: '',
    profileRev: 0,
    profileResolved: false,
  } as ResolvedMemberProfile;
  const withRole = (role: 'OWNER' | 'ADMIN' | 'MEMBER') =>
    ({ isOwner: () => role === 'OWNER' }) as unknown as GroupInfoComponent;

  it('offers privileged-role actions only for local members when owner', () => {
    const component = withRole('OWNER');
    expect(
      GroupInfoComponent.prototype.canChangePrivilegedRole.call(
        component,
        localMember,
      ),
    ).toBe(true);
    expect(
      GroupInfoComponent.prototype.canChangePrivilegedRole.call(
        component,
        federatedMember,
      ),
    ).toBe(false);
  });

  it('offers them to no one when the caller is not the owner', () => {
    const component = withRole('ADMIN');
    expect(
      GroupInfoComponent.prototype.canChangePrivilegedRole.call(
        component,
        localMember,
      ),
    ).toBe(false);
  });
});
