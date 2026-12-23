import { NEVER } from 'rxjs';
import {
  Component,
  signal,
  input,
  provideZonelessChangeDetection,
} from '@angular/core';
import { DemandAvatarComponent } from '../../user-avatar/demand-avatar.component';
import type { AvatarProfileRef } from '../../../services/avatar-profile-ref';
import { UserAvatarType } from '../../user-avatar/model';
import { TestBed } from '@angular/core/testing';
import { DialogService } from '../../../services/dialog.service';
import { ExternalLinkService } from '../../../services/external-link.service';
import { LinkCardService } from '../../../services/link-card.service';
import type { MessageEntry } from '../../../lib/chat-box/chatbox-entry.contract';
import { TextRowComponent } from './text-row.component';

@Component({ selector: 'app-demand-avatar', template: '' })
class AvatarStubComponent {
  readonly profile = input<AvatarProfileRef>();
  readonly account = input<string>();
  readonly type = input(UserAvatarType.OTHER);
}

// Exercise the production raw Entry template and styles; stub only avatar loading.
describe('TextRowComponent applied avatar layout', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: LinkCardService, useValue: { matchFirst: () => null } },
        { provide: ExternalLinkService, useValue: {} },
        { provide: DialogService, useValue: {} },
      ],
    });
    // Avatar media loading is independent of the row's layout contract.
    TestBed.overrideComponent(TextRowComponent, {
      remove: { imports: [DemandAvatarComponent] },
      add: { imports: [AvatarStubComponent] },
    });
  });

  afterEach(() =>
    document.documentElement.removeAttribute('data-show-self-avatar'),
  );

  it('uses applied flags for visibility and spacing despite a conflicting global preference', () => {
    const fixture = TestBed.createComponent(TextRowComponent);
    fixture.componentRef.setInput('bindingSignal', new AbortController().signal);
    fixture.componentRef.setInput('tombs', NEVER);
    const host = fixture.nativeElement as HTMLElement;
    document.body.appendChild(host);
    host.style.setProperty('--chat-timeline-gap-group', '12px');
    host.style.setProperty('--chat-timeline-gap-compact', '2px');
    host.style.setProperty('--chat-timeline-gap-item', '6px');
    host.style.setProperty('--chat-timeline-inset-inline', '16px');
    try {
      for (const preference of ['true', 'false']) {
        document.documentElement.setAttribute(
          'data-show-self-avatar',
          preference,
        );
        for (const [self, position, head, column, margin, padding] of [
          [true, 'single', true, true, '8px', '12px'],
          [true, 'head', true, true, '8px', '12px'],
          [true, 'body', false, true, '48px', '2px'],
          [true, 'tail', false, true, '48px', '2px'],
          [true, 'single', false, false, '0px', '12px'],
          [true, 'tail', false, false, '0px', '2px'],
          [false, 'head', true, true, '8px', '12px'],
          [false, 'body', false, true, '48px', '2px'],
          [false, 'tail', false, true, '48px', '2px'],
        ] as const) {
          fixture.componentRef.setInput('entry', {
            kind: 'message',
            renderId: 'one',
            selections: signal(new Set<number>()),
            message: {
              seq: 1,
              namespaceId: 0,
              originSeq: null,
              publisherNamespaceId: 0,
              profileNamespaceId: 0,
              profileRev: 1,
              threadId: 1,
              creator: { account: 'me', namespaceId: 0 },
              contentType: 'PURE_TEXT',
              content: { text: 'Hello' },
              createdAt: 0,
              updatedAt: 0,
              isDeleted: false,
              localState: 'READY',
            },
            view: {
              isSelf: self,
              isShowHead: head,
              hasAvatarColumn: column,
              isGroupStart: position === 'single' || position === 'head',
              groupPosition: position,
            },
          } satisfies MessageEntry);
          fixture.detectChanges();
          const avatar = host.querySelector<HTMLElement>('.msg-avatar');
          expect(!!avatar).toBe(head);
          if (avatar) {
            expect(getComputedStyle(avatar).display).not.toBe('none');
            expect(getComputedStyle(avatar).position).toBe('static');
          }
          const col = getComputedStyle(host.querySelector('.msg-col')!);
          expect(self ? col.marginRight : col.marginLeft).toBe(margin);
          expect(host.children.length).toBe(1);
          const row = host.querySelector<HTMLElement>('.msg-row')!;
          expect(getComputedStyle(row).paddingTop).toBe(padding);
          expect(row.classList.contains(`msg-grp-${position}`)).toBe(true);
          expect(
            host
              .querySelector('.msg-bubble')!
              .classList.contains(`msg-${position}`),
          ).toBe(true);
        }
      }
    } finally {
      fixture.destroy();
      host.remove();
    }
  });
});
