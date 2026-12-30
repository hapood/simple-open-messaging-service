import { HttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { stubProfileWatchEngine } from '../../services/profile-watch-engine.test-helper';
import { TranslocoService } from '@jsverse/transloco';
import { of, Subject } from 'rxjs';
import { ContactCardShareService } from '../../services/contact-card-share.service';
import { ConversationService } from '../../services/conversation.service';
import { PopupType } from '../../services/dialog-contracts';
import { DialogRef } from '../../services/dialog-lifecycle';
import { DialogService } from '../../services/dialog.service';
import { GroupService } from '../../services/group.service';
import { MemberProfileRepository } from '../../services/member-profile-store.service';
import { createGroupConversation } from '../../services/model';
import { NavStateMachineService } from '../../services/nav-state.service';
import { PanelDialogController } from '../../services/panel-dialog.service';
import { ProfileNamespaceRepository } from '../../services/profile-namespace-store.service';
import { ToastService } from '../../services/toast.service';
import { UserService } from '../../services/user.service';
import { NewGroupComponent } from '../new-group/new-group.component';
import { RelationshipService } from '../../services/relationship.service';
import { GroupInfoComponent } from './group-info.component';

type UploadResponse = { code: number; data?: { avatar: string } };

describe.each(['new', 'existing'] as const)(
  '%s group avatar staging',
  (kind) => {
    let component: NewGroupComponent | GroupInfoComponent;
    let uploads: Subject<UploadResponse>[];
    let crops: ((result: { file: File }) => void)[];
    let createObjectURL: ReturnType<typeof vi.fn>;
    let revokeObjectURL: ReturnType<typeof vi.fn>;
    let createGroup: ReturnType<typeof vi.fn>;
    let updateGroup: ReturnType<typeof vi.fn>;
    let ownerSignal: AbortSignal;
    let ownerController: AbortController;

    beforeEach(() => {
      ownerController = new AbortController();
      ownerSignal = ownerController.signal;
      uploads = [];
      crops = [];
      createObjectURL = vi
        .fn()
        .mockReturnValueOnce('blob:crop-1')
        .mockReturnValueOnce('blob:crop-2');
      revokeObjectURL = vi.fn();
      vi.stubGlobal(
        'URL',
        Object.assign(class extends URL {}, {
          createObjectURL,
          revokeObjectURL,
        }),
      );
      createGroup = vi.fn(() => of({ code: 0, data: { groupId: 7 } }));
      updateGroup = vi.fn(() => of({ code: 0 }));
      TestBed.configureTestingModule({
        providers: [...stubProfileWatchEngine().providers,
          { provide: PanelDialogController, useValue: { threadId: 7 } },
          { provide: DialogRef, useValue: { close: vi.fn(), signal: ownerSignal } },
          ...[NavStateMachineService, UserService, ContactCardShareService].map(
            (provide) => ({ provide, useValue: {} }),
          ),
          { provide: RelationshipService, useValue: { createGroup } },
          { provide: GroupService, useValue: { updateGroup, uploadAvatar: (file: File) => { void file; const pending = new Subject<UploadResponse>(); uploads.push(pending); return pending; } } },
          { provide: ToastService, useValue: { warn: vi.fn() } },
          {
            provide: TranslocoService,
            useValue: { translate: (key: string) => key },
          },
          {
            provide: MemberProfileRepository,
            useValue: { queryPage: vi.fn().mockResolvedValue([]) },
          },
          {
            provide: ProfileNamespaceRepository,
            useValue: { resolve: () => of(null) },
          },
          {
            provide: ConversationService,
            useValue: {
              activeThreadId: signal(7),
              items: signal([
                createGroupConversation({
                  threadId: 7,
                  account: '!team',
                  publisherNamespaceId: 0,
                  role: 'ADMIN',
                  profileRev: 4,
                  profile: { name: 'Team', bio: '', avatarDigest: null },
                }),
              ]),
              load: vi.fn(),
              refreshAfterMutation: vi.fn(),
            },
          },
          {
            provide: DialogService,
            useValue: {
              popupDlg: vi.fn(
                (
                  _type: PopupType,
                  _data: unknown,
                  callback: (result: { file: File }) => void,
                ) => {
                  crops.push(callback);
                },
              ),
            },
          },
          {
            provide: HttpClient,
            useValue: {
              post: vi.fn(() => {
                const pending = new Subject<UploadResponse>();
                uploads.push(pending);
                return pending;
              }),
            },
          },
        ],
      });
      if (kind === 'new') {
        component = TestBed.runInInjectionContext(() => new NewGroupComponent());
        component.name.set('Team');
      } else {
        // GroupInfoComponent reads a required threadId input; mount it detached
        // from rendering while still supplying the input binding.
        TestBed.overrideComponent(GroupInfoComponent, { set: { template: '' } });
        const fixture = TestBed.createComponent(GroupInfoComponent);
        fixture.componentRef.setInput('threadId', 7);
        component = fixture.componentInstance;
        component.beginEdit();
      }
    });

    afterEach(() => {
      component.ngOnDestroy();
      vi.unstubAllGlobals();
    });

    function pick(
      file = new File(['crop'], 'avatar.webp', { type: 'image/webp' }),
    ) {
      const input = {
        files: [file],
        value: 'selected',
      } as unknown as HTMLInputElement;
      component.pickAvatar(input);
      expect(input.value).toBe('');
      return () => crops.at(-1)!({ file });
    }

    function uploading() {
      return component instanceof NewGroupComponent
        ? component.avatarUploading()
        : component.busy();
    }

    function save() {
      if (component instanceof NewGroupComponent) component.confirm();
      else component.saveEdit();
    }

    it('previews cropped bytes locally and keeps the uploaded coordinate write-only', () => {
      pick()();
      expect(component.avatarPreviewUrl()).toBe('blob:crop-1');
      expect(component.pendingAvatar()).toBeUndefined();
      expect(uploading()).toBe(true);
      uploads[0].next({
        code: 0,
        data: { avatar: '/uploads/avatars/published.webp' },
      });
      uploads[0].complete();
      expect(component.pendingAvatar()).toBe('/uploads/avatars/published.webp');
      expect(component.avatarPreviewUrl()).toBe('blob:crop-1');
      expect(uploading()).toBe(false);
      if (component instanceof GroupInfoComponent)
        expect(component.groupProfileRef()?.rev).toBe(4);
    });

    it('cancels an earlier upload and revokes its preview before replacing it', () => {
      pick()();
      pick()();
      expect(uploads[0].observed).toBe(false);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:crop-1');
      expect(component.avatarPreviewUrl()).toBe('blob:crop-2');
      expect(uploading()).toBe(true);
      uploads[0].next({
        code: 0,
        data: { avatar: '/uploads/avatars/stale.webp' },
      });
      expect(component.pendingAvatar()).toBeUndefined();
      uploads[1].next({
        code: 0,
        data: { avatar: '/uploads/avatars/current.webp' },
      });
      uploads[1].complete();
      expect(component.pendingAvatar()).toBe('/uploads/avatars/current.webp');
    });

    it('clears the preview and staged write coordinate on upload failure', () => {
      pick()();
      uploads[0].error(new Error('network'));
      expect(component.avatarPreviewUrl()).toBeUndefined();
      expect(component.pendingAvatar()).toBeUndefined();
      expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:crop-1');
      expect(uploading()).toBe(false);
    });

    it('does not retain an earlier successful upload when its replacement fails', () => {
      pick()();
      uploads[0].next({
        code: 0,
        data: { avatar: '/uploads/avatars/old.webp' },
      });
      uploads[0].complete();
      pick()();
      uploads[1].next({ code: 10000 });
      uploads[1].complete();
      expect(component.pendingAvatar()).toBeUndefined();
      expect(component.avatarPreviewUrl()).toBeUndefined();
      expect(revokeObjectURL.mock.calls).toEqual([
        ['blob:crop-1'],
        ['blob:crop-2'],
      ]);
    });

    it('cancels upload and releases its preview exactly once when destroyed', () => {
      pick()();
      component.ngOnDestroy();
      expect(uploads[0].observed).toBe(false);
      expect(component.avatarPreviewUrl()).toBeUndefined();
      expect(component.pendingAvatar()).toBeUndefined();
      component.ngOnDestroy();
      expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:crop-1');
    });

    it('ignores cropper completion after the owner work signal is aborted', () => {
      const finishCrop = pick();
      ownerController.abort();
      finishCrop();
      expect(uploads).toHaveLength(0);
      expect(createObjectURL).not.toHaveBeenCalled();
    });

    it('does not publish while the avatar upload is pending', () => {
      pick()();
      save();
      expect(createGroup).not.toHaveBeenCalled();
      expect(updateGroup).not.toHaveBeenCalled();
    });

    it('submits the server coordinate, never the local preview URL', () => {
      pick()();
      uploads[0].next({
        code: 0,
        data: { avatar: '/uploads/avatars/write.webp' },
      });
      uploads[0].complete();
      save();
      const command = kind === 'new' ? createGroup : updateGroup;
      expect(command).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Team',
          avatar: '/uploads/avatars/write.webp',
        }),
      );
      component.ngOnDestroy();
      expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:crop-1');
    });

    if (kind === 'existing') {
      it('cancels pending uploads when editing is cancelled', () => {
        pick()();
        (component as GroupInfoComponent).cancelEdit();
        expect(uploads[0].observed).toBe(false);
        expect(uploading()).toBe(false);
        expect(component.pendingAvatar()).toBeUndefined();
        expect(component.avatarPreviewUrl()).toBeUndefined();
      });
    }
  },
);
