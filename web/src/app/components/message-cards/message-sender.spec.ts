import { signal } from '@angular/core';
import { describe, expect, it } from 'vitest';
import type { AvatarView } from '../user-avatar/avatar-view';
import { UserAvatarType } from '../user-avatar/model';
import { messageSenderPresentation, type SenderPresentationInput } from './message-sender';

describe('sender presentation', () => {
  it('changes grouping visibility independently of the resolved sender', () => {
    const data = signal<SenderPresentationInput>({
      name: 'Captured', isSelf: false, senderDisplayContext: 'group',
      sender: { kind: 'snapshot', name: 'Captured', imageUrl: '/avatar' },
    });
    const head = signal(true);
    const resolved = signal<AvatarView | undefined>(undefined);
    const sender = messageSenderPresentation(data, head, resolved);
    expect(sender.showName()).toBe(true);
    expect(sender.avatar().imageUrl).toBe('/avatar');
    head.set(false);
    resolved.set({ name: 'Resolved', imageUrl: null, type: UserAvatarType.OTHER });
    expect(sender.showAvatar()).toBe(false);
    expect(sender.showName()).toBe(false);
    expect(sender.name()).toBe('Resolved');
    resolved.set(undefined);
    expect(sender.name()).toBe('Captured');
  });
});
