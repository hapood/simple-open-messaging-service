import { describe, expect, it } from 'vitest';
import { EffectsPageComponent } from './effects-page.component';

describe('EffectsPageComponent', () => {
  it('caps group authors and resets overflow in direct mode', () => {
    const page = new EffectsPageComponent();
    page.peer.set(true);
    page.group.set(true);
    page.overlap.set(4);
    expect(page.activity().view.primary?.author.account).toBe('alex');
    expect(page.activity().view.trailing).toHaveLength(2);
    expect(page.activity().view.overflow).toBe(true);
    page.group.set(false);
    expect(page.activity().view.trailing).toHaveLength(0);
    expect(page.activity().view.overflow).toBe(false);
    page.ngOnDestroy();
  });

  it('replays only addressed mentions and clears effects on teardown', () => {
    const page = new EffectsPageComponent();
    const preview = document.createElement('div');
    const host = document.createElement('app-msg-text-row');
    preview.append(host);
    const [me, all, other] = page.mentions;
    page.pulse(me.entry, preview);
    expect(host.classList.contains('cb-mention-me-pulse')).toBe(true);
    page.pulse(other.entry, preview);
    expect(host.className).toBe('');
    page.pulse(all.entry, preview);
    expect(host.classList.contains('cb-mention-all-pulse')).toBe(true);
    page.ngOnDestroy();
    expect(host.className).toBe('');
    expect(page.binding.signal.aborted).toBe(true);
  });
});
