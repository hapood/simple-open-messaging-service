import { NEVER } from 'rxjs';
import { signal, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DialogService } from '../../../services/dialog.service';
import { ExternalLinkService } from '../../../services/external-link.service';
import { LinkCardService } from '../../../services/link-card.service';
import type { MessageEntry } from '../../../lib/chat-box/chatbox-entry.contract';
import { TextRowComponent } from './text-row.component';

describe('TextRowComponent content-only layout', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: LinkCardService, useValue: { matchFirst: () => null } },
        { provide: ExternalLinkService, useValue: {} },
        { provide: DialogService, useValue: {} },
      ],
    });
  });

  it('preserves group spacing without rendering or reserving a sender avatar', () => {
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
      for (const isSelf of [true, false]) {
        for (const groupPosition of ['single', 'head', 'body', 'tail'] as const) {
          const isGroupStart = groupPosition === 'single' || groupPosition === 'head';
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
              isSelf,
              isShowHead: isGroupStart,
              hasAvatarColumn: true,
              isGroupStart,
              groupPosition,
            },
          } satisfies MessageEntry);
          fixture.detectChanges();
          expect(host.querySelector('.msg-avatar, app-demand-avatar')).toBeNull();
          const col = getComputedStyle(host.querySelector('.msg-col')!);
          expect(col.marginLeft).toBe('0px');
          expect(col.marginRight).toBe('0px');
          const row = host.querySelector<HTMLElement>('.msg-row')!;
          expect(row.matches('.msg-has-avatar, .msg-avatar-column')).toBe(false);
          expect(getComputedStyle(row).paddingTop).toBe(isGroupStart ? '12px' : '2px');
          expect(row.classList.contains(`msg-grp-${groupPosition}`)).toBe(true);
          expect(row.querySelector(`.msg-bubble.msg-${groupPosition}`)?.textContent).toContain('Hello');
        }
      }
    } finally {
      fixture.destroy();
      host.remove();
    }
  });
});
