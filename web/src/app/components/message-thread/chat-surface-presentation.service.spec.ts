import { signal } from '@angular/core';
import { ChatSurfacePresentation } from './chat-surface-presentation.service';
import { createP2PConversation } from '../../services/model';

const thread = (threadId: number) =>
  createP2PConversation({
    threadId,
    account: `peer-${threadId}`,
    publisherNamespaceId: 0,
    profileRev: 1,
  });

describe('ChatSurfacePresentation', () => {
  it('projects live values, freezes one exit snapshot, and releases into the next live state', () => {
    const service = new ChatSurfacePresentation();
    const header = signal(thread(1));
    const composer = signal(true);
    service.connect(() => ({
      header: header(),
      composerVisible: composer(),
      empty: false,
    }));
    expect(service.header()).toBe(header());
    expect(service.composerVisible()).toBe(true);
    service.beginExit();
    const outgoing = header();
    header.set(thread(2));
    composer.set(false);
    service.setDate('late');
    expect(service.header()).toBe(outgoing);
    expect(service.composerVisible()).toBe(true);
    expect(service.date()).toBeNull();
    service.release();
    expect(service.header()).toBe(header());
    expect(service.composerVisible()).toBe(false);
    service.setDate('new');
    service.release();
    expect(service.date()).toBe('new');
  });

  it('captures integer placeholder geometry once and drops it when hidden', () => {
    const service = new ChatSurfacePresentation();
    const element = document.createElement('div');
    element.style.cssText = 'height: 82px; transform: translateY(-120px)';
    document.body.append(element);
    service.beginExit(element);
    element.style.height = '0px';
    service.beginExit(element);
    expect(service.composerGeometry()).toEqual({
      height: 82,
      transform: 'matrix(1, 0, 0, 1, 0, -120)',
      transition: 'none',
    });
    service.release();
    expect(service.composerGeometry()).toBeUndefined();
    element.remove();
  });

  it('stops and clears all owners even if one fails without leaving exit state active', () => {
    const service = new ChatSurfacePresentation();
    const fail = () => {
      throw new Error('cleanup');
    };
    const second = { stop: vi.fn(), clear: vi.fn() };
    service.register({ stop: fail, clear: fail });
    service.register(second);
    expect(() => service.beginExit()).toThrow(AggregateError);
    expect(second.stop).toHaveBeenCalledOnce();
    const update = vi.fn();
    service.update(update);
    expect(update).not.toHaveBeenCalled();
    expect(() => service.release()).toThrow(AggregateError);
    expect(second.clear).toHaveBeenCalledOnce();
    service.update(update);
    expect(update).toHaveBeenCalledOnce();
  });
});
