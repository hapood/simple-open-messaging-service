import { Subject } from 'rxjs';
import { createMediaUrl } from '../../services/media-url';
import {
  AvatarPresentationService,
  initialAvatarView,
} from '../user-avatar/avatar-presentation.service';
import {
  MentionSuggestionController,
  type ChatMember,
} from './chat-editor.component';

describe('MentionSuggestionController presentation', () => {
  it('shows the local page immediately, updates one item on arrival, and releases old consumers on update/close', () => {
    const alice = new Subject<ReturnType<typeof initialAvatarView>>();
    const bob = new Subject<ReturnType<typeof initialAvatarView>>();
    const resolve = vi.fn<AvatarPresentationService['resolve']>((source) =>
      source.kind === 'demand' && source.profile.account === 'alice'
        ? alice
        : bob,
    );
    const controller = new MentionSuggestionController({
      resolve,
      initialView: (source) => initialAvatarView(source, createMediaUrl('')),
    });
    const member = (account: string): ChatMember => ({
      id: `12/${account}`,
      label: account,
      profile: {
        publisherNamespaceId: 0,
        profileNamespaceId: 12,
        account,
        rev: 3,
        linked: true,
        groupAccount: '!group',
      },
    });
    const items = [member('alice'), member('bob')];
    const command = vi.fn();

    controller.start({ items, command });
    try {
      expect(controller.open()).toBe(true);
      expect(controller.rows().map((r) => r.label)).toEqual(['alice', 'bob']);

      const view = initialAvatarView(
        {
          kind: 'snapshot',
          name: 'Alice ready',
          imageUrl: null,
        },
        createMediaUrl(''),
      );
      alice.next(view);
      expect(controller.rows().map((r) => r.label)).toEqual([
        'Alice ready',
        'bob',
      ]);

      controller.onKeyDown(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
      expect(controller.selectedIndex()).toBe(1);
      expect(resolve).toHaveBeenCalledTimes(2);

      controller.update({ items: [member('bob')], command });
      expect(alice.observed).toBe(false);
      alice.next(view);
      expect(controller.rows().map((r) => r.label)).toEqual(['bob']);
    } finally {
      controller.close();
    }

    expect(bob.observed).toBe(false);
    expect(controller.open()).toBe(false);
    expect(controller.rows()).toEqual([]);
  });
});
